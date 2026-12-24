import { plainText, recordFields, recordPropertyOverrides, richText } from "./notion-properties.js";

const API_VERSION = "2026-12-01";

class NotionError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function webUrl(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
      return url;
    }
  } catch {
    // No web address was provided.
  }
  return null;
}

export function notionPageUrl(id) {
  return `https://app.notion.com/p/${id.replaceAll("-", "")}`;
}

function block(type, content) {
  return { object: "block", type, [type]: content };
}

function blockUrl(value) {
  const url = webUrl(value)?.href;
  return url && url.length <= 2000 ? url : null;
}

export function clipBlocks(clip) {
  const source = blockUrl(clip.source);
  const title = clip.title?.trim();
  const label = title ? `Источник: ${Array.from(title).slice(0, 180).join("")}` : "Источник";
  const children = [];

  if (clip.kind === "frame") {
    children.push(clip.frame);
  } else if (clip.kind === "text") {
    const chunks = clip.value?.trim().match(/[\s\S]{1,1000}/gu);
    if (!chunks) throw new Error("Выделите текст, который хотите сохранить.");
    for (let index = 0; index < chunks.length; index += 100) {
      const rich_text = chunks.slice(index, index + 100).map((chunk) => richText(chunk));
      children.push(block("quote", { rich_text }));
    }
  } else {
    const url = blockUrl(clip.value);
    if (!url) {
      const message = clip.kind === "image"
        ? "Для картинки нужен прямой веб-адрес до 2000 символов. Можно сохранить страницу с картинкой."
        : "Эту ссылку нельзя сохранить. Нужен веб-адрес до 2000 символов.";
      throw new Error(message);
    }

    if (clip.kind === "image") {
      children.push(block("image", { type: "external", external: { url } }));
    } else {
      const bookmark = { url };
      if (clip.kind === "page" && title) {
        bookmark.caption = [richText(Array.from(title).slice(0, 180).join(""))];
      }
      children.push(block("bookmark", bookmark));
    }
  }

  if (source && clip.kind !== "page" && (clip.kind === "text" || source !== blockUrl(clip.value))) {
    children.push(block("paragraph", { rich_text: [richText(label, source)] }));
  }
  return children;
}

async function request(token, path, options = {}, retryRead = true) {
  const { method = "GET", body, write = false } = options;
  const headers = { Authorization: `Bearer ${token}`, "Notion-Version": API_VERSION };
  if (typeof body === "string") headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetch(`https://api.notion.com/v1/${path}`, {
      method,
      body,
      headers,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    const message = write
      ? "Не удалось получить ответ от Notion. Проверьте страницу перед повторной попыткой."
      : "Не удалось связаться с Notion. Проверьте подключение к интернету.";
    throw new Error(message);
  }

  if (response.ok) return response;
  if (response.status === 429 && !write && retryRead) {
    const retryAfter = Number(response.headers.get("Retry-After") || 1);
    if (retryAfter >= 0 && retryAfter <= 5) {
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      return request(token, path, options, false);
    }
  }
  const errorMessages = {
    400: "Notion отклонил запрос. Проверьте содержимое или адрес ссылки.",
    401: "Notion не принял токен. Проверьте его в настройках расширения.",
    403: "Проверьте права Read content и Insert content у подключения в Notion.",
    404: "Страница недоступна. Проверьте адрес и предоставьте подключению доступ к странице.",
    413: "Файл или запрос слишком большой. Уменьшите размер вложения.",
    415: "Notion не поддерживает этот формат файла.",
    429: "Слишком много запросов к Notion. Повторите позже."
  };
  if (response.status === 400 && path.startsWith("file_uploads")) {
    const detail = await response.json().catch(() => null);
    errorMessages[400] = /size|bytes|too large/i.test(detail?.message || "")
      ? errorMessages[413] : "Notion отклонил файл. Проверьте формат, имя и ограничения тарифа.";
  }
  const delay = Number(response.headers.get("Retry-After"));
  if (response.status === 429 && delay > 0) errorMessages[429] = `Лимит запросов Notion. Повторите через ${Math.ceil(delay)} с.`;
  if (write && response.status >= 500) {
    const detail = await response.json().catch(() => null);
    const ids = detail?.additional_data?.committed_child_ids;
    if (method === "PATCH" && Array.isArray(ids) && ids.length) {
      const expected = JSON.parse(body).children.length;
      const count = new Set(ids).size;
      if (count === expected) return response;
      throw new Error(`Notion подтвердил блоков: ${count} из ${expected}. Проверьте страницу, чтобы не создать дубликаты.`);
    }
    if (method === "POST" && detail?.additional_data?.committed_resource_id) {
      return Response.json({ id: detail.additional_data.committed_resource_id });
    }
    throw new Error("Notion вернул ошибку. Проверьте страницу перед повторной попыткой.");
  }
  throw new NotionError(errorMessages[response.status] || `Ошибка Notion (${response.status}).`, response.status);
}

function notionIcon(icon) {
  if (icon?.type === "emoji") return icon.emoji;
  const url = icon?.custom_emoji?.url || icon?.file?.url || icon?.external?.url;
  return url?.startsWith("https://") ? url : undefined;
}

function pageEntry(page, parentId) {
  const title = Object.values(page.properties || {}).find((value) => value.type === "title")?.title;
  return { id: page.id, icon:notionIcon(page.icon), name: plainText(title).trim() || "Без названия", parentId };
}

function databaseEntry(id, name, parentId, databaseId = null, icon) {
  return { id, name: name || "База без названия", parentId, kind: "database", databaseId, icon:notionIcon(icon) };
}

function isActive(item) {
  return !item.in_trash && !item.is_archived && !item.archived;
}

async function listAll(getBatch) {
  const results = [];
  let cursor;
  do {
    const batch = await getBatch(cursor);
    results.push(...batch.results);
    cursor = batch.has_more ? batch.next_cursor : null;
  } while (cursor);
  return results;
}

function unavailable(error) {
  return error.status === 403 || error.status === 404;
}

export async function discoverEntries(token, confirmedEntries = []) {
  const results = await listAll(async (cursor) => {
    const body = JSON.stringify({ page_size: 100, start_cursor: cursor });
    const response = await request(token, "search", { method: "POST", body });
    return response.json();
  });
  const indexed = new Map(results.map((entry) => [entry.id, entry]));

  // Search indexing can lag behind sharing or creating a page. Verify known destinations by ID.
  for (const entry of confirmedEntries) {
    if (indexed.has(entry.id)) continue;
    try {
      const path = entry.kind === "database" ? "data_sources" : "pages";
      const response = await request(token, `${path}/${entry.id}`);
      indexed.set(entry.id, await response.json());
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }

  const blockParents = new Map();
  async function enclosingEntry(parent) {
    const path = [];
    const visited = new Set();
    while (parent?.type === "block_id") {
      const id = parent.block_id;
      if (blockParents.has(id)) {
        parent = blockParents.get(id);
        break;
      }
      if (visited.has(id)) return null;
      visited.add(id);
      path.push(id);
      try {
        const response = await request(token, `blocks/${id}`);
        const block = await response.json();
        parent = block.type === "child_page" ? { type: "page_id", page_id: id } : block.parent;
      } catch (error) {
        if (!unavailable(error)) throw error;
        parent = null;
      }
    }
    for (const id of path) blockParents.set(id, parent);
    if (parent?.type === "page_id") return parent.page_id;
    if (parent?.type === "data_source_id") return parent.data_source_id;
    return null;
  }

  const tree = [];
  for (const entry of indexed.values()) {
    if (!isActive(entry)) continue;
    if (entry.object === "page") {
      tree.push(pageEntry(entry, await enclosingEntry(entry.parent)));
    } else if (entry.object === "data_source") {
      tree.push(databaseEntry(entry.id, plainText(entry.title).trim(), await enclosingEntry(entry.database_parent), entry.parent?.database_id, entry.icon));
    }
  }
  return tree;
}

async function listDatabaseSources(token, block, parentId) {
  try {
    const response = await request(token, `databases/${block.id}`);
    const database = await response.json();
    if (!isActive(database)) return [];
    return (database.data_sources || []).map((source) => databaseEntry(
      source.id, source.name?.trim() || block.child_database?.title?.trim(), parentId, database.id || block.id, database.icon
    ));
  } catch (error) {
    if (!unavailable(error)) throw error;
    return [];
  }
}

export async function listTreeChildren(token, parent) {
  if (parent.kind === "database") {
    const entries = await listAll(async (cursor) => {
      const body = JSON.stringify({ page_size: 100, start_cursor: cursor });
      const response = await request(token, `data_sources/${parent.id}/query`, { method: "POST", body });
      return response.json();
    });
    return entries.filter(isActive).map((entry) => entry.object === "data_source"
      ? databaseEntry(entry.id, plainText(entry.title).trim(), parent.id, entry.parent?.database_id, entry.icon)
      : pageEntry(entry, parent.id));
  }

  const containers = [parent.id];
  const visited = new Set();
  const children = new Map();
  for (const id of containers) {
    if (visited.has(id)) continue;
    visited.add(id);
    let blocks;
    try {
      blocks = await listAll(async (cursor) => {
        const query = new URLSearchParams({ page_size: "100" });
        if (cursor) query.set("start_cursor", cursor);
        const response = await request(token, `blocks/${id}/children?${query}`);
        return response.json();
      });
    } catch (error) {
      if (id === parent.id || !unavailable(error)) throw error;
      continue;
    }

    for (const item of blocks) {
      if (!isActive(item)) continue;
      if (item.type === "child_page") {
        const name = item.child_page?.title?.trim() || "Без названия";
        children.set(item.id, { id: item.id, name, parentId: parent.id });
      } else if (item.type === "child_database") {
        for (const source of await listDatabaseSources(token, item, parent.id)) children.set(source.id, source);
      } else if (item.has_children && item.type !== "table" && !item.synced_block?.synced_from) {
        containers.push(item.id);
      }
    }
  }
  return [...children.values()];
}

async function* templates(token, sourceId) {
  let cursor;
  do {
    const query = new URLSearchParams({ page_size: "100" });
    if (cursor) query.set("start_cursor", cursor);
    const response = await request(token, `data_sources/${sourceId}/templates?${query}`);
    const batch = await response.json();
    yield* batch.templates;
    cursor = batch.has_more ? batch.next_cursor : null;
  } while (cursor);
}

async function defaultTemplate(token, sourceId) {
  for await (const template of templates(token, sourceId)) {
    if (template.is_default) return template;
  }
}

export async function excludeTemplates(token, entries, sources, previous = {}, known = new Map()) {
  const key = id => id.replaceAll("-", "").toLowerCase();
  const hidden = new Set();
  const cache = {};
  const changed = new Set();
  for (const entry of entries.values()) {
    if (entry.kind === "database" || (known.has(entry.id) && known.get(entry.id).parentId === entry.parentId)) continue;
    if (!previous[entry.parentId]?.ids.includes(key(entry.id))) changed.add(entry.parentId);
  }
  const queue = [...sources].values();
  let nextStart = 0;
  let failed = false;
  async function load(source) {
    const saved = previous[source];
    if (saved && !changed.has(source) && Date.now() < saved.expires) {
      cache[source] = saved;
      return;
    }
    const ids = [];
    try {
      const now = Date.now();
      const start = Math.max(now, nextStart);
      nextStart = start + 350;
      if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
      if (failed) return;
      for await (const template of templates(token, source)) ids.push(key(template.id));
      cache[source] = { ids, expires: Date.now() + 300_000 };
    } catch (error) {
      if (!unavailable(error)) {
        failed = true;
        throw error;
      }
      if (saved) cache[source] = saved;
      // A shared page may be readable even when its database is inaccessible.
    }
  }
  async function worker() {
    for (const source of queue) {
      if (failed) return;
      await load(source);
    }
  }
  await Promise.all([worker(), worker()]);
  for (const item of Object.values(cache)) for (const id of item.ids) hidden.add(id);
  for (const id of entries.keys()) {
    if (hidden.has(key(id))) entries.delete(id);
  }
  return cache;
}

async function recordDefinition(token, id) {
  const [response, template] = await Promise.all([
    request(token, `data_sources/${id}`),
    defaultTemplate(token, id)
  ]);
  const schema = await response.json();
  return { properties: schema.properties || {}, template };
}

export async function recordForm(token, id) {
  const { properties, template } = await recordDefinition(token, id);
  const form = recordFields(properties);
  if (!template) return { ...form, templateId: null };

  // Request these properties explicitly so the API also returns non-title values.
  const defaults = Object.create(null);
  try {
    for (let start = 0; start < form.fields.length; start += 100) {
      const names = form.fields.slice(start, start + 100).map(({ name }) => ["filter_properties", name]);
      const query = new URLSearchParams(names);
      const response = await request(token, `pages/${template.id}?${query}`);
      const page = await response.json();
      Object.assign(defaults, page.properties);
    }
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
  const receivedIds = new Set(Object.values(defaults).map((property) => property.id));
  const missingDefaults = form.fields.some((field) => !Object.hasOwn(defaults, field.name) && !receivedIds.has(field.id));
  return {
    ...recordFields(properties, defaults),
    templateId: template.id,
    templateName: template.name,
    missingDefaults
  };
}

export async function createPage(token, parent, name, record) {
  const parentType = parent.kind === "database" ? "data_source_id" : "page_id";
  let titleKey = "title";
  let overrides;
  let template;
  if (parent.kind === "database") {
    const definition = await recordDefinition(token, parent.id);
    const title = Object.entries(definition.properties).find(([, property]) => property.type === "title");
    if (!title) throw new Error("Не удалось найти поле названия в базе Notion.");
    titleKey = title[1].id || title[0];
    if (record && record.templateId !== (definition.template?.id || null)) {
      throw new Error("Шаблон по умолчанию изменился. Откройте форму заново.");
    }
    overrides = recordPropertyOverrides(definition.properties, record?.changes);
    for (const [id, files] of Object.entries(record?.attachments || {})) {
      const property = Object.entries(definition.properties).find(([key, p]) => (p.id || key) === id);
      if (property?.[1].type !== "files") throw new Error("Поле вложений изменилось. Проверьте настройки базы.");
      const uploaded = [];
      for (const file of files) {
        try {
          uploaded.push(await uploadFile(token, file.name, file));
          await record.progress?.(file);
        } catch (error) {
          throw new NotionError(`«${property[0]}» — ${file.name}. ${error.message}`, error.status);
        }
      }
      if (uploaded.length) overrides[id] = { type: "files", files: uploaded };
    }
    if (definition.template) template = { type: "template_id", template_id: definition.template.id };
  }
  const body = JSON.stringify({
    parent: { type: parentType, [parentType]: parent.id },
    properties: { ...overrides, [titleKey]: { type: "title", title: [richText(name)] } },
    template
  });
  if (new TextEncoder().encode(body).length > 490_000) throw new Error("Значения полей слишком большие для Notion.");
  const addsTag = Object.values(overrides || {}).some(({ select, multi_select }) => select?.name || multi_select?.some((option) => option.name));
  let response;
  try {
    response = await request(token, "pages", { method: "POST", body, write: true });
  } catch (error) {
    if (addsTag && !Object.keys(record?.attachments || {}).length && [400, 403].includes(error.status)) {
      throw new Error("Notion отклонил новый тег. Проверьте название тега и право Update content у подключения к исходной базе.");
    }
    throw error;
  }
  const page = await response.json();
  return { page: { id: page.id, icon:notionIcon(page.icon), name, parentId: parent.id }, defaultTemplate: Boolean(template) };
}

async function uploadFile(token, filename, blob) {
  const content_type = blob.type || "application/octet-stream";
  const upload = await request(token, "file_uploads", {
    method: "POST", write: true,
    body: JSON.stringify({ mode: "single_part", filename, content_type })
  });
  const { id: uploadId } = await upload.json();
  const form = new FormData();
  form.append("file", blob, filename);
  const sent = await request(token, `file_uploads/${uploadId}/send`, { method: "POST", write: true, body: form });
  if ((await sent.json()).status !== "uploaded") throw new Error("Notion не принял файл " + filename);
  return { type: "file_upload", file_upload: { id: uploadId }, name: filename };
}

async function uploadBlock(token, filename, blob) {
  const file = await uploadFile(token, filename, blob);
  const image = /^image\/(jpeg|png|gif|webp|bmp|svg\+xml)$/.test(blob.type);
  return image ? block("image", { type: file.type, file_upload: file.file_upload }) : block("file", file);
}

export function noteBlocks(text) {
  if (!text) return [];
  const blocks = [];
  let lines = [];
  function emit(type, content, extra = {}) {
    const rich_text = [];
    for (const part of content.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/gu)) {
      if (!part) continue;
      const bold = /^\*\*[^*]+\*\*$/.test(part);
      const italic = /^\*[^*]+\*$/.test(part);
      const value = bold ? part.slice(2,-2) : italic ? part.slice(1,-1) : part;
      for (const chunk of value.match(/[\s\S]{1,1000}/gu) || []) {
        const run = richText(chunk);
        if (bold || italic) run.annotations = {bold, italic};
        rich_text.push(run);
      }
    }
    if (rich_text.length > 100) throw new Error("Слишком много форматирования в абзаце.");
    blocks.push(block(type, {rich_text, ...extra}));
  }
  function flush() {
    if (lines.length) emit("paragraph", lines.join("\n"));
    lines = [];
  }
  for (const line of text.split("\n")) {
    const match = /^- (?:\[([ xX])\] )?(.*)$/.exec(line);
    if (!match) { lines.push(line); continue; }
    flush();
    if (match[1]) emit("to_do", match[2], {checked: match[1] !== " "});
    else emit("bulleted_list_item", match[2]);
  }
  flush();
  return blocks;
}

export async function appendClip(token, id, clip) {
  const children = [];
  if (clip.kind === "note") {
    children.push(...noteBlocks(clip.text));
    if (children.length + clip.files.length > 100) throw new Error("В заметке больше 100 блоков. Разделите её на части.");
    for (const file of clip.files) {
      try {
        children.push(await uploadBlock(token, file.name, file));
        await clip.progress?.(file);
      } catch (error) {
        throw new NotionError(`«${file.name}» — ${error.message}`, error.status);
      }
    }
  } else {
    if (clip.kind === "frame") {
      const frame = await uploadBlock(token, "frame.jpg", clip.blob);
      clip = { ...clip, frame };
    }
    children.push(...clipBlocks(clip));
  }
  const body = JSON.stringify({ children });
  if (children.length > 100 || new TextEncoder().encode(body).length > 490_000) {
    throw new Error("Выделение слишком большое. Сохраните его по частям.");
  }
  await request(token, `blocks/${id}/children`, { method: "PATCH", body, write: true });
}

export async function workspaceName(token) {
  const user = await (await request(token, "users/me")).json();
  return user.bot?.workspace_name || "";
}
