import { appendClip, createPage, discoverEntries, listTreeChildren, recordForm } from "./notion.js";
import { STATE_VERSION } from "./extension-state.js";

const SETUP_MENU = "notion-choose-page";
const SAVE_PREFIX = "notion-save:";
const menuScope = {
  contexts: ["page", "selection", "image", "link"],
  documentUrlPatterns: ["https://*/*", "http://*/*"]
};
let stateQueue = Promise.resolve();
let captureQueue = Promise.resolve();

async function readState() {
  const data = await chrome.storage.local.get(["settings", "notionTree", "selectedPage", "lastClip"]);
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
  await new Promise((resolve, reject) => {
    chrome.contextMenus.create({ ...menuScope, id, title }, () => {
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
  const tree = { pages: [], databases: [], loadedParents };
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
  const previous = sameConnection ? state.selectedPage || legacySelection : null;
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
  const notionTree = splitTree(entries.values(), loadedParents);
  const selectedPage = notionTree.pages.find((page) => page.id === previous?.id) || null;
  const settings = { token };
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
  const notionTree = splitTree(entries.values(), [...state.notionTree.loadedParents, id]);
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

async function capture(id, clip) {
  const state = await readState();
  const page = findPage(state, id);
  const result = captureQueue.then(async () => {
    try {
      await showStatus("pending", `Сохраняем в «${page.name}»…`, id);
      await appendClip(state.settings.token, id, clip);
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
  if (id === SETUP_MENU) {
    chrome.action.openPopup().catch(() => chrome.runtime.openOptionsPage()).catch(console.error);
  } else if (id.startsWith(SAVE_PREFIX)) {
    const pageId = id.slice(SAVE_PREFIX.length);
    capture(pageId, contextClip(info, tab)).catch((error) => showStatus("error", error.message));
  }
});

async function handleMessage(message) {
  switch (message.type) {
    case "read-state":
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
      return enqueueState((state) => addPage(state, message.parentId, message.name, true, message.form));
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
