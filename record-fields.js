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

export function renderRecordFields(container, fields) {
  const controls = fields.map((field, index) => ({ id: field.id, ...controlFor(field, index) }));
  container.replaceChildren(...controls.map((control) => control.element));
  const initialValues = controls.map((control) => JSON.stringify(control.read()));
  return () => {
    const changed = [];
    controls.forEach(({ id, read }, index) => {
      const value = read();
      if (JSON.stringify(value) !== initialValues[index]) changed.push([id, value]);
    });
    return Object.fromEntries(changed);
  };
}
