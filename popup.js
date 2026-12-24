import {activity, previewFiles, fieldLayout} from "./extras.js";
import { notionPageUrl, webUrl } from "./notion.js";
import { offerExtensionReload, readExtensionState } from "./extension-state.js";
import { renderRecordFields } from "./record-fields.js";
import { pagePicker, pickedFile } from "./page-picker.js";
import { openDrafts, readDraft, saveDraft, clearDraft, readRecordDraft, readAutofillRevision, saveRecordDraft, clearRecordDraft } from "./draft.js";

const panel = document.querySelector("#notion-pages");
const tree = document.querySelector("#tree");
const newNote = document.querySelector("#new-note");
const search = document.querySelector("#tree-search");
let treeScroll = 0;
let lastQuery = "";
let limit = 50;
const branchLimits = new Map();
const matches = document.querySelector("#matches");
const reveal = document.querySelector("#reveal");
reveal.onclick = () => applyState(state, true);
function navigateResults(event) {
  if (!search.value.trim() || !["ArrowDown","ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...tree.querySelectorAll(".page-button")];
  const i = buttons.indexOf(document.activeElement);
  if (i === 0 && event.key === "ArrowUp") search.focus();
  else buttons[i < 0 ? 0 : i + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}
search.addEventListener("keydown", navigateResults);
tree.addEventListener("keydown", event => {
  if (event.key === "Escape" && search.value) {
    search.value = "";
    search.focus();
    renderTree();
  } else navigateResults(event);
});

search.addEventListener("input", () => renderTree());
search.addEventListener("keydown", (event) => {
  if (event.isComposing || !search.value.trim()) return;
  if (event.key === "Escape") {
    event.preventDefault();
    search.value = "";
    renderTree();
  } else if (event.key === "Enter") {
    event.preventDefault();
    tree.querySelector(".page-button")?.click();
  }
});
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
let recordControls;
let recordDraft;
let recordEdited = false;
let autofillRevision;
let recordWrite;
let storedAttachments;
let recordFormRequest = 0;
let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let canSaveTab = Boolean(webUrl(tab?.url));
const side = location.search === "?panel=1";
const sideButton = document.querySelector("#side");
sideButton.hidden = side || !chrome.sidePanel;
sideButton.onclick = async () => {
  try {
    await chrome.sidePanel.open({windowId:tab.windowId});
    window.close();
  } catch (error) { setStatus(treeStatus,"error",error.message); }
};
activity(command,applyState);
if (side) {
  document.body.classList.add("side-view");
  const windowId = tab.windowId;
  chrome.runtime.onMessage.addListener((message,sender,reply) => {
    if (sender.id !== chrome.runtime.id || message.type !== "panel-shortcut" || message.windowId !== windowId) return false;
    reply(true);
    if (message.action === "shot" && dialog.open) {
      const field = recordControls?.pasteTarget();
      const buttons = [...recordFields.querySelectorAll(".crop-record")].filter(button => button.getClientRects().length);
      const button = buttons.find(b => b.dataset.field === field) || (buttons.length === 1 && buttons[0]);
      if (button) button.click();
      else setStatus(createStatus,"error","Выберите файловое поле для снимка.");
    } else if (message.action === "record") {
      if (!document.querySelector("dialog[open]")) add.click();
      if (dialog.open) newName.focus();
    } else if (["shot","note"].includes(message.action)) {
      if (!document.querySelector("dialog[open]")) newNote.click();
      if (noteDialog.open && message.action === "shot") noteDialog.querySelector(".crop-record").click();
      else if (noteDialog.open) noteText.focus();
    }
    return false;
  });
  async function syncTab() {
    [tab] = await chrome.tabs.query({active:true,windowId});
    canSaveTab = Boolean(webUrl(tab?.url));
    updateActions();
  }
  chrome.tabs.onActivated.addListener(info => { if (info.windowId === windowId) syncTab(); });
  chrome.tabs.onUpdated.addListener((id,changes) => {
    if (tab?.id === id && (changes.url || changes.title)) syncTab();
  });
}
function rememberTree() {
  if (!state.configured || !state.notionTree) return;
  chrome.storage.local.set({treeView:{
    opened:[...opened], limits:[...branchLimits], database:activeDatabaseId || null,
    scroll:search.value.trim() ? treeScroll : tree.scrollTop
  }});
}
let scrollScheduled = false;
tree.addEventListener("scroll", () => {
  if (scrollScheduled) return;
  scrollScheduled = true;
  requestAnimationFrame(() => {
    scrollScheduled = false;
    if (!search.value.trim()) rememberTree();
  });
});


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

let indexedTree, entryIndex;
function entriesById() {
  if (entryIndex && indexedTree === state.notionTree) return entryIndex;
  indexedTree = state.notionTree;
  const pages = state.notionTree?.pages || [];
  const databases = state.notionTree?.databases || [];
  entryIndex = new Map([...pages, ...databases].map((entry) => [entry.id, entry]));
  return entryIndex;
}

function updateActions() {
  const hasDatabase = databasesForCreation().length > 0;
  refresh.disabled = busy;
  const target = activeDatabaseId ? entriesById().get(activeDatabaseId) : state.selectedPage;
  const filteredOut = !target?.name.toLowerCase().includes(search.value.trim().toLowerCase());
  save.disabled = busy || saving || Boolean(activeDatabaseId) || filteredOut || !canSaveTab;
  newNote.disabled = !draftReady || busy || saving || (!resumeDraft && !draftReadFailed && (Boolean(activeDatabaseId) || filteredOut));
  add.disabled = !draftReady || busy || filteredOut || (!state.selectedPage && !hasDatabase);
  const action = hasDatabase ? "Новая запись в базе" : "Новая подстраница";
  add.dataset.kind = hasDatabase ? "database" : "page";
  add.setAttribute("aria-label", action);
  add.title = action;
  save.title = activeDatabaseId || filteredOut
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
  refresh.hidden = !state.configured;
  setup.hidden = state.configured;
  updateActions();
  if (!state.configured) return;

  const byId = entriesById();
  const query = search.value.trim().toLowerCase();
  const byParent = new Map();
  for (const page of byId.values()) {
    if (query && !page.name.toLowerCase().includes(query)) continue;
    const parentId = !query && byId.has(page.parentId) ? page.parentId : null;
    if (!byParent.has(parentId)) byParent.set(parentId, []);
    byParent.get(parentId).push(page);
  }

  const previousFocus = tree.contains(document.activeElement) ? document.activeElement.dataset : null;
  if (!lastQuery) treeScroll = tree.scrollTop;
  const scroll = query === lastQuery ? tree.scrollTop : query ? 0 : treeScroll;
  if (query !== lastQuery) limit = 50;
  lastQuery = query;
  const count = byParent.get(null)?.length || 0;
  matches.hidden = !query;
  matches.textContent = query ? `Найдено: ${count}` : "";
  const rendered = new Map();

  const selectedPath = new Set(pagePath(byId.get(activeDatabaseId) || state.selectedPage, byId).map(page=>page.id));
  function branch(parentId) {
    const list = document.createElement("ul");
    const children = byParent.get(parentId) || [];
    children.sort((left, right) => nameOrder.compare(left.name, right.name));
    const batch = query ? limit : (branchLimits.get(parentId) || 100);
    const selectedIndex = query ? -1 : children.findIndex(child => selectedPath.has(child.id));
    const visible = children.slice(0, batch);
    if (selectedIndex >= batch) visible.push(children[selectedIndex]);
    for (const page of visible) {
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
      if (query) {
        const i = page.name.toLowerCase().indexOf(query);
        const mark = document.createElement("mark");
        mark.textContent = page.name.slice(i, i + query.length);
        pick.replaceChildren(page.name.slice(0,i), mark, page.name.slice(i + query.length));
      }
      if (page.icon) {
        const remote = page.icon.startsWith("https://");
        const icon = document.createElement(remote ? "img" : "span");
        icon.className = "notion-icon";
        icon.setAttribute("aria-hidden","true");
        if (remote) {
          icon.loading = "lazy";
          icon.referrerPolicy = "no-referrer";
          icon.alt = "";
          icon.onerror = () => icon.remove();
          icon.src = page.icon;
        } else icon.textContent = page.icon;
        pick.prepend(icon);
      }
      pick.title = isDatabase ? `База Notion · ${page.name}` : page.name;
      if (byId.has(page.parentId)) {
        const context = document.createElement("span");
        context.className = "result-path";
        context.textContent = pagePath(page, byId).slice(0, -1).map(item => item.name).join(" / ");
        if (query) pick.append(context);
        pick.title += ` — ${context.textContent}`;
      }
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
    if (!query && visible.length < children.length) {
      const item = document.createElement("li");
      const more = document.createElement("button");
      more.className = "secondary";
      more.textContent = "Ещё " + Math.min(100, children.length - visible.length);
      more.onclick = () => {
        branchLimits.set(parentId, batch + 100);
        renderTree();
        rendered.get("pick:" + children[batch].id)?.focus();
      };
      item.append(more);
      list.append(item);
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
    if (query && state.notionTree) {
      empty.setAttribute("role", "status");
      empty.textContent = "Ничего не найдено. Попробуйте другое название или обновите дерево.";
    }
    tree.replaceChildren(empty);
  }

  if (query && count > limit) {
    const more = document.createElement("button");
    more.className = "secondary";
    more.textContent = "Показать ещё " + Math.min(count - limit, 50);
    more.onclick = () => {
      const next = limit;
      limit += 50;
      renderTree();
      tree.querySelectorAll(".page-button")[next]?.focus();
    };
    tree.append(more);
  }
  const selected = byId.get(activeDatabaseId) || state.selectedPage;
  reveal.hidden = Boolean(query || !selected || tree.querySelector('[aria-pressed="true"]'));
  if (!reveal.hidden) {
    reveal.textContent = "Показать выбор · " + selected.name;
    reveal.title = pagePath(selected, byId).map(item => item.name).join(" / ");
  }
  tree.scrollTop = scroll;
  rememberTree();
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
  if (scrollToSelection) {
    for (const ancestor of pagePath(selected, byId).slice(0, -1)) opened.add(ancestor.id);
  }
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

let resultTimeout;
async function afterSave(id) {
  const { afterSave } = await chrome.storage.local.get("afterSave");
  if (afterSave === "open") await chrome.tabs.create({url:notionPageUrl(id)});
  if (!side && afterSave === "close") window.close();
}
function renderResult(clip) {
  clearTimeout(resultTimeout);
  const link = document.querySelector("#clip-link");
  resultBox.hidden = !clip || (clip.state === "success" && Date.now() - clip.at > 8000);
  if (resultBox.hidden) return;
  resultBox.dataset.state = clip.state;
  status.textContent = clip.message;
  link.hidden = !clip.id || clip.state === "pending";
  if (!link.hidden) link.href = notionPageUrl(clip.id);
  if (clip.state === "success") resultTimeout = setTimeout(() => resultBox.hidden = true, 8000);
  if (clip.state === "pending" && Date.now() - clip.at > 30000)
    status.textContent = "Ожидаем подтверждения Notion. Проверьте страницу перед повторной отправкой.";
}

document.querySelector("#setup-connect").onclick = () => settings.click();
settings.addEventListener("click", async () => {
  await chrome.runtime.openOptionsPage();
  if (!side) window.close();
});

refresh.addEventListener("click", async () => {
  await runTreeAction("refresh-tree", { expanded: [...opened] }, "Обновляем дерево страниц…");
  await checkSelectedPage();
});

const noteDialog = document.querySelector("#note-dialog");
const noteForm = document.querySelector("#note-form");
const noteFields = noteForm.querySelector("fieldset");
const noteText = noteForm.querySelector("textarea");
const picker = noteForm.querySelector("input");
const attachments = document.querySelector("#attachments");
const noteStatus = document.querySelector("#note-status");
const files = new Set();
let draftReady = false;
let draftReadFailed = false;
let revision;
let noteId;
let resumeDraft = false;
let timer;
let writing;
let filesDirty = false;
const noteTarget = document.querySelector("#note-target");
const draftStatus = document.querySelector("#draft-status");

function draftError() {
  setStatus(draftStatus, "error", "Не удалось сохранить черновик. Не закрывайте окно, попробуйте снова.");
}

function updateSize() {
  const bytes = [...files].reduce((n,f) => n+f.size,0);
  document.querySelector("#file-size").textContent = files.size ? "Вложений: " + files.size + " · " + (bytes < 104858 ? "< 0,1" : (bytes/1048576).toLocaleString("ru",{maximumFractionDigits:1})) + " из 20 МиБ" : "Лимиты вложений";
}
function rememberNote(withFiles = false) {
  updateSize();
  clearTimeout(timer);
  timer = undefined;
  filesDirty ||= withFiles;
  revision = crypto.randomUUID();
  const meta = { revision, draftId: noteId, pageId: noteTarget.value, text: noteText.value,
    start: noteText.selectionStart, end: noteText.selectionEnd };
  setStatus(draftStatus, "pending", "Сохраняем черновик…");
  writing = saveDraft(meta, filesDirty ? [...files] : undefined).then(() => {
    if (revision === meta.revision) {
      filesDirty = false;
      if (!timer) setStatus(draftStatus, "success", "Черновик сохранён");
    }
    return true;
  }, () => {
    if (revision === meta.revision) draftError();
    return false;
  });
  return writing;
}

function sizeNote() {
  noteText.style.height = "auto";
  noteText.style.height = Math.min(220, noteText.scrollHeight + 4) + "px";
}
noteText.oninput = () => {
  sizeNote();
  setStatus(draftStatus, "pending", "Сохраняем черновик…");
  timer ??= setTimeout(() => rememberNote(), 180);
};
document.querySelector("#target-filter").oninput = event => {
  const query = event.target.value.trim().toLowerCase();
  for (const option of noteTarget.options) option.hidden = !!option.value && !option.text.toLowerCase().includes(query);
  noteTarget.size = query ? 4 : 1;
};
noteTarget.onchange = () => {
  const filter = document.querySelector("#target-filter");
  filter.value = "";
  filter.dispatchEvent(new Event("input"));
  rememberNote();
};
noteForm.onkeydown = event => {
  if (event.ctrlKey && event.key === "Enter") { event.preventDefault(); noteForm.requestSubmit(); }
};
noteDialog.ondragover = event => {
  event.preventDefault();
  noteDialog.classList.add("dragging");
};
noteDialog.ondragleave = () => noteDialog.classList.remove("dragging");
noteDialog.ondrop = event => {
  event.preventDefault();
  noteDialog.classList.remove("dragging");
  attachFiles(event.dataTransfer.files);
};
function flushNote() {
  if (timer && noteDialog.open) rememberNote();
}
window.addEventListener("pagehide", flushNote);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushNote(); });

async function restoreNote(deferOpen = false) {
  let stage = "Открытие хранилища";
  draftReadFailed = true;
  try {
    await openDrafts();
    stage = "Чтение черновика";
    await writing;
    const draft = await readDraft();
    resumeDraft = Boolean(draft);
    if (!draft) {
      draftReadFailed = false;
      return;
    }
    if (!state.configured) return;
    if (deferOpen) {
      draftReadFailed = false;
      return;
    }
    stage = "Восстановление заметки";
    revision = draft.revision;
    noteId = draft.draftId || crypto.randomUUID();
    noteText.value = draft.text;
    attachFiles(draft.files, true);
    openNote(draft.pageId);
    if (!noteTarget.value) setStatus(noteStatus, "error", "Исходная страница недоступна. Выберите другую страницу для заметки.");
    noteText.setSelectionRange(draft.start, draft.end);
    draftReadFailed = false;
  } catch (error) {
    console.error(stage, error);
    setStatus(treeStatus, "error", `${stage} — ${error?.name || "ошибка"}. Нажмите карандаш для повторной попытки.`);
  } finally {
    draftReady = true;
    updateActions();
  }
}

async function showCaptureError(note, request) {
  const {snipError} = await chrome.storage.session?.get("snipError") || {};
  if (!snipError || !!snipError.note !== note) return;
  if (note ? !noteDialog.open : request !== recordFormRequest) return;
  setStatus(note ? noteStatus : createStatus, "error", snipError.message || snipError);
  await chrome.storage.session.remove("snipError");
}

function openNote(pageId) {
  const byId = entriesById();
  document.querySelector("#target-filter").value = "";
  noteTarget.replaceChildren(new Option("Выберите страницу или запись", ""));
  for (const page of state.notionTree?.pages || []) {
    noteTarget.add(new Option(pagePath(page, byId).map(p => p.name).join(" / "), page.id));
  }
  noteTarget.value = pageId;
  if (!noteTarget.value) noteTarget.selectedIndex = 0;
  updateSize();
  noteDialog.showModal();
  sizeNote();
  noteText.focus();
  checkPicker(null,true);
  showCaptureError(true);
}

newNote.addEventListener("click", () => {
  if (draftReadFailed || resumeDraft) {
    draftReady = false;
    updateActions();
    setStatus(treeStatus, "");
    return restoreNote();
  }
  noteId = crypto.randomUUID();
  openNote(state.selectedPage.id);
  rememberNote(true);
});

function attachFiles(incoming, restoring = false) {
  if (noteFields.disabled || noteFields.inert) return;
  setStatus(noteStatus, "");
  const batch = [...files, ...incoming];
  if (batch.length > 20 || batch.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
    const message = "Лимит — 20 файлов и 20 МиБ на заметку.";
    setStatus(noteStatus, "error", message);
    return message;
  }
  if (batch.some(file => !file.size)) return setStatus(noteStatus, "error", "Пустые файлы прикрепить нельзя.");
  for (const file of incoming) {
    files.add(file);
    const row = document.createElement("div");
    if (file.type.startsWith("image/")) {
      const preview = document.createElement("img");
      preview.alt = "";
      preview.src = URL.createObjectURL(file);
      preview.alt = "Просмотреть " + file.name;
      preview.tabIndex = 0;
      preview.setAttribute("role","button");
      preview.onclick = () => {
        const images = [...files].filter(item => item.type.startsWith("image/"));
        previewFiles(images,images.indexOf(file),item => {
          const index = [...files].indexOf(item);
          attachments.children[index].querySelector("button").click();
        });
      };
      preview.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); preview.click(); }
      };
      row.append(preview);
    }
    const label = document.createElement("span");
    label.textContent = file.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "Удалить " + file.name);
    remove.onclick = () => {
      files.delete(file);
      const preview = row.querySelector("img");
      if (preview) URL.revokeObjectURL(preview.src);
      row.remove();
      rememberNote(true);
    };
    row.append(label, remove);
    attachments.append(row);
  }
  if (!restoring) rememberNote(true);
}

document.querySelector("#attach").onclick = () => picker.click();
picker.onchange = () => {
  attachFiles(picker.files);
  picker.value = "";
};
noteDialog.onpaste = event => {
  if (!event.clipboardData.files.length) return;
  event.preventDefault();
  attachFiles(event.clipboardData.files);
};
document.querySelector("#cancel-note").onclick = () => noteDialog.dispatchEvent(new Event("cancel", {cancelable:true}));
document.querySelector("#delete-note").onclick = async () => {
  if ((files.size || noteText.value) && !confirm("Удалить заметку и все её вложения из черновика?")) return;
  clearTimeout(timer);
  timer = undefined;
  noteFields.disabled = true;
  try {
    await writing;
    await clearDraft(revision);
    if (noteDialog.querySelector(".images-record.confirm")) await callPagePicker("close").catch(() => {});
    resumeDraft = false;
    noteDialog.close();
  } catch {
    setStatus(noteStatus, "error", "Не удалось удалить черновик.");
  } finally {
    noteFields.disabled = false;
  }
};
noteDialog.oncancel = async event => {
  if (event.target !== noteDialog) return;
  event.preventDefault();
  if (noteFields.disabled || noteFields.inert) return;
  noteFields.disabled = true;
  if (await rememberNote()) {
    resumeDraft = true;
    noteDialog.close();
    setStatus(treeStatus, "success", "Черновик сохранён. Нажмите карандаш, чтобы продолжить.");
  }
  noteFields.disabled = false;
};
noteDialog.onclose = () => {
  for (const image of attachments.querySelectorAll("img")) URL.revokeObjectURL(image.src);
  attachments.replaceChildren();
  files.clear();
  const imageButton = noteDialog.querySelector(".images-record");
  imageButton.classList.remove("confirm");
  imageButton.firstElementChild.removeAttribute("hidden");
  imageButton.lastElementChild.setAttribute("hidden","");
  imageButton.title = "Выбрать картинки на странице";
  noteForm.reset();
  filesDirty = false;
  setStatus(draftStatus, "");
  setStatus(noteStatus, "");
  updateActions();
};

function installRetry(selector, form) {
  const button = document.querySelector(selector);
  button.onclick = () => {
    if (confirm("Проверьте, что операция ещё не выполнена в Notion. Повторить отправку?")) form.requestSubmit();
  };
  form.addEventListener("submit", () => button.hidden = true);
  form.closest("dialog").addEventListener("close", () => button.hidden = true);
  return button;
}
const retryNote = installRetry("#retry-note", noteForm);
const retryCreate = installRetry("#retry-create", createForm);
noteForm.onsubmit = async event => {
  event.preventDefault();
  if (noteFields.disabled || noteFields.inert) return;
  if (noteDialog.querySelector(".images-record.confirm")) return setStatus(noteStatus, "error", "Сначала подтвердите выбор изображений.");
  const text = noteText.value.trim();
  if (!noteTarget.value) return setStatus(noteStatus, "error", "Выберите страницу для заметки.");
  if (!text && !files.size) return setStatus(noteStatus, "error", "Введите текст или прикрепите файл.");
  noteFields.disabled = true;
  setStatus(noteStatus, "pending", "Сохраняем в Notion…");
  try {
    if (!await rememberNote()) throw new Error("Не удалось записать заметку. Проверьте свободное место.");
    const destinationId = noteTarget.value;
    const result = await command("save-note", { id: destinationId, revision });
    if (!result.ok && !result.queued) throw new Error(result.error);
    resumeDraft = false;
    noteDialog.close();
    if (!result.queued) afterSave(destinationId);
  } catch (error) {
    retryNote.hidden = false;
    setStatus(noteStatus, "error", error.message);
  } finally {
    noteFields.disabled = false;
  }
};

save.addEventListener("click", saveTab);

async function saveTab() {
  const id = state.selectedPage.id;
  saving = true;
  updateActions();
  try {
    const saved = await command("save-page", { id, url: tab.url, title: tab.title });
    if (saved.ok) afterSave(id);
  } catch (error) {
    renderResult({ state: "error", message: error.message });
  } finally {
    saving = false;
    updateActions();
  }
}

function rememberRecord(parked = false) {
  if (!createsRecord || !dialog.open || createFields.disabled) return;
  const id = newDatabase.value;
  const fields = recordDraft?.databaseId === id ? recordDraft.fields : {};
  const attachments = recordControls?.attachments() ?? (recordDraft?.databaseId === id ? recordDraft.attachments : {});
  const pasteTarget = recordControls ? recordControls.pasteTarget() : recordDraft?.databaseId === id ? recordDraft.pasteTarget : undefined;
  recordDraft = {
    draftId: recordDraft?.databaseId === id && recordDraft.draftId || crypto.randomUUID(),
    databaseId: id, name: newName.value, revision: crypto.randomUUID(), parked, attachments, pasteTarget,
    fields: recordControls?.draftFields() ?? fields
  };
  autofillRevision = recordEdited ? undefined : recordDraft.revision;
  recordWrite = saveRecordDraft(recordDraft, attachments !== storedAttachments, !recordEdited).then(() => {
    storedAttachments = attachments;
    return true;
  }).catch(() => {
    setStatus(createStatus, "error", "Не удалось сохранить черновик записи. Не закрывайте окно.");
    return false;
  });
}

async function callPagePicker(action, params) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: pagePicker, args: [action, params || null]
  });
  return frame?.result;
}

async function checkPicker(request, note = false) {
  if (!canSaveTab || !chrome.scripting) return;
  const current = await callPagePicker("status").catch(() => null);
  if ((!note && request !== recordFormRequest) || current?.mode !== "images" || current.draftId !== (note ? noteId : recordDraft?.draftId)) return;
  const button = note ? noteDialog.querySelector(".images-record") : [...recordFields.querySelectorAll(".images-record")].find(b => b.dataset.field === current.field);
  if (!button) return;
  button.classList.add("confirm");
  button.title = current.count ? `Прикрепить картинки (${current.count})` : "Завершить выбор";
  button.setAttribute("aria-label", button.title);
  button.firstElementChild.setAttribute("hidden", "");
  button.lastElementChild.removeAttribute("hidden");
  button.scrollIntoView({ block: "nearest" });
}

const reloadPicker = document.querySelector("#reload-picker");
reloadPicker.onclick = async () => {
  if (await recordWrite) chrome.runtime.reload();
};
dialog.addEventListener("close", () => { reloadPicker.hidden = true; });

recordFields.addEventListener("click", startAttachment);
noteDialog.addEventListener("click", startAttachment);
async function startAttachment(event) {
  const note = noteDialog.open;
  const fieldset = note ? noteFields : createFields;
  const root = note ? noteDialog : recordFields;
  const feedback = note ? noteStatus : createStatus;
  const button = event.target.closest(".crop-record,.images-record");
  if (!button || fieldset.disabled) return;
  const field = note ? "note" : button.dataset.field;
  const mode = button.classList.contains("crop-record") ? "crop" : "images";
  fieldset.disabled = true;
  setStatus(feedback, "pending", "Подготавливаем вложения…");
  try {
    if (!await (note ? rememberNote() : recordWrite)) throw new Error("Не удалось сохранить черновик.");
    const draftId = note ? noteId : recordDraft.draftId;
    if (button.classList.contains("confirm")) {
      const choice = await callPagePicker("collect");
      if (!choice || choice.field !== field || choice.draftId !== draftId) throw new Error("Выбор завершён. Откройте расширение заново.");
      if (choice.images.some(data => !data)) throw new Error("Картинки ещё загружаются. Повторите через секунду.");
      const files = await Promise.all(choice.images.map(pickedFile));
      if (files.length) {
        fieldset.disabled = false;
        const error = note ? attachFiles(files) : recordControls.addFiles(field, files);
        fieldset.disabled = true;
        if (error) throw new Error(error);
        if (!await (note ? rememberNote() : recordWrite)) throw new Error("Не удалось сохранить картинки.");
      }
      await callPagePicker("close");
      button.classList.remove("confirm");
      button.firstElementChild.removeAttribute("hidden");
      button.lastElementChild.setAttribute("hidden", "");
      button.title = "Выбрать картинки на странице";
      button.setAttribute("aria-label", button.title);
      setStatus(feedback, "");
      return;
    }
    if (root.querySelector(".images-record.confirm")) throw new Error("Сначала завершите выбор картинок галочкой или нажмите Esc на странице.");
    if (mode === "images" && state.pickerVersion !== 2) {
      if (!note) reloadPicker.hidden = false;
      throw new Error("В браузере ещё работает старая панель выбора. Перезагрузите расширение и снова откройте черновик.");
    }
    await command("start-picker", { tabId: tab.id, field, draftId, mode, note, side });
    if (side) {
      setStatus(feedback,"pending","Завершите выбор на странице. Esc отменяет выделение.");
      const resume = document.createElement("button");
      resume.type = "button";
      resume.textContent = "Вернуться к форме";
      resume.onclick = () => location.reload();
      fieldset.inert = true;
      fieldset.closest("dialog").append(resume);
    } else window.close();
  } catch (error) {
    setStatus(feedback, "error", error.message);
  } finally {
    fieldset.disabled = false;
  }
}

async function loadRecordForm() {
  createFields.classList.remove("layout-ready");
  const request = ++recordFormRequest;
  recordControls = undefined;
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
    const properties = document.querySelector("#properties");
    properties.hidden = !form.fields.length;
    recordTemplateId = form.templateId;
    const autofill = !recordEdited && !Object.keys(recordDraft?.attachments || {}).length;
    recordControls = renderRecordFields(recordFields, form.fields, autofill ? {} : recordDraft?.fields, recordDraft?.attachments, recordDraft?.pasteTarget);
    await fieldLayout(newDatabase.value,form.fields,recordFields,newName,() => tab,autofill,recordControls,() => recordEdited,
      () => request === recordFormRequest && dialog.open);
    if (request !== recordFormRequest || !dialog.open) return;
    checkPicker(request);
    showCaptureError(false, request);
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

function openCreate(draft) {
  const databases = databasesForCreation().sort((left, right) => nameOrder.compare(left.name, right.name));
  createsRecord = databases.length > 0;
  parentForNewPage = state.selectedPage;
  createForm.reset();
  createFields.classList.remove("layout-ready");
  const cancel = document.querySelector("#cancel-create");
  document.querySelector("#delete-create").hidden = !createsRecord;
  cancel.title = createsRecord ? "Закрыть и сохранить черновик" : "Отмена";
  cancel.setAttribute("aria-label", cancel.title);
  document.querySelector("#create-title").textContent = createsRecord ? "Новая запись в базе" : "Новая подстраница";
  document.querySelector("#database-field").hidden = databases.length < 2;
  newDatabase.replaceChildren(...databases.map((database) => new Option(database.name, database.id)));
  // Old drafts have no edit marker. Preserve them rather than guessing their origin.
  recordEdited = !!draft && (draft.revision !== autofillRevision || Object.keys(draft.attachments || {}).length > 0);
  if (draft) {
    newDatabase.value = draft.databaseId;
    if (recordEdited) newName.value = draft.name;
  }
  const parentHint = document.querySelector("#new-parent");
  parentHint.hidden = databases.length > 1;
  parentHint.textContent = createsRecord ? `База «${databases[0].name}»` : `Внутри «${parentForNewPage.name}»`;
  recordOptions.hidden = !createsRecord;
  submitCreate.disabled = false;
  setStatus(createStatus, "");
  dialog.showModal();
  if (createsRecord) {
    loadRecordForm();
    rememberRecord();
  }
}

add.addEventListener("click", () => {
  const databases = databasesForCreation();
  const resume = databases.some(db => db.id === recordDraft?.databaseId);
  if (recordDraft && databases.length && !resume && !confirm("Заменить незавершённую запись в другой базе?")) return;
  openCreate(resume ? recordDraft : null);
});

createForm.addEventListener("input", event => {
  if (event.target === newDatabase) return;
  if (event.target !== recordFields || event.detail?.manual) recordEdited = true;
  if (Object.keys(recordControls?.attachments() || {}).length) recordEdited = true;
  rememberRecord();
});
recordFields.addEventListener("file-status", event => setStatus(createStatus, event.detail ? "error" : "", event.detail));
document.addEventListener("paste", event => {
  if (!dialog.open || !createsRecord || createFields.disabled || createFields.inert || document.querySelector("#paste-dialog").open || document.querySelector("#file-preview").open || document.querySelector("#layout").open) return;
  const incoming = [...(event.clipboardData?.files || [])];
  if (!incoming.length) return;
  event.preventDefault();
  event.stopPropagation();
  const error = recordControls ? recordControls.paste(incoming) : "Дождитесь загрузки полей базы.";
  setStatus(createStatus, error ? "error" : "", error);
}, true);
newDatabase.addEventListener("change", () => {
  if (recordDraft && (Object.keys(recordDraft.fields).length || Object.keys(recordDraft.attachments || {}).length)
    && !confirm("Смена базы удалит изменения полей и вложения. Название останется. Сменить базу?")) {
    newDatabase.value = recordDraft.databaseId;
    return;
  }
  loadRecordForm();
  rememberRecord();
});
retryRecordFields.addEventListener("click", loadRecordForm);
document.querySelector("#cancel-create").onclick = () => {
  if (createsRecord) dialog.dispatchEvent(new Event("cancel", {cancelable:true}));
  else dialog.close();
};
document.querySelector("#delete-create").addEventListener("click", async () => {
  if (!confirm("Удалить черновик записи вместе с вложениями?")) return;
  if (createsRecord && recordDraft) {
    createFields.disabled = true;
    try {
      await recordWrite;
      await clearRecordDraft(recordDraft.revision);
      if (recordFields.querySelector(".images-record.confirm")) await callPagePicker("close").catch(() => {});
      recordDraft = undefined;
      storedAttachments = undefined;
    } catch {
      setStatus(createStatus, "error", "Не удалось удалить черновик записи.");
      return;
    } finally {
      createFields.disabled = false;
    }
  }
  dialog.close();
});
dialog.addEventListener("cancel", async (event) => {
  if (event.target !== dialog) return;
  if (createFields.disabled || createFields.inert) event.preventDefault();
  else if (createsRecord) {
    event.preventDefault();
    rememberRecord(true);
    createFields.disabled = true;
    const ok = await recordWrite;
    createFields.disabled = false;
    if (!ok) return;
    dialog.close();
  }
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (createFields.disabled || submitCreate.disabled) return;
  if (createsRecord && recordFields.querySelector(".images-record.confirm")) {
    return setStatus(createStatus, "error", "Подтвердите выбор картинок галочкой у поля.");
  }
  if (createsRecord) rememberRecord();
  createFields.disabled = true;
  setStatus(createStatus, "pending", createsRecord ? "Создаём запись…" : "Создаём подстраницу…");
  try {
    const parentId = createsRecord ? newDatabase.value : parentForNewPage.id;
    const data = { parentId, name: newName.value };
    if (createsRecord) {
      if (!await recordWrite) throw new Error("Не удалось сохранить черновик. Проверьте свободное место.");
      data.revision = recordDraft.revision;
      data.form = { templateId: recordTemplateId, changes: recordControls.changes() };
    }
    const result = await command(createsRecord ? "create-record" : "create-page", data);
    if (createsRecord) {
      recordDraft = undefined;
      storedAttachments = undefined;
    }
    dialog.close();
    if (result.queued) {
      setStatus(treeStatus,"error",result.message);
      return;
    }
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
    afterSave(result.createdPage.id);
  } catch (error) {
    retryCreate.hidden = false;
    setStatus(createStatus, "error", error.message);
  } finally {
    createFields.disabled = false;
  }
});

async function initializePopup() {
  // A second editor must not overwrite the open panel's draft.
  if (chrome.runtime.getContexts) {
    const panels = await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]});
    if (panels.length > (side ? 1 : 0)) {
      const notice = document.createElement("p");
      notice.textContent = "Редактор открыт в боковой панели. Продолжите там или закройте панель.";
      document.body.replaceChildren(notice);
      return;
    }
  }
  const [configuration, { lastClip }] = await Promise.all([
    readExtensionState(),
    chrome.storage.local.get("lastClip")
  ]);
  const {treeView} = await chrome.storage.local.get("treeView");
  if (treeView) {
    for (const id of treeView.opened) opened.add(id);
    for (const [id,count] of treeView.limits) branchLimits.set(id,count);
    activeDatabaseId = treeView.database || undefined;
  }
  applyState(configuration,!treeView);
  if (treeView) {
    tree.scrollTop = treeView.scroll;
    rememberTree();
  }
  renderResult(lastClip);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (side && area === "session" && changes.pickerReturn?.newValue) {
      const id = changes.pickerReturn.newValue;
      if (id === noteId || id === recordDraft?.draftId) location.reload();
    }
    const progress = changes.uploadProgress?.newValue;
    if (area === "local" && progress) {
      const note = progress.kind === "note";
      if (note ? noteDialog.open && noteFields.disabled : dialog.open && createFields.disabled) {
        setStatus(note ? noteStatus : createStatus, "pending", "Загружено файлов: " + progress.done + " из " + progress.total);
      }
    }
    if (area === "local" && changes.lastClip) renderResult(changes.lastClip.newValue);
    if (area === "local" && changes.settings && changes.settings.oldValue?.token !== changes.settings.newValue?.token) {
      clearTimeout(timer);
      timer = undefined;
      if (side) location.reload(); else window.close();
    }
  });
  const databases = configuration.notionTree?.databases;
  const hasDatabaseLinks = Array.isArray(databases) && databases.every((database) => Object.hasOwn(database, "databaseId"));
  if (configuration.configured && !hasDatabaseLinks) {
    await runTreeAction("refresh-tree", {}, "Загружаем дерево страниц…");
  }
  if (state.configured) {
    try {
      await openDrafts();
      recordDraft = await readRecordDraft();
      autofillRevision = await readAutofillRevision();
      storedAttachments = recordDraft?.attachments;
    } catch {
      setStatus(treeStatus, "error", "Не удалось прочитать черновик записи.");
    }
  }
  const {shortcut} = await chrome.storage.session?.get("shortcut") || {};
  const action = shortcut && shortcut.tabId === tab?.id && Date.now()-shortcut.time < 10000 ? shortcut.action : "";
  if (shortcut) await chrome.storage.session.remove("shortcut");
  const database = state.notionTree?.databases?.find(db => db.id === recordDraft?.databaseId);
  if (database && (!recordDraft.parked || action === "record") && !["note","shot"].includes(action)) {
    activeDatabaseId = database.id;
    applyState(state, true);
    openCreate(recordDraft);
  } else if (recordDraft && !database) {
    setStatus(treeStatus, "error", "База черновика недоступна. Обновите дерево.");
  }
  await restoreNote(dialog.open || action === "record");
  if (action === "record" && !dialog.open && !add.disabled) add.click();
  if (["note","shot"].includes(action)) {
    if (!noteDialog.open && state.selectedPage) {
      activeDatabaseId = undefined;
      updateActions();
      newNote.click();
    }
    if (noteDialog.open && action === "shot") noteDialog.querySelector(".crop-record").click();
  }
  if (action && !dialog.open && !noteDialog.open) setStatus(treeStatus,"error","Выберите подходящую страницу или базу.");
  if (chrome.permissions) {
    const native = await chrome.permissions.contains({permissions:["nativeMessaging"]});
    for (const button of document.querySelectorAll(".crop-record")) {
      button.title = native ? "Снимок экрана · Ножницы Windows" : "Снимок области вкладки";
    }
  }
  await checkSelectedPage();
}

try {
  await initializePopup();
} catch (error) {
  renderResult({ state: "error", message: error.message });
  offerExtensionReload(error);
}
