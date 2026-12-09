import { notionPageUrl, webUrl } from "./notion.js";
import { offerExtensionReload, readExtensionState } from "./extension-state.js";
import { renderRecordFields } from "./record-fields.js";

const panel = document.querySelector("#notion-pages");
const destination = document.querySelector("#destination");
const tree = document.querySelector("#tree");
const treeStatus = document.querySelector("#tree-status");
const refresh = document.querySelector("#refresh-tree");
const save = document.querySelector("#save-page");
const add = document.querySelector("#new-page");
const setup = document.querySelector("#setup-message");
const settings = document.querySelector("#open-settings");
const resultBox = document.querySelector("#clip-result");
const status = document.querySelector("#clip-status");
const treeOpenLink = document.querySelector("#tree-open-link");
const dialog = document.querySelector("#create-dialog");
const createForm = document.querySelector("#create-form");
const createStatus = document.querySelector("#create-status");
const createFields = document.querySelector("#create-fields");
const newName = document.querySelector("#new-name");
const newDatabase = document.querySelector("#new-database");
const submitCreate = document.querySelector("#submit-create");
const recordOptions = document.querySelector("#record-options");
const recordTemplate = document.querySelector("#record-template");
const recordFields = document.querySelector("#record-fields");
const recordFieldsNote = document.querySelector("#record-fields-note");
const recordFieldsStatus = document.querySelector("#record-fields-status");
const retryRecordFields = document.querySelector("#retry-record-fields");
const opened = new Set();
const nameOrder = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
let state = { configured: false, notionTree: null, selectedPage: null };
let busy = false;
let saving = false;
let activeDatabaseId;
let parentForNewPage;
let createsRecord = false;
let recordTemplateId;
let readRecordChanges;
let recordFormRequest = 0;
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const canSaveTab = Boolean(webUrl(tab?.url));

async function command(type, data) {
  const result = await chrome.runtime.sendMessage({ type, ...data });
  if (result.error) throw new Error(result.error);
  return result;
}

function setStatus(element, kind, message = "") {
  element.dataset.state = kind;
  element.textContent = message;
  element.hidden = !message;
}

function databasesForCreation() {
  const databases = state.notionTree?.databases || [];
  return activeDatabaseId
    ? databases.filter((database) => database.id === activeDatabaseId)
    : databases.filter((database) => database.parentId === state.selectedPage?.id);
}

function entriesById() {
  const pages = state.notionTree?.pages || [];
  const databases = state.notionTree?.databases || [];
  return new Map([...pages, ...databases].map((entry) => [entry.id, entry]));
}

function updateActions() {
  const hasDatabase = databasesForCreation().length > 0;
  refresh.disabled = busy;
  save.disabled = busy || saving || Boolean(activeDatabaseId) || !state.selectedPage || !canSaveTab;
  add.disabled = busy || (!state.selectedPage && !hasDatabase);
  const action = hasDatabase ? "Новая запись в базе" : "Новая подстраница";
  add.dataset.kind = hasDatabase ? "database" : "page";
  add.setAttribute("aria-label", action);
  add.title = action;
  save.title = activeDatabaseId || !state.selectedPage
    ? "Выберите страницу или запись для сохранения"
    : "Сохранить вкладку в Notion";
  if (!canSaveTab) save.title = "Эту вкладку нельзя сохранить";
}

function pagePath(page, byId) {
  const path = [];
  const visited = new Set();
  while (page && !visited.has(page.id)) {
    visited.add(page.id);
    path.unshift(page);
    page = byId.get(page.parentId);
  }
  return path;
}

function renderTree() {
  panel.hidden = !state.configured;
  setup.hidden = state.configured;
  updateActions();
  if (!state.configured) return;

  const byId = entriesById();
  const path = pagePath(state.selectedPage, byId).map((page) => page.name).join(" / ");
  destination.textContent = path || "Выберите страницу в дереве";
  destination.title = path;

  const byParent = new Map();
  for (const page of byId.values()) {
    const parentId = byId.has(page.parentId) ? page.parentId : null;
    if (!byParent.has(parentId)) byParent.set(parentId, []);
    byParent.get(parentId).push(page);
  }

  const previousFocus = tree.contains(document.activeElement) ? document.activeElement.dataset : null;
  const scroll = tree.scrollTop;
  const rendered = new Map();

  function branch(parentId) {
    const list = document.createElement("ul");
    const children = byParent.get(parentId) || [];
    children.sort((left, right) => nameOrder.compare(left.name, right.name));
    for (const page of children) {
      const entry = document.createElement("li");
      const row = document.createElement("div");
      row.className = "page-row";
      const isOpen = opened.has(page.id);
      const isDatabase = page.kind === "database";
      const hasChildren = byParent.has(page.id);
      if (hasChildren) {
        const toggle = document.createElement("button");
        toggle.className = "tree-toggle";
        toggle.type = "button";
        toggle.dataset.control = `toggle:${page.id}`;
        toggle.textContent = isOpen ? "▾" : "▸";
        toggle.setAttribute("aria-expanded", String(isOpen));
        toggle.setAttribute("aria-label", isDatabase ? `Записи базы «${page.name}»` : `Подстраницы страницы «${page.name}»`);
        row.append(toggle);
        rendered.set(toggle.dataset.control, toggle);
        toggle.addEventListener("click", () => togglePage(page));
      }
      const pick = document.createElement("button");
      pick.className = "page-button";
      pick.type = "button";
      pick.dataset.control = `pick:${page.id}`;
      if (isDatabase) pick.dataset.kind = "database";
      pick.textContent = page.name;
      pick.title = isDatabase ? `База Notion · ${page.name}` : page.name;
      if (isDatabase) pick.setAttribute("aria-label", `База Notion «${page.name}»`);
      pick.setAttribute("aria-pressed", String(page.id === (activeDatabaseId || state.selectedPage?.id)));
      pick.addEventListener("click", () => selectEntry(page));
      rendered.set(pick.dataset.control, pick);
      row.append(pick);
      const targetId = isDatabase ? page.databaseId : page.id;
      if (targetId) {
        const link = treeOpenLink.content.firstElementChild.cloneNode(true);
        link.href = notionPageUrl(targetId);
        link.title = `Открыть «${page.name}» в Notion`;
        link.setAttribute("aria-label", link.title);
        link.dataset.control = `open:${page.id}`;
        row.append(link);
        rendered.set(link.dataset.control, link);
      }
      entry.append(row);
      if (isOpen && hasChildren) entry.append(branch(page.id));
      list.append(entry);
    }
    return list;
  }

  if (byParent.has(null)) tree.replaceChildren(branch(null));
  else {
    const empty = document.createElement("p");
    empty.className = "hint tree-empty";
    empty.textContent = !state.notionTree
      ? "Загружаем дерево страниц…"
      : "Откройте подключению доступ к страницам в Notion и нажмите «Обновить».";
    tree.replaceChildren(empty);
  }

  tree.scrollTop = scroll;
  if (previousFocus) {
    const control = previousFocus.control;
    const next = rendered.get(control) || rendered.get(control?.replace("toggle:", "pick:"));
    next?.focus({ preventScroll: true });
  }
}

function applyState(result, scrollToSelection = false) {
  state = result;
  const byId = entriesById();
  if (activeDatabaseId && !byId.has(activeDatabaseId)) activeDatabaseId = undefined;
  const selected = byId.get(activeDatabaseId) || state.selectedPage;
  for (const ancestor of pagePath(selected, byId).slice(0, -1)) opened.add(ancestor.id);
  renderTree();
  if (scrollToSelection) tree.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
}

async function runTreeAction(type, data, message) {
  if (busy) return;
  busy = true;
  updateActions();
  setStatus(treeStatus, "pending", message);
  try {
    applyState(await command(type, data), type === "refresh-tree");
    setStatus(treeStatus, "");
  } catch (error) {
    setStatus(treeStatus, "error", error.message);
    if (type === "expand-page") {
      opened.delete(data.id);
      renderTree();
    }
  } finally {
    busy = false;
    updateActions();
  }
}

async function selectEntry(page) {
  if (busy) return;
  activeDatabaseId = page.kind === "database" ? page.id : undefined;
  if (activeDatabaseId) {
    setStatus(treeStatus, "");
    renderTree();
    if (!hasKnownChildren(page.id)) await checkEntry(page, true);
    return;
  }
  await runTreeAction("select-page", { id: page.id });
  await checkSelectedPage(true);
}

function hasKnownChildren(id) {
  const tree = state.notionTree;
  return tree?.pages.some((entry) => entry.parentId === id)
    || tree?.databases?.some((entry) => entry.parentId === id);
}

async function checkEntry(entry, revealNewChildren) {
  if (!entry || state.notionTree?.loadedParents.includes(entry.id)) return;

  const hadChildren = hasKnownChildren(entry.id);
  const message = entry.kind === "database" ? "Проверяем записи базы…" : "Проверяем подстраницы и базы…";
  await runTreeAction("expand-page", { id: entry.id }, message);
  if (revealNewChildren && !hadChildren && hasKnownChildren(entry.id)) {
    opened.add(entry.id);
    renderTree();
  }
}

async function checkSelectedPage(revealNewChildren = false) {
  if (!activeDatabaseId) await checkEntry(state.selectedPage, revealNewChildren);
}

function togglePage(page) {
  if (busy) return;
  const { id } = page;
  if (opened.delete(id)) {
    renderTree();
    return;
  }
  opened.add(id);
  renderTree();
  if (!state.notionTree.loadedParents.includes(id)) {
    runTreeAction("expand-page", { id }, page.kind === "database" ? "Загружаем записи…" : "Загружаем подстраницы…");
  }
}

function renderResult(clip) {
  if (!clip || clip.state === "success") {
    resultBox.hidden = true;
    return;
  }
  const interrupted = clip.state === "pending" && Date.now() - clip.at > 30_000;
  resultBox.dataset.state = interrupted ? "error" : clip.state;
  status.textContent = interrupted
    ? "Сохранение прервалось. Проверьте страницу в Notion перед повторной попыткой."
    : clip.message;
  resultBox.hidden = false;
}

settings.addEventListener("click", async () => {
  await chrome.runtime.openOptionsPage();
  window.close();
});

refresh.addEventListener("click", async () => {
  await runTreeAction("refresh-tree", { expanded: [...opened] }, "Обновляем дерево страниц…");
  await checkSelectedPage();
});

save.addEventListener("click", async () => {
  const id = state.selectedPage.id;
  saving = true;
  updateActions();
  try {
    await command("save-page", { id, url: tab?.url, title: tab?.title });
  } catch (error) {
    renderResult({ state: "error", message: error.message });
  } finally {
    saving = false;
    updateActions();
  }
});

async function loadRecordForm() {
  const request = ++recordFormRequest;
  submitCreate.disabled = true;
  recordTemplate.hidden = true;
  recordFieldsNote.hidden = true;
  retryRecordFields.hidden = true;
  recordFields.replaceChildren();
  setStatus(recordFieldsStatus, "pending", "Загружаем поля базы…");
  setStatus(createStatus, "");

  try {
    const form = await command("read-record-form", { id: newDatabase.value });
    if (request !== recordFormRequest || !dialog.open) return;
    recordTemplateId = form.templateId;
    readRecordChanges = renderRecordFields(recordFields, form.fields);
    if (form.templateId) {
      recordTemplate.textContent = form.templateName ? `Шаблон «${form.templateName}»` : "Шаблон по умолчанию";
      recordTemplate.hidden = false;
    }
    const notes = [];
    if (form.missingDefaults) notes.push("Часть значений шаблона доступна только в Notion.");
    if (form.otherFields.length) {
      const names = form.otherFields.map((name) => `«${name}»`).join(", ");
      notes.push(`Поля ${names} можно заполнить в Notion.`);
    }
    recordFieldsNote.textContent = notes.join(" ");
    recordFieldsNote.hidden = notes.length === 0;
    setStatus(recordFieldsStatus, "");
    submitCreate.disabled = false;
  } catch (error) {
    if (request !== recordFormRequest || !dialog.open) return;
    setStatus(recordFieldsStatus, "error", error.message);
    retryRecordFields.hidden = false;
  }
}

add.addEventListener("click", () => {
  const databases = databasesForCreation().sort((left, right) => nameOrder.compare(left.name, right.name));
  createsRecord = databases.length > 0;
  parentForNewPage = state.selectedPage;
  createForm.reset();
  document.querySelector("#create-title").textContent = createsRecord ? "Новая запись в базе" : "Новая подстраница";
  document.querySelector("#database-field").hidden = databases.length < 2;
  newDatabase.replaceChildren(...databases.map((database) => new Option(database.name, database.id)));
  const parentHint = document.querySelector("#new-parent");
  parentHint.hidden = databases.length > 1;
  parentHint.textContent = createsRecord ? `База «${databases[0].name}»` : `Внутри «${parentForNewPage.name}»`;
  recordOptions.hidden = !createsRecord;
  submitCreate.disabled = false;
  setStatus(createStatus, "");
  dialog.showModal();
  if (createsRecord) loadRecordForm();
});

newDatabase.addEventListener("change", loadRecordForm);
retryRecordFields.addEventListener("click", loadRecordForm);
document.querySelector("#cancel-create").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", (event) => {
  if (createFields.disabled) event.preventDefault();
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (createFields.disabled || submitCreate.disabled) return;
  createFields.disabled = true;
  setStatus(createStatus, "pending", createsRecord ? "Создаём запись…" : "Создаём подстраницу…");
  try {
    const parentId = createsRecord ? newDatabase.value : parentForNewPage.id;
    const data = { parentId, name: newName.value };
    if (createsRecord) data.form = { templateId: recordTemplateId, changes: readRecordChanges() };
    const result = await command(createsRecord ? "create-record" : "create-page", data);
    dialog.close();
    state = result;
    if (createsRecord) {
      const byId = entriesById();
      for (const ancestor of pagePath(result.createdPage, byId).slice(0, -1)) opened.add(ancestor.id);
    }
    applyState(result, !createsRecord);
    const feedback = createsRecord
      ? (result.defaultTemplate ? "Запись создана. Дождитесь появления шаблона в Notion перед сохранением в неё." : "Запись создана.")
      : "Подстраница создана и выбрана для сохранения.";
    setStatus(treeStatus, "success", feedback);
  } catch (error) {
    setStatus(createStatus, "error", error.message);
  } finally {
    createFields.disabled = false;
  }
});

try {
  const [configuration, { lastClip }] = await Promise.all([
    readExtensionState(),
    chrome.storage.local.get("lastClip")
  ]);
  applyState(configuration, true);
  renderResult(lastClip);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.lastClip) renderResult(changes.lastClip.newValue);
  });
  const databases = configuration.notionTree?.databases;
  const hasDatabaseLinks = Array.isArray(databases) && databases.every((database) => Object.hasOwn(database, "databaseId"));
  if (configuration.configured && !hasDatabaseLinks) {
    await runTreeAction("refresh-tree", {}, "Загружаем дерево страниц…");
  }
  await checkSelectedPage();
} catch (error) {
  renderResult({ state: "error", message: error.message });
  offerExtensionReload(error);
}
