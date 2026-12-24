// Files stay in IndexedDB. Only lightweight summaries cross the runtime message boundary.
let connection;
function store(mode, operation) {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("clips-journal", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("jobs", {keyPath:"key"});
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return connection.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction("jobs", mode);
    const request = operation(tx.objectStore("jobs"));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(request.result);
  }));
}

const write = job => store("readwrite", s => s.put(job));
export const getJob = key => store("readonly", s => s.get(key));
export const removeJob = key => store("readwrite", s => s.delete(key));
export const resetJournal = () => store("readwrite", s => s.clear());
export async function summaries() {
  const rows = await store("readonly", s => s.getAll());
  return rows.map(({payload, ...meta}) => meta).sort((a,b) => b.time - a.time);
}

export async function deliver(job, send) {
  const retry = !!job.status;
  const offline = navigator.onLine === false && job.status !== "check";
  if (navigator.onLine === false && job.status === "check") {
    return {queued:true, message:"Нет сети. Повторите вручную после подключения."};
  }
  const waiting = "Нет сети. Материал в очереди.";
  const uncertain = "Отправка прервалась. Проверьте Notion перед повтором.";
  // Persist the uncertain state BEFORE starting a write, even on automatic retry.
  Object.assign(job, {status:offline ? "waiting" : "check", error:offline ? waiting : uncertain});
  await write(job);
  if (offline) return {queued:true, message:waiting};
  let result;
  try {
    result = await send(job);
  } catch (error) {
    // Let users fix rejected form data without losing their editable draft.
    if (!retry && [400,413,415].includes(error.status) && (job.kind === "record" || job.kind === "note")) {
      await removeJob(job.key);
      throw error;
    }
    job.error = error.message;
    await write(job);
    return {queued:true, message:error.message + " Сохранено в очереди."};
  }
  const {payload, error, ...meta} = job;
  await write({...meta, id:result.createdPage?.id || job.id, status:"done", time:Date.now()});
  try {
    const completed = (await summaries()).filter(item => item.status === "done");
    await Promise.all(completed.slice(50).map(item => removeJob(item.key)));
  } catch (error) { console.error(error); }
  return result;
}
