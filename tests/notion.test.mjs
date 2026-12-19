import assert from "node:assert/strict";
import test from "node:test";
import { appendClip, excludeTemplates } from "../notion.js";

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
