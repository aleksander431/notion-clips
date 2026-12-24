export const STATE_VERSION = 11;

class ReloadRequired extends Error {
  constructor() {
    super("Окно и фоновая часть расширения разных версий. Перезагрузите расширение и откройте его снова. Локальный черновик сохранится.");
  }
}

export async function readExtensionState() {
  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: "read-state" });
  } catch (error) {
    if (/Receiving end does not exist|Extension context invalidated/i.test(error.message)) {
      throw new ReloadRequired();
    }
    throw error;
  }
  if (!result || result.error === "Неизвестная команда расширения.") throw new ReloadRequired();
  if (result.error) throw new Error(result.error);
  if (result.stateVersion !== STATE_VERSION) throw new ReloadRequired();
  return result;
}

export function offerExtensionReload(error) {
  if (!(error instanceof ReloadRequired)) return;

  const button = document.querySelector("#reload-extension");
  button.hidden = false;
  button.addEventListener("click", () => chrome.runtime.reload(), { once: true });
}
