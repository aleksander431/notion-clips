import { previewFiles } from "./extras.js";
import { createOptionControl } from "./record-options.js";

function createInput(type, value) {
  const input = document.createElement("input");
  input.type = type;
  input.value = value ?? "";
  return input;
}

function labeledControl(name, control) {
  const label = document.createElement("label");
  const caption = document.createElement("span");
  caption.textContent = name;
  label.append(caption, control);
  return label;
}

function dateInput(value, timeZone) {
  const withTime = Boolean(value?.includes("T"));
  const input = createInput(withTime ? "datetime-local" : "date", withTime ? value.slice(0, 16) : value);
  const initialValue = input.value;
  const offset = withTime && !timeZone ? value.match(/Z$|[+-]\d\d:\d\d$/)?.[0] || "" : "";
  return {
    input,
    read() {
      if (!input.value) return null;
      return input.value === initialValue ? value : input.value + offset;
    }
  };
}

function controlFor(field, index) {
  const { name, type, value } = field;
  if (type === "date") {
    const timeZone = value?.time_zone || null;
    const start = dateInput(value?.start, timeZone);
    const end = dateInput(value?.end, timeZone);
    const element = document.createElement("div");
    element.className = "record-dates";
    element.append(labeledControl(name, start.input), labeledControl("До (необязательно)", end.input));
    return { element, read: () => {
      const from = start.read();
      const to = end.read();
      return from || to ? { start: from, end: to, time_zone: timeZone } : null;
    } };
  }

  if (type === "checkbox") {
    const input = createInput("checkbox");
    input.checked = value;
    const element = labeledControl(name, input);
    element.className = "record-checkbox";
    return { element, read: () => input.checked };
  }

  if (["select", "multi_select", "status"].includes(type)) {
    return createOptionControl(field, index);
  }

  if (type === "rich_text") {
    const text = document.createElement("textarea");
    text.rows = 2;
    text.value = value;
    return { element: labeledControl(name, text), read: () => text.value };
  }

  const input = createInput(type === "phone_number" ? "tel" : type, value);
  if (type === "number") input.step = "any";
  else input.maxLength = 2000;
  return { element: labeledControl(name, input), read: () => {
    if (!input.value.trim()) return null;
    return type === "number" ? input.valueAsNumber : input.value.trim();
  } };
}

export function renderRecordFields(container, fields, saved = {}, attachments = {}, pasteTarget) {
  const fileFields = new Map();
  const controls = fields.map((field, index) => {
    if (field.type !== "files") return { id: field.id, ...controlFor(field, index) };
    const element = document.querySelector("#record-file-field").content.firstElementChild.cloneNode(true);
    const button = element.querySelector(".paste-record");
    button.id = `paste-record-${index}`;
    button.setAttribute("aria-label", "Вставить через Ctrl+V в поле " + field.name);
    for (const action of element.querySelectorAll(".crop-record,.images-record")) {
      action.dataset.field = field.id;
      action.setAttribute("aria-label", action.title + " — " + field.name);
    }
    element.querySelector(".attach-record").setAttribute("aria-label", "Выбрать файлы для поля " + field.name);
    element.querySelector(".file-label").textContent = field.name;
    if (field.value?.length) {
      const hint = element.querySelector("p");
      hint.hidden = false;
      hint.textContent = "Новые файлы заменят вложения шаблона в этом поле.";
    }
    fileFields.set(field.id, element);
    return { id: field.id, element, read: () => null };
  });
  container.replaceChildren(...controls.map((control) => control.element));
  const uploads = bindAttachments(container, fileFields, attachments, pasteTarget);
  const initialValues = controls.map((control) => JSON.stringify(control.read()));
  // Files are stored in attachments. Never snapshot or restore the browser's fake path.
  const inputs = control => [...control.element.querySelectorAll('input:not([type="file"]), textarea')];
  function snapshot(control) {
    if (control.restore) return { value: control.read(), query: control.query(), cleared: control.cleared() };
    return inputs(control).map(input => input.type === "checkbox" ? input.checked : input.value);
  }
  const defaults = controls.map(control => JSON.stringify(snapshot(control)));
  controls.forEach((control, index) => {
    const draft = saved[control.id];
    if (!draft || draft.type !== fields[index].type) return;
    if (control.restore) control.restore(draft.data.value, draft.data.query, draft.data.cleared);
    else inputs(control).forEach((input, i) => {
      if (input.type === "checkbox") input.checked = draft.data[i];
      else input.value = draft.data[i];
    });
  });
  function draftFields() {
    const values = [];
    controls.forEach((control, index) => {
      const data = snapshot(control);
      if (JSON.stringify(data) !== defaults[index]) values.push([control.id, { type: fields[index].type, data }]);
    });
    return Object.fromEntries(values);
  }
  function changes() {
    const changed = [];
    controls.forEach(({ id, read }, index) => {
      const value = read();
      if (JSON.stringify(value) !== initialValues[index]) changed.push([id, value]);
    });
    return Object.fromEntries(changed);
  }
  function setDefault(id,value,replace = false) {
    const control = controls.find(c => c.id === id);
    if (control?.restore && (replace || (!control.read() && !control.query()))) control.restore(value,"");
  }
  function clearValues() {
    uploads.clearFiles();
    controls.forEach((control,index) => {
      const field = fields[index];
      if (field.type === "files") return;
      if (control.restore) {
        control.restore(field.type === "multi_select" ? [] : null,"",true);
      } else for (const input of inputs(control)) {
        if (input.type === "checkbox") input.checked = false;
        else input.value = "";
      }
    });
  }
  return { changes, draftFields, setDefault, clearValues, ...uploads };
}

function bindAttachments(container, fields, initial, savedTarget) {
  let attachments = initial;
  let targetId;
  function select(id) {
    targetId = id;
    for (const [key, field] of fields) {
      const button = field.querySelector(".paste-record");
      button.setAttribute("aria-pressed", String(key === id));
      button.title = key === id ? "Снять выбор для Ctrl+V" : "Выбрать для вставки через Ctrl+V";
    }
  }
  select(fields.has(savedTarget) ? savedTarget : undefined);
  function display(id) {
    const list = fields.get(id).querySelector(".file-list");
    list.replaceChildren();
    (attachments[id] || []).forEach((file, index) => {
      const row = document.createElement("div");
      const size = file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " МиБ" : Math.ceil(file.size / 1024) + " КиБ";
      row.title = file.name + " · " + size;
      const image = file.type.startsWith("image/");
      const tile = document.createElement(image ? "button" : "span");
      tile.className = "file-tile";
      const extension = file.name.match(/\.([a-z0-9]{1,7})$/i);
      tile.textContent = extension ? extension[1].toUpperCase() : "Файл";
      if (image) {
        tile.type = "button";
        tile.setAttribute("aria-label", "Просмотреть " + row.title);
        const img = document.createElement("img");
        img.alt = "";
        const url = URL.createObjectURL(file);
        img.onload = () => URL.revokeObjectURL(url);
        img.onerror = () => {
          URL.revokeObjectURL(url);
          img.remove();
        };
        img.src = url;
        tile.prepend(img);
        tile.onclick = () => {
          const images = attachments[id].filter(item => item.type.startsWith("image/"));
          previewFiles(images,images.indexOf(file), item => {
            const remaining = [...attachments[id]];
            remaining.splice(remaining.indexOf(item),1);
            update(id,remaining);
          });
        };
      }
      row.append(tile);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary remove-file";
      remove.textContent = "×";
      remove.title = "Удалить " + file.name;
      remove.setAttribute("aria-label", remove.title);
      remove.onclick = () => update(id, attachments[id].filter((_, i) => i !== index));
      row.append(remove);
      list.append(row);
    });
  }
  function update(id, files) {
    attachments = { ...attachments, [id]: files };
    if (!files.length) delete attachments[id];
    display(id);
    container.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function add(id, incoming) {
    const batch = [...Object.values(attachments).flat(), ...incoming];
    if (batch.some(file => !file.size)) return "Пустые файлы прикрепить нельзя.";
    if (batch.length > 20 || batch.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
      return "Лимит на запись — 20 файлов и 20 МиБ суммарно.";
    }
    update(id, [...(attachments[id] || []), ...incoming]);
    return "";
  }
  for (const [id, element] of fields) {
    const picker = element.querySelector("input");
    const button = element.querySelector(".attach-record");
    element.querySelector(".paste-record").onclick = () => {
      select(targetId === id ? undefined : id);
      container.dispatchEvent(new Event("input", { bubbles: true }));
      container.dispatchEvent(new CustomEvent("file-status", { detail: "" }));
    };
    button.onclick = () => picker.click();
    picker.oninput = event => event.stopPropagation();
    picker.onchange = () => {
      const error = add(id, picker.files);
      picker.value = "";
      button.focus();
      container.dispatchEvent(new CustomEvent("file-status", { detail: error }));
    };
    display(id);
  }
  return {
    clearFiles() {
      attachments = {};
      select(undefined);
      for (const id of fields.keys()) display(id);
    },
    attachments: () => attachments,
    addFiles: add,
    pasteTarget: () => targetId,
    paste(files) {
      if (!fields.size) return "В базе нет поля для файлов.";
      const visible = new Map([...fields].filter(([,node]) => !node.hidden));
      if (!visible.size) return "Покажите файловые поля кнопкой «Все поля».";
      if (visible.size === 1) return add(visible.keys().next().value, files);
      if (visible.has(targetId)) return add(targetId, files);
      const dialog = document.querySelector("#paste-dialog");
      const choices = dialog.querySelector("#paste-choices");
      choices.replaceChildren();
      for (const [id, element] of visible) {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "secondary";
        choice.textContent = element.querySelector(".file-label").textContent;
        choice.onclick = () => {
          dialog.close();
          select(id);
          const error = add(id, files);
          container.dispatchEvent(new CustomEvent("file-status", { detail: error }));
          element.scrollIntoView({ block: "nearest" });
        };
        choices.append(choice);
      }
      dialog.querySelector(":scope > button").onclick = () => dialog.close();
      dialog.onclose = () => choices.replaceChildren();
      dialog.showModal();
      return "";
    }
  };
}
