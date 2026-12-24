let db;

export function openDrafts() {
  if (db) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("notion-clips-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("draft");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      db = request.result;
      db.onclose = () => { db = undefined; };
      resolve();
    };
  });
}

function transact(mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("draft", mode);
    tx.onabort = () => reject(tx.error);
    const result = action(tx.objectStore("draft"));
    tx.oncomplete = () => resolve(result?.());
  });
}

export function readDraft() {
  return transact("readonly", store => {
    const meta = store.get("meta");
    const files = store.get("files");
    return () => meta.result && { ...meta.result, files: files.result || [] };
  });
}

export function saveDraft(meta, files) {
  return transact("readwrite", store => {
    if (files) store.put(files, "files");
    store.put(meta, "meta");
    // A popup may be destroyed before IndexedDB's automatic commit.
    store.transaction.commit();
  });
}

export async function clearDraft(revision) {
  if (!db) await openDrafts();
  return transact("readwrite", store => {
    const current = store.get("meta");
    current.onsuccess = () => {
      if (!revision) store.clear();
      else if (current.result?.revision === revision) {
        store.delete("meta");
        store.delete("files");
      }
    };
  });
}

export function readRecordDraft() {
  return transact("readonly", store => {
    const record = store.get("record");
    const files = store.get("recordFiles");
    return () => record.result && { ...record.result, attachments: files.result || {} };
  });
}

export function readAutofillRevision() {
  return transact("readonly", store => {
    const request = store.get("autofillRevision");
    return () => request.result;
  });
}

export function saveRecordDraft({ attachments, ...record }, filesChanged, automatic = false) {
  return transact("readwrite", store => {
    store.put(record, "record");
    if (automatic) store.put(record.revision, "autofillRevision");
    else store.delete("autofillRevision");
    if (filesChanged) store.put(attachments, "recordFiles");
    store.transaction.commit();
  });
}

export async function clearRecordDraft(revision) {
  await openDrafts();
  return transact("readwrite", store => {
    const record = store.get("record");
    record.onsuccess = () => {
      if (record.result?.revision === revision) {
        store.delete("record");
        store.delete("recordFiles");
        store.delete("autofillRevision");
      }
    };
  });
}

export async function attachScreenshots({ draftId, field, note }, incoming) {
  await openDrafts();
  let error;
  await transact("readwrite", store => {
    const meta = store.get(note ? "meta" : "record");
    const files = store.get(note ? "files" : "recordFiles");
    files.onsuccess = () => {
      const record = meta.result;
      if (!record || record.draftId !== draftId) {
        error = "Черновик записи изменился.";
        return;
      }
      const attachments = note ? { [field]: files.result || [] } : files.result || {};
      const all = [...Object.values(attachments).flat(), ...incoming];
      if (all.length > 20 || all.reduce((n, f) => n + f.size, 0) > 20 * 1024 ** 2) {
        error = "Лимит на запись — 20 файлов и 20 МиБ.";
        return;
      }
      attachments[field] = [...(attachments[field] || []), ...incoming];
      if (note) store.put(attachments[field], "files");
      else store.put(attachments, "recordFiles");
      store.put({ ...record, revision: crypto.randomUUID() }, note ? "meta" : "record");
    };
  });
  if (error) throw new Error(error);
}
