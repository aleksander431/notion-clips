import { pagePicker, pickedFile } from "./page-picker.js";
import { attachScreenshots } from "./draft.js";

const sessionKey = id => "picker-" + id;

async function returnToEditor(session,windowId) {
  if (session.side) {
    await chrome.storage.session.set({pickerReturn:session.draftId});
    await chrome.storage.session.remove("pickerReturn");
    return true;
  }
  return chrome.action.openPopup(windowId ? {windowId} : {}).then(() => true, () => false);
}

async function saveShot(session, blob) {
  await attachScreenshots(session, [new File([blob], "Снимок-" + Date.now() + ".png", { type: "image/png" })]);
  await returnToEditor(session);
}

export async function startPicker({ tabId, field, draftId, mode, note, side }) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) throw new Error("Вернитесь на исходную вкладку.");
  const session = { field, draftId, mode, note, side, key: crypto.randomUUID(), until: Date.now() + 600000 };
  if (mode === "crop" && await startWindowsCapture(session)) return {};
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId }, func: pagePicker, args: ["start", session]
    });
    await chrome.storage.session.set({ [sessionKey(tabId)]: { ...session, documentId: frame.documentId } });
  } catch {
    throw new Error("На этой странице браузер не разрешает выделение. Откройте обычную веб-страницу.");
  }
  return {};
}

function imageData(blob) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function handlePicker(message, sender) {
  const tab = sender.tab;
  const name = sessionKey(tab.id);
  const session = (await chrome.storage.session.get(name))[name];
  if (!session || session.key !== message.key || session.documentId !== sender.documentId || Date.now() > session.until) {
    throw new Error("Выбор устарел. Начните заново.");
  }
  if (message.type === "picker-original") {
    const url = new URL(message.url);
    if (session.mode !== "images" || !["https:","http:"].includes(url.protocol) || url.username || url.password) return {};
    const response = await fetch(url.href, {
      credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(6000)
    });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const limit = 20 * 1024 ** 2;
    if (!response.ok || !/^image\/(png|jpeg|gif|webp|avif)$/.test(type) || Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      return {};
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); return {}; }
      chunks.push(value);
    }
    const blob = new Blob(chunks,{type});
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    return {data:await imageData(blob)};
  }
  if (message.type === "picker-finish") {
    if (message.images?.length) {
      if (session.mode !== "images" || message.images.length > 20) throw new Error("Проверьте выбор картинок.");
      const files = await Promise.all(message.images.map(pickedFile));
      await attachScreenshots(session, files);
    }
    await chrome.storage.session.remove(name);
    const opened = await returnToEditor(session,tab.windowId);
    return { opened };
  }
  const { x, y, width, height, vw, vh } = message.rect;
  if (![x,y,width,height,vw,vh].every(Number.isFinite) || x < 0 || y < 0 || width < 1 || height < 1 || x+width > vw || y+height > vh) {
    throw new Error("Выделите область внутри окна.");
  }
  const active = async () => (await chrome.tabs.query({active:true,windowId:tab.windowId}))[0]?.id === tab.id;
  if (!await active()) throw new Error("Вкладка изменилась.");
  const data = await chrome.tabs.captureVisibleTab(tab.windowId, {format:"png"});
  if (!await active()) throw new Error("Вкладка изменилась.");
  const bitmap = await createImageBitmap(await (await fetch(data)).blob());
  const sx = bitmap.width/vw, sy = bitmap.height/vh;
  const canvas = new OffscreenCanvas(Math.max(1,Math.round(width*sx)),Math.max(1,Math.round(height*sy)));
  canvas.getContext("2d").drawImage(bitmap, x*sx, y*sy, width*sx, height*sy, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await canvas.convertToBlob();
  if (session.mode === "images") return {data:await imageData(blob)};
  await chrome.storage.session.remove(name);
  await saveShot(session, blob);
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!["picker-crop", "picker-finish", "picker-original"].includes(message.type) || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
  handlePicker(message, sender).then(reply, error => reply({error:error.message}));
  return true;
});

chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(sessionKey(id)));

async function startWindowsCapture(session) {
  if (!await chrome.permissions.contains({ permissions: ["nativeMessaging"] })) return false;
  const port = chrome.runtime.connectNative("com.notionclips.snip");
  const chunks = [];
  let done = false;
  function failed(message) {
    chrome.storage.session.set({ snipError: {message, note: !!session.note} }).then(() => returnToEditor(session)).catch(() => {});
  }
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError;
    if (!done) failed(error?.message || "Не удалось запустить «Ножницы».");
  });
  port.onMessage.addListener(async msg => {
    if (msg.chunk) {
      chunks.push(Uint8Array.from(atob(msg.chunk), char => char.charCodeAt(0)));
      return;
    }
    done = true;
    port.disconnect();
    if (msg.error) return failed("Снимок не получен. Повторите захват или вставьте снимок через Ctrl+V.");
    if (msg.cancel) return failed("Снимок не получен. При необходимости вставьте изображение через Ctrl+V.");
    if (chunks.length) {
      try { await saveShot(session, new Blob(chunks, {type:"image/png"})); }
      catch (error) { failed(error.message); }
    }
  });
  port.postMessage({ command: "snip" });
  return true;
}
