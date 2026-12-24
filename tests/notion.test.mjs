import assert from "node:assert/strict";
import test from "node:test";
import { appendClip, createPage, excludeTemplates, recordForm, noteBlocks } from "../notion.js";

test("Notes preserve plain lines and turn formatting into Notion blocks", () => {
  const blocks = noteBlocks("План\n**Киото** и *Нара*\n- Билеты\n- [ ] Отель\n- [x] Карта");
  assert.deepEqual(blocks.map(b => b.type), ["paragraph","bulleted_list_item","to_do","to_do"]);
  const text = blocks[0].paragraph.rich_text;
  assert.equal(text.map(run => run.text.content).join(""), "План\nКиото и Нара");
  assert.equal(text[1].annotations.bold, true);
  assert.equal(text[3].annotations.italic, true);
  assert.equal(blocks[2].to_do.checked, false);
  assert.equal(blocks[3].to_do.checked, true);
  assert.deepEqual(noteBlocks(""), []);
});

test("An oversized note is rejected before uploading its files", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  await assert.rejects(appendClip("mock", "page", {
    kind: "note", text: Array(100).fill("- item").join("\n"), files: [new File(["x"], "a.txt")]
  }), /100 блоков/);
  assert.equal(network.mock.callCount(), 0);
});

test("Database attachments go to the selected files properties, leaving empty fields alone", async t => {
  const properties = {
    Name: { id: "title", type: "title" },
    Screens: { id: "screens", type: "files" },
    Documents: { id: "docs", type: "files" },
    Other: { id: "other", type: "files" }
  };
  let page;
  const names = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url.includes("/templates?")) return Response.json({ templates: [] });
    if (url.endsWith("/data_sources/db")) return Response.json({ properties });
    if (url.endsWith("/file_uploads")) return Response.json({ id: "upload-" + names.length });
    if (url.endsWith("/send")) {
      names.push(body.get("file").name);
      return Response.json({ status: "uploaded" });
    }
    page = JSON.parse(body);
    return Response.json({ id: "created" });
  });
  const form = await recordForm("mock", "db");
  assert.deepEqual(form.fields.map(f => f.id), ["screens", "docs", "other"]);
  await createPage("mock", { id: "db", kind: "database" }, "Test", {
    templateId: form.templateId, changes: {},
    attachments: {
      screens: [new File(["a"], "a.png"), new File(["b"], "b.png")],
      docs: [new File(["pdf"], "test.pdf")]
    }
  });
  assert.deepEqual(names, ["a.png", "b.png", "test.pdf"]);
  assert.deepEqual(page.properties.screens.files.map(file => file.file_upload.id), ["upload-0", "upload-1"]);
  assert.deepEqual(page.properties.docs.files[0], {
    type: "file_upload", name: "test.pdf", file_upload: { id: "upload-2" }
  });
  assert.equal(page.properties.other, undefined);
});

test("Template cache is refreshed for new records and after expiry", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ templates: [{ id: "ab-cd" }] }));
  const entries = new Map();
  const load = async (cache, known) => {
    entries.set("abcd", { id: "abcd", parentId: "db" });
    const result = await excludeTemplates("mock", entries, ["db"], cache, known);
    assert.equal(entries.has("abcd"), false);
    return result;
  };
  let cache = await load();
  cache = await load(cache);
  assert.equal(fetch.mock.callCount(), 1);
  entries.set("new", { id: "new", parentId: "db" });
  cache = await load(cache);
  assert.equal(fetch.mock.callCount(), 2);
  cache.db.expires = 0;
  await load(cache, new Map(entries));
  assert.equal(fetch.mock.callCount(), 3);
});

test("Partial confirmation does not report a successful save or retry a write", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ additional_data: { committed_child_ids: ["one"] } }, { status: 500 }));
  await assert.rejects(appendClip("mock", "page", {
    kind: "text", value: "hello", source: "https://example.org"
  }), /1 из 2/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Uploaded file keeps its bytes and filename, errors identify the attachment", async t => {
  const file = new File(["sample"], "документ.pdf", { type: "application/pdf" });
  const note = { kind: "note", text: "test", files: [file] };
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url.endsWith("/file_uploads")) return Response.json({ id: "upload" });
    assert.ok(url.endsWith("/upload/send"));
    assert.equal(body.get("file").name, file.name);
    assert.equal(await body.get("file").text(), "sample");
    return new Response(null, { status: 413 });
  });
  await assert.rejects(appendClip("mock", "page", note), /документ.pdf.*слишком большой/);
});
