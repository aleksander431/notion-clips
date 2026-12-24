import { offerExtensionReload, readExtensionState } from "./extension-state.js";

const form = document.querySelector("#settings-form");
const fields = document.querySelector("#fields");
const token = document.querySelector("#token");
const save = document.querySelector("#save-settings");
const status = document.querySelector("#form-status");

const disconnect = document.querySelector("#disconnect");
const after = document.querySelector("#after-save");
document.querySelector("#version").textContent = "Вырезки в Notion · " + chrome.runtime.getManifest().version;
after.value = (await chrome.storage.local.get("afterSave")).afterSave || "notice";
after.onchange = () => chrome.storage.local.set({ afterSave: after.value });
disconnect.onclick = async () => {
  if (!confirm("Отключить Notion и удалить черновики, очередь, историю, настройки полей, токен и дерево страниц? Записи в Notion сохранятся.")) return;
  const result = await chrome.runtime.sendMessage({ type:"disconnect" });
  if (result.error) setStatus("error",result.error);
  else location.reload();
};
token.oninput = () => {
  if (!disconnect.hidden) save.textContent = token.value.trim() ? "Заменить подключение" : "Проверить подключение";
};
document.querySelector("#copy-id").onclick = async event => {
  try {
    await navigator.clipboard.writeText(chrome.runtime.id);
    event.target.textContent = "Скопировано";
  } catch { event.target.textContent = "Скопируйте ID вручную"; }
};

if (navigator.platform.startsWith("Win")) {
  document.querySelector("#snip-settings").hidden = false;
  document.querySelector("#extension-id").textContent = chrome.runtime.id;
  const toggle = document.querySelector("#toggle-snip");
  const output = document.querySelector("#snip-status");
  const permission = { permissions: ["nativeMessaging"] };
  let enabled = await chrome.permissions.contains(permission);
  function render() {
    toggle.textContent = enabled ? "Вернуться к снимкам вкладки" : "Включить «Ножницы» Windows";
  }
  render();
  toggle.onclick = async () => {
    output.hidden = true;
    if (enabled) {
      await chrome.permissions.remove(permission);
      enabled = false;
    } else if (await chrome.permissions.request(permission)) {
      try {
        const reply = await chrome.runtime.sendNativeMessage("com.notionclips.snip", { command: "ping" });
        enabled = reply.ready;
      } catch {
        await chrome.permissions.remove(permission);
        output.textContent = "Не удалось подключить «Ножницы». Проверьте установку компонента и ID расширения.";
        output.hidden = false;
      }
    }
    render();
  };
}

function setStatus(state, message) {
  status.dataset.state = state;
  status.textContent = message;
  status.hidden = false;
}

function markConnected(workspace, verified = false) {
  disconnect.hidden = false;
  document.querySelector("#help-connect").open = false;
  const indicator = document.querySelector("#connection-state");
  indicator.textContent = (verified ? "● Подключено" : "Токен сохранён") + (workspace ? " · " + workspace : "");
  indicator.classList.toggle("connected", verified);
  token.value = "";
  token.placeholder = "Токен сохранён. Введите новый для замены.";
  save.textContent = "Проверить подключение";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!disconnect.hidden && token.value.trim() && !confirm("При смене токена черновики, очередь, история и настройки полей будут удалены. Продолжить?")) return;
  fields.disabled = true;
  setStatus("pending", "Загружаем страницы Notion…");
  try {
    const result = await chrome.runtime.sendMessage({ type: "save-settings", token: token.value });
    if (result.error) throw new Error(result.error);
    markConnected(result.workspace, true);
    const message = result.notionTree.pages.length
      ? "Подключение настроено. Выберите страницу в окошке расширения."
      : "Подключение настроено. Откройте доступ к страницам в Notion и обновите дерево в расширении.";
    setStatus("success", message);
  } catch (error) {
    setStatus("error", error.message);
  } finally {
    fields.disabled = false;
  }
});

try {
  const result = await readExtensionState();
  if (result.configured) markConnected(result.workspace);
  fields.disabled = false;
} catch (error) {
  setStatus("error", error.message);
  offerExtensionReload(error);
}

const originals = document.querySelector("#originals");
const imageAccess = {origins:["https://*/*"]};
async function updateOriginals() {
  const granted = await chrome.permissions.contains(imageAccess);
  originals.setAttribute("aria-pressed",String(granted));
  originals.textContent = granted ? "Отключить расширенный доступ" : "Разрешить загрузку оригиналов";
}
originals.onclick = async () => {
  if (originals.getAttribute("aria-pressed") === "true") await chrome.permissions.remove(imageAccess);
  else await chrome.permissions.request(imageAccess);
  await updateOriginals();
};
updateOriginals();
