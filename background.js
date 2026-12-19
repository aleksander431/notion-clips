import { appendClip, createPage, discoverEntries, excludeTemplates, listTreeChildren, recordForm } from "./notion.js";
import { STATE_VERSION } from "./extension-state.js";
import { clearDraft, clearRecordDraft, openDrafts, readDraft, readRecordDraft } from "./draft.js";

const SETUP_MENU = "notion-choose-page";
const SAVE_PREFIX = "notion-save:";
const FRAME_PREFIX = "notion-frame:";
const menuScope = {
  contexts: ["page", "selection", "image", "link"],
  documentUrlPatterns: ["https://*/*", "http://*/*"]
};
let stateQueue = Promise.resolve();
let captureQueue = Promise.resolve();
let pendingNote;
let pendingRecord;

async function readState() {
  const data = await chrome.storage.local.get(["settings", "notionTree", "selectedPage", "lastClip"]);
  if (data.notionTree && !data.notionTree.templatesFiltered) {
    data.previousSelection = data.selectedPage;
    data.notionTree = null;
    data.selectedPage = null;
  }
  return { settings: { token: "" }, notionTree: null, selectedPage: null, ...data };
}

function enqueueState(operation) {
  const result = stateQueue.then(async () => operation(await readState()));
  stateQueue = result.catch(() => {});
  return result;
}

async function rebuildMenu(selected) {
  await chrome.contextMenus.removeAll();
  const id = selected ? SAVE_PREFIX + selected.id : SETUP_MENU;
  // Chrome treats %s as the current selection in menu labels.
  const name = selected?.name.replace(/\s+/g, " ").replaceAll("%s", "％s");
  const title = selected ? `Сохранить в Notion → ${name}` : "Выбрать страницу Notion";
  await createMenu({
    ...menuScope, contexts: ["video"], id: selected ? FRAME_PREFIX + selected.id : FRAME_PREFIX,
    title: selected ? `Сохранить кадр в Notion → ${name}` : "Сохранить кадр в Notion → выбрать страницу…"
  });
  await createMenu({ ...menuScope, id, title });
}

function createMenu(options) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(options, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

function initialize() {
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(console.error);
  enqueueState(({ selectedPage }) => rebuildMenu(selectedPage)).catch(console.error);
}

function publicState({ settings, notionTree, selectedPage }) {
  return { stateVersion: STATE_VERSION, configured: Boolean(settings.token), notionTree, selectedPage };
}

function treeEntries(tree) {
  return [...(tree?.pages || []), ...(tree?.databases || [])];
}

function splitTree(entries, loadedParents) {
  const tree = { pages: [], databases: [], loadedParents, templatesFiltered: true };
  for (const entry of entries) {
    if (entry.kind === "database") tree.databases.push(entry);
    else tree.pages.push(entry);
  }
  return tree;
}

async function refreshTree(state, newToken = "", expanded = []) {
  const token = newToken.trim() || state.settings.token;
  if (!token) throw new Error("Введите токен подключения Notion.");
  if (/\s/.test(token)) throw new Error("Проверьте токен: в нём есть пробелы.");

  const sameConnection = token === state.settings.token;
  const legacy = sameConnection ? state.settings.topics || [] : [];
  const legacySelection = legacy.find((page) => page.id === state.lastClip?.id)
    || (legacy.length === 1 ? legacy[0] : null);
  const previous = sameConnection ? state.selectedPage || state.previousSelection || legacySelection : null;
  const known = new Map(treeEntries(state.notionTree).map((entry) => [entry.id, entry]));
  const openIds = [...new Set(expanded)].filter((id) => sameConnection && known.has(id));
  const confirmed = new Map([...legacy, ...openIds.map((id) => known.get(id))].map((entry) => [entry.id, entry]));
  const ancestors = new Set();
  for (let page = previous; page && !ancestors.has(page.id); page = known.get(page.parentId)) {
    ancestors.add(page.id);
    confirmed.set(page.id, page);
  }
  const index = await discoverEntries(token, confirmed.values());
  const entries = new Map(index.map((entry) => [entry.id, entry]));
  const loadedParents = [];
  for (const id of openIds) {
    const parent = entries.get(id);
    if (!parent) continue;
    try {
      const children = await listTreeChildren(token, parent);
      for (const child of children) entries.set(child.id, child);
      loadedParents.push(id);
    } catch (error) {
      if (error.status !== 403 && error.status !== 404) throw error;
      entries.delete(id);
    }
  }
  const sources = new Set();
  for (const entry of entries.values()) {
    if (entry.kind === "database") sources.add(entry.id);
  }
  const cache = sameConnection ? state.notionTree?.templateCache : undefined;
  const templateCache = await excludeTemplates(token, entries, sources, cache, known);
  const notionTree = splitTree(entries.values(), loadedParents);
  notionTree.templateCache = templateCache;
  const selectedPage = notionTree.pages.find((page) => page.id === previous?.id) || null;
  const settings = { token };
  if (!sameConnection) await clearDraft();
  await chrome.storage.local.set({ settings, notionTree, selectedPage, ...(!sameConnection && { lastClip: null }) });
  await rebuildMenu(selectedPage);
  return publicState({ settings, notionTree, selectedPage });
}

function findPage(state, id) {
  const page = state.notionTree?.pages.find((entry) => entry.id === id);
  if (!page || !state.settings.token) throw new Error("Выберите доступную страницу Notion в окошке расширения.");
  return page;
}

function findDatabase(state, id) {
  const database = state.notionTree?.databases?.find((entry) => entry.id === id);
  if (!database || !state.settings.token) throw new Error("Выберите доступную базу Notion в дереве.");
  return database;
}

async function commitTree(state, notionTree, selectedPage = state.selectedPage) {
  await chrome.storage.local.set({ notionTree, selectedPage });
  if (state.selectedPage?.id !== selectedPage?.id || state.selectedPage?.name !== selectedPage?.name) {
    await rebuildMenu(selectedPage);
  }
  return publicState({ ...state, notionTree, selectedPage });
}

async function expandPage(state, id) {
  const parent = state.notionTree?.databases?.find((entry) => entry.id === id) || findPage(state, id);
  if (state.notionTree.loadedParents.includes(id)) return publicState(state);

  const children = await listTreeChildren(state.settings.token, parent);
  const entries = new Map(treeEntries(state.notionTree).map((entry) => [entry.id, entry]));
  for (const child of children) entries.set(child.id, child);
  const cache = state.notionTree.templateCache || {};
  if (parent.kind === "database") {
    const known = new Map(state.notionTree.pages.map(page => [page.id, page]));
    const updated = await excludeTemplates(state.settings.token, entries, [id], cache, known);
    delete cache[id];
    Object.assign(cache, updated);
  }
  const notionTree = splitTree(entries.values(), [...state.notionTree.loadedParents, id]);
  notionTree.templateCache = cache;
  return commitTree(state, notionTree, notionTree.pages.find((page) => page.id === state.selectedPage?.id) || null);
}

async function addPage(state, parentId, title, asRecord = false, form) {
  const parent = asRecord ? findDatabase(state, parentId) : findPage(state, parentId);
  const name = title.trim();
  if (!name || name.length > 2000) throw new Error("Введите название страницы длиной до 2000 символов.");

  const { page, defaultTemplate } = await createPage(state.settings.token, parent, name, form);
  const notionTree = { ...state.notionTree, pages: [...state.notionTree.pages, page] };
  const result = await commitTree(state, notionTree, asRecord ? state.selectedPage : page);
  return { ...result, createdPage: page, defaultTemplate };
}

function contextClip(info, tab) {
  const clip = { source: info.frameUrl || info.pageUrl, title: tab?.title };
  if (info.mediaType === "image") return { ...clip, kind: "image", value: info.srcUrl };
  if (info.selectionText?.trim()) return { ...clip, kind: "text", value: info.selectionText };
  if (info.linkUrl) return { ...clip, kind: "link", value: info.linkUrl };
  return { ...clip, kind: "page", value: clip.source };
}

async function showStatus(state, message, id) {
  const badge = {
    pending: { text: "…", color: "#74623d" },
    success: { text: "✓", color: "#28694a" },
    error: { text: "!", color: "#a13b27" }
  }[state];
  await Promise.allSettled([
    chrome.storage.local.set({ lastClip: { state, message, id, at: Date.now() } }),
    chrome.action.setBadgeText({ text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ color: badge.color })
  ]);
}

// Runs in the tab's isolated world. Only video pixels leave the page.
function readVideoFrame(src) {
  const candidates = [...document.querySelectorAll("video")].filter(video => {
    const r = video.getBoundingClientRect();
    return video.readyState >= 2 && video.videoWidth && video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      && r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
      && (!src || video.currentSrc === src || video.src === src);
  });
  const video = candidates.find(v => v.matches(":hover")) || (candidates.length === 1 && candidates[0]);
  if (!video) return { error: candidates.length > 1
    ? "На странице несколько видео. Нажмите правой кнопкой на нужном видео."
    : "Видимое видео не найдено. Откройте ролик в отдельной вкладке и запустите его." };
  if (video.mediaKeys) return { error: "Сохранение кадров защищённого видео недоступно." };
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 2560 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  try {
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL("image/jpeg", 0.92), seconds: Math.floor(video.currentTime), url: location.href };
  } catch {
    return { error: "Браузер не разрешает считывать кадры этого видео." };
  }
}

async function captureFrame(id, tab, frameId = 0, src = "") {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId] }, func: readVideoFrame, args: [src]
    }).catch(() => []);
    if (!frame?.result) throw new Error("Нет доступа к плееру. Откройте видео в отдельной вкладке.");
    const { error, data, seconds, url } = frame.result;
    if (error) throw new Error(error);
    if (!data?.startsWith("data:image/jpeg;base64,")) throw new Error("Не удалось получить кадр.");
    const blob = await (await fetch(data)).blob();
    const source = new URL(url);
    if (/(^|\.)youtube\.com$/.test(source.hostname)) {
      source.searchParams.delete("start");
      source.searchParams.set("t", seconds + "s");
    }
    return await capture(id, { kind: "frame", blob, source: source.href, title: tab.title });
  } catch (error) {
    await showStatus("error", error.message, id);
    return { ok: false, error: error.message };
  }
}

async function capture(id, clip) {
  const state = await readState();
  const page = findPage(state, id);
  const result = captureQueue.then(async () => {
    try {
      await showStatus("pending", `Сохраняем в «${page.name}»…`, id);
      await appendClip(state.settings.token, id, clip);
      if (clip.kind === "note" && clip.revision) await clearDraft(clip.revision).catch(console.error);
      await showStatus("success", `Сохранено в «${page.name}».`, id);
      return { ok: true };
    } catch (error) {
      await showStatus("error", error.message, id);
      return { ok: false, error: error.message };
    }
  });
  captureQueue = result.catch(console.error);
  return result;
}

chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = String(info.menuItemId);
  if (id === SETUP_MENU || id === FRAME_PREFIX) {
    chrome.action.openPopup().catch(() => chrome.runtime.openOptionsPage()).catch(console.error);
  } else if (id.startsWith(FRAME_PREFIX)) {
    captureFrame(id.slice(FRAME_PREFIX.length), tab, info.frameId, info.srcUrl);
  } else if (id.startsWith(SAVE_PREFIX)) {
    const pageId = id.slice(SAVE_PREFIX.length);
    capture(pageId, contextClip(info, tab)).catch((error) => showStatus("error", error.message));
  }
});

async function sendDraft(message) {
  await openDrafts();
  const draft = await readDraft();
  if (!draft || !message.revision || draft.revision !== message.revision || draft.pageId !== message.id) {
    throw new Error("Черновик изменился. Откройте заметку заново и проверьте содержимое.");
  }
  return capture(draft.pageId, { kind: "note", text: draft.text.trim(), files: draft.files, revision: draft.revision });
}

async function handleMessage(message) {
  switch (message.type) {
    case "read-state":
      if (pendingNote) await pendingNote.catch(() => {});
      if (pendingRecord) await pendingRecord.catch(() => {});
      return publicState(await readState());
    case "save-settings":
      return enqueueState((state) => refreshTree(state, message.token));
    case "refresh-tree":
      return enqueueState((state) => refreshTree(state, "", message.expanded));
    case "expand-page":
      return enqueueState((state) => expandPage(state, message.id));
    case "select-page":
      return enqueueState((state) => commitTree(state, state.notionTree, findPage(state, message.id)));
    case "create-page":
      return enqueueState((state) => addPage(state, message.parentId, message.name));
    case "read-record-form": {
      const state = await readState();
      const database = findDatabase(state, message.id);
      return recordForm(state.settings.token, database.id);
    }
    case "create-record":
      if (pendingRecord) throw new Error("Запись уже создаётся.");
      pendingRecord = enqueueState(async state => {
        await openDrafts();
        const draft = await readRecordDraft();
        if (!draft || draft.revision !== message.revision || draft.databaseId !== message.parentId) {
          throw new Error("Черновик записи изменился. Откройте форму заново.");
        }
        const result = await addPage(state, message.parentId, message.name, true, {
          ...message.form, attachments: draft.attachments
        });
        if (message.revision) await clearRecordDraft(message.revision).catch(console.error);
        return result;
      });
      try {
        return await pendingRecord;
      } finally {
        pendingRecord = undefined;
      }
    case "save-note":
      if (pendingNote) throw new Error("Заметка уже отправляется.");
      pendingNote = sendDraft(message);
      try {
        return await pendingNote;
      } finally {
        pendingNote = undefined;
      }
    case "save-page":
      return capture(message.id, { kind: "page", value: message.url, title: message.title });
    default:
      throw new Error("Неизвестная команда расширения.");
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    return false;
  }

  handleMessage(message).then(reply, (error) => reply({ error: error.message }));
  return true;
});
