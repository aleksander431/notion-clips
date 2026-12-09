const storageKey = "colorTheme";
const choices = document.querySelector("#theme-switch");
const status = document.querySelector("#theme-status");
const modes = new Set(["system", "light", "dark"]);
let current = "system";
let receivedChange = false;

function applyTheme(value) {
  current = modes.has(value) ? value : "system";
  if (current === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = current;

  if (choices) {
    for (const input of choices.querySelectorAll("input")) input.checked = input.value === current;
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[storageKey]) return;
  receivedChange = true;
  applyTheme(changes[storageKey].newValue);
});

try {
  const stored = await chrome.storage.local.get(storageKey);
  if (!receivedChange) applyTheme(stored[storageKey]);
} catch {
  if (status) {
    status.textContent = "Не удалось загрузить сохранённую тему.";
    status.hidden = false;
  }
}

if (choices) {
  choices.addEventListener("change", async (event) => {
    const value = event.target.value;
    if (!modes.has(value)) return;

    const previous = current;
    applyTheme(value);
    status.hidden = true;
    choices.disabled = true;
    try {
      await chrome.storage.local.set({ [storageKey]: value });
    } catch {
      applyTheme(previous);
      status.textContent = "Не удалось сохранить тему. Попробуйте ещё раз.";
      status.hidden = false;
    } finally {
      choices.disabled = false;
    }
  });
  choices.disabled = false;
}
