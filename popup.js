import { notionPageUrl, webUrl } from "./notion.js";
import { offerExtensionReload, readExtensionState } from "./extension-state.js";
import { renderRecordFields } from "./record-fields.js";
import { openDrafts, readDraft, saveDraft, clearDraft, readRecordDraft, saveRecordDraft, clearRecordDraft } from "./draft.js";

const panel = document.querySelector("#notion-pages");
const tree = document.querySelector("#tree");
const newNote = document.querySelector("#new-note");
const search = document.querySelector("#tree-search");
let treeScroll = 0;
let lastQuery = "";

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
let recordWrite;
let storedAttachments;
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
  lastQuery = query;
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
      if (query && byId.has(page.parentId)) {
        const context = document.createElement("span");
        context.className = "result-path";
        context.textContent = pagePath(page, byId).slice(0, -1).map(item => item.name).join(" / ");
        pick.append(context);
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
let resumeDraft = false;
let timer;
let writing;
let filesDirty = false;
const noteTarget = document.querySelector("#note-target");
const draftStatus = document.querySelector("#draft-status");

function draftError() {
  setStatus(draftStatus, "error", "Не удалось сохранить черновик. Не закрывайте окно, попробуйте снова.");
}

function rememberNote(withFiles = false) {
  clearTimeout(timer);
  timer = undefined;
  filesDirty ||= withFiles;
  revision = crypto.randomUUID();
  const meta = { revision, pageId: noteTarget.value, text: noteText.value,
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

noteText.oninput = () => {
  setStatus(draftStatus, "pending", "Сохраняем черновик…");
  timer ??= setTimeout(() => rememberNote(), 180);
};
noteTarget.onchange = () => rememberNote();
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

function openNote(pageId) {
  const byId = entriesById();
  noteTarget.replaceChildren(new Option("Выберите страницу или запись", ""));
  for (const page of state.notionTree?.pages || []) {
    noteTarget.add(new Option(pagePath(page, byId).map(p => p.name).join(" / "), page.id));
  }
  noteTarget.value = pageId;
  if (!noteTarget.value) noteTarget.selectedIndex = 0;
  noteDialog.showModal();
  noteText.focus();
}

newNote.addEventListener("click", () => {
  if (draftReadFailed || resumeDraft) {
    draftReady = false;
    updateActions();
    setStatus(treeStatus, "");
    return restoreNote();
  }
  openNote(state.selectedPage.id);
  rememberNote(true);
});

function attachFiles(incoming, restoring = false) {
  if (noteFields.disabled) return;
  setStatus(noteStatus, "");
  const batch = [...files, ...incoming];
  if (batch.length > 20 || batch.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
    return setStatus(noteStatus, "error", "Не добавлено. Лимит — 20 файлов и 20 МиБ на заметку.");
  }
  if (batch.some(file => !file.size)) return setStatus(noteStatus, "error", "Пустые файлы прикрепить нельзя.");
  for (const file of incoming) {
    files.add(file);
    const row = document.createElement("div");
    if (file.type.startsWith("image/")) {
      const preview = document.createElement("img");
      preview.alt = "";
      preview.src = URL.createObjectURL(file);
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
document.querySelector("#cancel-note").onclick = async () => {
  clearTimeout(timer);
  timer = undefined;
  noteFields.disabled = true;
  try {
    await writing;
    await clearDraft(revision);
    resumeDraft = false;
    noteDialog.close();
  } catch {
    setStatus(noteStatus, "error", "Не удалось удалить черновик.");
  } finally {
    noteFields.disabled = false;
  }
};
noteDialog.oncancel = async event => {
  event.preventDefault();
  if (noteFields.disabled) return;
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
  noteForm.reset();
  filesDirty = false;
  setStatus(draftStatus, "");
  setStatus(noteStatus, "");
  updateActions();
};

noteForm.onsubmit = async event => {
  event.preventDefault();
  if (noteFields.disabled) return;
  const text = noteText.value.trim();
  if (!noteTarget.value) return setStatus(noteStatus, "error", "Выберите страницу для заметки.");
  if (!text && !files.size) return setStatus(noteStatus, "error", "Введите текст или прикрепите файл.");
  noteFields.disabled = true;
  setStatus(noteStatus, "pending", "Сохраняем в Notion…");
  try {
    if (!await rememberNote()) throw new Error("Не удалось записать заметку. Проверьте свободное место.");
    const result = await command("save-note", { id: noteTarget.value, revision });
    if (!result.ok) throw new Error(result.error);
    resumeDraft = false;
    noteDialog.close();
    setStatus(treeStatus, "success", "Заметка добавлена.");
  } catch (error) {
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
    await command("save-page", { id, url: tab.url, title: tab.title });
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
    databaseId: id, name: newName.value, revision: crypto.randomUUID(), parked, attachments, pasteTarget,
    fields: recordControls?.draftFields() ?? fields
  };
  recordWrite = saveRecordDraft(recordDraft, attachments !== storedAttachments).then(() => {
    storedAttachments = attachments;
    return true;
  }).catch(() => {
    setStatus(createStatus, "error", "Не удалось сохранить черновик записи. Не закрывайте окно.");
    return false;
  });
}

async function loadRecordForm() {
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
    recordTemplateId = form.templateId;
    recordControls = renderRecordFields(recordFields, form.fields, recordDraft?.fields, recordDraft?.attachments, recordDraft?.pasteTarget);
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
  const cancel = document.querySelector("#cancel-create");
  cancel.title = createsRecord ? "Удалить черновик записи" : "Отмена";
  cancel.setAttribute("aria-label", cancel.title);
  document.querySelector("#create-title").textContent = createsRecord ? "Новая запись в базе" : "Новая подстраница";
  document.querySelector("#database-field").hidden = databases.length < 2;
  newDatabase.replaceChildren(...databases.map((database) => new Option(database.name, database.id)));
  if (draft) {
    newDatabase.value = draft.databaseId;
    newName.value = draft.name;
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
  if (event.target !== newDatabase) rememberRecord();
});
recordFields.addEventListener("file-status", event => setStatus(createStatus, event.detail ? "error" : "", event.detail));
document.addEventListener("paste", event => {
  if (!dialog.open || !createsRecord || createFields.disabled || document.querySelector("#paste-dialog").open) return;
  const incoming = [...(event.clipboardData?.files || [])];
  if (!incoming.length) return;
  event.preventDefault();
  event.stopPropagation();
  const error = recordControls ? recordControls.paste(incoming) : "Дождитесь загрузки полей базы.";
  setStatus(createStatus, error ? "error" : "", error);
}, true);
newDatabase.addEventListener("change", () => {
  loadRecordForm();
  rememberRecord();
});
retryRecordFields.addEventListener("click", loadRecordForm);
document.querySelector("#cancel-create").addEventListener("click", async () => {
  if (createsRecord && recordDraft) {
    createFields.disabled = true;
    try {
      await recordWrite;
      await clearRecordDraft(recordDraft.revision);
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
dialog.addEventListener("cancel", (event) => {
  if (createFields.disabled) event.preventDefault();
  else if (createsRecord) {
    rememberRecord(true);
    setStatus(treeStatus, "success", "Черновик сохранён. Откройте создание записи в этой базе, чтобы продолжить.");
  }
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (createFields.disabled || submitCreate.disabled) return;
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
  if (state.configured) {
    try {
      await openDrafts();
      recordDraft = await readRecordDraft();
      storedAttachments = recordDraft?.attachments;
    } catch {
      setStatus(treeStatus, "error", "Не удалось прочитать черновик записи.");
    }
  }
  const database = state.notionTree?.databases?.find(db => db.id === recordDraft?.databaseId);
  if (database && !recordDraft.parked) {
    activeDatabaseId = database.id;
    applyState(state, true);
    openCreate(recordDraft);
  } else if (recordDraft && !database) {
    setStatus(treeStatus, "error", "База черновика недоступна. Обновите дерево.");
  }
  await restoreNote(dialog.open);
  await checkSelectedPage();
} catch (error) {
  renderResult({ state: "error", message: error.message });
  offerExtensionReload(error);
}
