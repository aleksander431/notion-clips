import { offerExtensionReload, readExtensionState } from "./extension-state.js";

const form = document.querySelector("#settings-form");
const fields = document.querySelector("#fields");
const token = document.querySelector("#token");
const save = document.querySelector("#save-settings");
const status = document.querySelector("#form-status");

function setStatus(state, message) {
  status.dataset.state = state;
  status.textContent = message;
  status.hidden = false;
}

function markConnected() {
  token.value = "";
  token.placeholder = "Токен сохранён. Введите новый для замены.";
  save.textContent = "Проверить подключение";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  fields.disabled = true;
  setStatus("pending", "Загружаем страницы Notion…");
  try {
    const result = await chrome.runtime.sendMessage({ type: "save-settings", token: token.value });
    if (result.error) throw new Error(result.error);
    markConnected();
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
  if (result.configured) markConnected();
  fields.disabled = false;
} catch (error) {
  setStatus("error", error.message);
  offerExtensionReload(error);
}
