const editableTypes = new Set([
  "rich_text", "number", "checkbox", "select", "status", "multi_select", "date", "url", "email", "phone_number", "files"
]);
const otherEditableTypes = new Set(["people", "relation", "place", "verification"]);

export function richText(content, url) {
  const text = { content };
  if (url) text.link = { url };
  return { type: "text", text };
}

export function plainText(text) {
  return text?.map((part) => part.plain_text ?? part.text?.content ?? "").join("") || "";
}

export function optionNameKey(name) {
  return name.trim().normalize("NFC").toLowerCase();
}

export function recordFields(properties, defaults = {}) {
  const fields = [];
  const otherFields = [];
  const byId = new Map(Object.values(defaults).map((property) => [property.id, property]));
  for (const [name, property] of Object.entries(properties)) {
    const { type } = property;
    if (otherEditableTypes.has(type)) otherFields.push(name);
    if (!editableTypes.has(type)) continue;
    const match = (property.id && byId.get(property.id)) || defaults[name];
    const value = match?.type === type ? match[type] : null;
    const field = { name, id: property.id || name, type, value };

    switch (type) {
      case "files":
        field.value = (value || []).map(file => file.name);
        break;
      case "rich_text":
        field.value = plainText(value);
        break;
      case "select":
        field.options = property[type]?.options || [];
        field.value = value?.id || "";
        break;
      case "status":
        field.options = property.status?.options || [];
        field.groups = property.status?.groups || [];
        field.defaultOptionId = field.options.find((item) => item.name === property.status?.default_option)?.id;
        field.value = value?.id || "";
        break;
      case "multi_select":
        field.options = property[type]?.options || [];
        field.value = (value || []).map((option) => option.id);
        break;
      case "checkbox":
        field.value = value === true;
        break;
    }
    fields.push(field);
  }
  return { fields, otherFields };
}

function propertyValue(field, value) {
  const { name, type } = field;
  const invalid = () => { throw new Error(`Проверьте значение поля «${name}».`); };
  const option = (entry) => {
    if (typeof entry === "string" && field.options.some((item) => item.id === entry)) return { id: entry };
    if (type !== "status" && typeof entry?.name === "string") {
      const newName = entry.name.trim().normalize("NFC");
      if (!newName || newName.includes(",")) throw new Error(`Введите название варианта без запятых в поле «${name}».`);
      const key = optionNameKey(newName);
      const existing = field.options.find((item) => optionNameKey(item.name) === key);
      return existing ? { id: existing.id } : { name: newName };
    }
    return invalid();
  };

  switch (type) {
    case "rich_text": {
      if (typeof value !== "string") return invalid();
      const parts = value.match(/[\s\S]{1,1000}/gu) || [];
      if (parts.length > 100) return invalid();
      return parts.map((part) => richText(part));
    }
    case "select":
    case "status":
      return value ? option(value) : null;
    case "multi_select":
      if (!Array.isArray(value) || value.length > 100) return invalid();
      return [...new Map(value.map((entry) => {
        const encoded = option(entry);
        return [encoded.id ? `id:${encoded.id}` : `name:${optionNameKey(encoded.name)}`, encoded];
      })).values()];
    case "checkbox":
      if (typeof value !== "boolean") return invalid();
      return value;
    case "number":
      if (value !== null && !Number.isFinite(value)) return invalid();
      return value;
    case "date": {
      if (value === null) return null;
      if (!value || typeof value.start !== "string" || !Number.isFinite(Date.parse(value.start))) return invalid();
      if (value.end && (typeof value.end !== "string" || !(Date.parse(value.end) >= Date.parse(value.start)))) {
        return invalid();
      }
      return { start: value.start, end: value.end || null, time_zone: value.time_zone || null };
    }
    default:
      if (value !== null && (typeof value !== "string" || value.length > 2000)) return invalid();
      return value;
  }
}

export function recordPropertyOverrides(properties, changes = {}) {
  const { fields } = recordFields(properties);
  const byId = new Map(fields.map((field) => [field.id, field]));
  return Object.fromEntries(Object.entries(changes).map(([id, value]) => {
    const field = byId.get(id);
    if (!field) throw new Error("Поля базы изменились. Откройте форму заново.");
    return [id, { [field.type]: propertyValue(field, value) }];
  }));
}
