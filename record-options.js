import { optionNameKey } from "./notion-properties.js";

function textElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function chip(option) {
  const element = textElement("span", "option-chip", option.name);
  element.dataset.color = option.color || "default";
  element.title = option.name;
  return element;
}

function statusGroups(field) {
  const byId = new Map(field.options.map((option) => [option.id, option]));
  const groups = (field.groups || []).map((group) => ({
    name: group.name,
    options: group.option_ids.map((id) => {
      const option = byId.get(id);
      byId.delete(id);
      return option;
    }).filter(Boolean)
  })).filter((group) => group.options.length);
  if (byId.size) groups.push({ options: [...byId.values()] });
  return groups;
}

export function createOptionControl(field, index) {
  const isStatus = field.type === "status";
  const multiple = field.type === "multi_select";
  const selectedIds = new Set(multiple ? field.value : [field.value]);
  let selected = field.options.filter((option) => selectedIds.has(option.id));
  let cleared = false;
  let rows = [];
  let active = -1;
  let typedChoice = null;

  const element = document.createElement("div");
  const changed = () => element.dispatchEvent(new Event("input", { bubbles: true }));
  element.className = "option-picker";
  if (isStatus) element.dataset.kind = "status";
  const label = textElement("label", "option-label", field.name);
  const trigger = document.createElement(isStatus ? "button" : "input");
  trigger.id = `record-option-trigger-${index}`;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-haspopup", "listbox");
  label.htmlFor = trigger.id;

  const menu = document.createElement("div");
  menu.className = "option-menu";
  menu.hidden = true;
  const list = document.createElement("div");
  list.id = `record-option-list-${index}`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", field.name);
  if (multiple) list.setAttribute("aria-multiselectable", "true");
  trigger.setAttribute("aria-controls", list.id);
  const message = textElement("p", "option-message", "");
  message.setAttribute("role", "status");
  message.hidden = true;
  menu.append(list, message);

  const tokens = document.createElement("div");
  tokens.className = "option-tokens";
  if (isStatus) {
    trigger.type = "button";
    trigger.className = "status-trigger";
    element.append(label, trigger, menu);
  } else {
    trigger.type = "text";
    trigger.className = "option-search";
    trigger.autocomplete = "off";
    trigger.spellcheck = false;
    trigger.setAttribute("aria-autocomplete", "list");
    const surface = document.createElement("div");
    surface.className = "option-surface";
    surface.append(tokens, trigger);
    element.append(label, surface, menu);
  }

  function renderSelected() {
    if (isStatus) {
      const option = selected[0] || (!cleared && field.options.find((item) => item.id === field.defaultOptionId));
      const placeholder = cleared ? "Выберите статус" : "По умолчанию";
      const value = option ? chip(option) : textElement("span", "option-placeholder", placeholder);
      const arrow = textElement("span", "option-arrow", "▾");
      arrow.setAttribute("aria-hidden", "true");
      trigger.replaceChildren(value, arrow);
      trigger.setAttribute("aria-label", `${field.name}: ${option?.name || placeholder}`);
      return;
    }

    trigger.placeholder = selected.length ? "Найти вариант" : "Выберите или введите тег";
    tokens.replaceChildren(...selected.map((option) => {
      const token = chip(option);
      if (!option.id) token.dataset.pending = "true";
      const remove = textElement("button", "option-remove", "×");
      remove.type = "button";
      remove.setAttribute("aria-label", `Убрать тег «${option.name}»`);
      remove.addEventListener("click", () => {
        selected = selected.filter((item) => item !== option);
        renderSelected();
        changed();
        trigger.focus();
        showMenu();
      });
      token.append(remove);
      return token;
    }));
  }

  function setActive(next, scroll = false) {
    if (rows[active]) delete rows[active].element.dataset.active;
    active = next;
    const row = rows[active]?.element;
    if (!row) {
      trigger.removeAttribute("aria-activedescendant");
      return;
    }
    row.dataset.active = "true";
    trigger.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }

  function hideMenu() {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (!isStatus) trigger.value = "";
    setActive(-1);
  }

  function choose(option) {
    cleared = false;
    if (!option) selected = [];
    else if (multiple && selected.includes(option)) selected = selected.filter((item) => item !== option);
    else selected = multiple ? [...selected, option] : [option];
    if (!isStatus) trigger.value = "";
    renderSelected();
    if (multiple) showMenu();
    else hideMenu();
    changed();
  }

  function addRow(container, option, actionLabel) {
    const row = document.createElement("div");
    row.id = `${list.id}-${rows.length}`;
    row.className = "option-row";
    row.setAttribute("role", "option");
    const current = selected.includes(option) || (isStatus && !cleared && !selected.length && option?.id === field.defaultOptionId);
    row.setAttribute("aria-selected", String(current));
    if (actionLabel) row.textContent = actionLabel;
    else row.append(chip(option));
    row.addEventListener("pointerdown", (event) => event.preventDefault());
    row.addEventListener("click", () => choose(option));
    container.append(row);
    rows.push({ element: row, option });
  }

  function showMenu() {
    setActive(-1);
    rows = [];
    typedChoice = null;
    message.hidden = true;
    list.replaceChildren();
    if (isStatus) {
      for (const group of statusGroups(field)) {
        const section = document.createElement("div");
        section.className = "option-group";
        if (group.name) {
          section.setAttribute("role", "group");
          section.setAttribute("aria-label", group.name);
          section.append(textElement("div", "option-group-label", group.name));
        }
        for (const option of group.options) addRow(section, option);
        list.append(section);
      }
      if (selected.length) addRow(list, null, "Вернуть статус по умолчанию");
    } else {
      const name = trigger.value.trim().normalize("NFC");
      const query = optionNameKey(name);
      const pending = selected.filter((option) => !option.id);
      const matching = [...field.options, ...pending].filter((option) => optionNameKey(option.name).includes(query));
      for (const option of matching) addRow(list, option);
      typedChoice = query ? matching.find((option) => optionNameKey(option.name) === query) : null;
      if (query && !typedChoice && !name.includes(",")) {
        typedChoice = { name };
        addRow(list, typedChoice, `+ Добавить «${name}»`);
      } else if (query && !typedChoice && name.includes(",")) {
        message.textContent = "Введите название без запятых.";
        message.hidden = false;
      }
    }
    if (!rows.length && message.hidden) {
      message.textContent = isStatus ? "Нет доступных статусов." : "Введите название нового тега.";
      message.hidden = false;
    }
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    if (isStatus) {
      const current = rows.findIndex(({ element }) => element.getAttribute("aria-selected") === "true");
      setActive(current);
    }
  }

  trigger.addEventListener("click", () => {
    if (isStatus && !menu.hidden) hideMenu();
    else showMenu();
  });
  if (!isStatus) trigger.addEventListener("input", showMenu);
  element.addEventListener("focusout", (event) => {
    if (!element.contains(event.relatedTarget)) hideMenu();
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        if (menu.hidden) showMenu();
        if (!rows.length) return;
        const next = event.key === "ArrowDown" ? active + 1 : active < 0 ? rows.length - 1 : active - 1;
        setActive((next + rows.length) % rows.length, true);
        break;
      }
      case "Enter":
      case " ":
        if (event.key === " " && !isStatus) return;
        event.preventDefault();
        if (menu.hidden) showMenu();
        else if (rows[active]) choose(rows[active].option);
        else if (typedChoice) choose(typedChoice);
        break;
      case "Escape":
        if (!menu.hidden) {
          event.preventDefault();
          event.stopPropagation();
          hideMenu();
        }
        break;
      case "Backspace":
        if (!isStatus && !trigger.value && selected.length) {
          event.preventDefault();
          selected.pop();
          renderSelected();
          changed();
          showMenu();
        }
        break;
    }
  });
  renderSelected();

  const valueFor = (option) => option.id || { name: option.name };
  return {
    element,
    query: () => isStatus ? "" : trigger.value,
    cleared: () => cleared,
    restore(value, query, empty = false) {
      cleared = isStatus && empty;
      const values = multiple ? value : [value];
      selected = values.filter(Boolean).map(item => typeof item === "string"
        ? field.options.find(option => option.id === item)
        : field.options.find(option => optionNameKey(option.name) === optionNameKey(item.name)) || item
      ).filter(Boolean);
      renderSelected();
      if (!isStatus) trigger.value = query || "";
    },
    read() {
      if (multiple) return selected.map(valueFor);
      return selected.length ? valueFor(selected[0]) : "";
    }
  };
}
