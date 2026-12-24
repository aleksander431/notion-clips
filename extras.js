import { notionPageUrl, webUrl } from "./notion.js";

const $ = selector => document.querySelector(selector);
function element(tag,text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function activity(command,refresh) {
  const dialog = $("#activity");
  const jobs = $("#jobs");
  const types = {note:"Заметка", record:"Запись", subpage:"Подстраница", page:"Страница", text:"Текст", image:"Изображение", link:"Ссылка", frame:"Кадр"};
  async function load() {
    const {items} = await command("journal");
    jobs.replaceChildren();
    for (const done of [false,true]) {
      const rows = items.filter(item => (item.status === "done") === done);
      jobs.append(element("h3",(done ? "История" : "Очередь") + " · " + rows.length));
      for (const item of rows) {
        const row = element("article","");
        const link = element("a",item.title);
        link.href = notionPageUrl(item.id);
        link.target = "_blank";
        link.rel = "noreferrer";
        const meta = element("p",[types[item.kind],item.destination,new Date(item.time).toLocaleString("ru")].join(" · "));
        meta.className = "hint";
        row.append(link,meta);
        const remove = element("button","Удалить");
        remove.className = "secondary";
        async function run(type) {
          try {
            row.inert = true;
            const result = await command(type,{key:item.key});
            if (result.createdPage) refresh(result);
            await load();
          } catch (error) {
            row.inert = false;
            row.append(element("p",error.message));
          }
        }
        remove.onclick = () => {
          if (done || confirm("Удалить задание вместе с вложениями?")) run("delete-job");
        };
        if (!done) {
          row.append(element("p",item.error));
          const retry = element("button","Отправить");
          retry.className = "primary";
          retry.onclick = () => {
            if (item.status === "waiting" || confirm("Проверьте Notion, чтобы избежать дубля. Повторить отправку?")) run("retry-job");
          };
          row.append(retry);
        }
        row.append(remove);
        jobs.append(row);
      }
    }
  }
  $("#journal").onclick = async () => {
    dialog.showModal();
    $("#auto-send").checked = !!(await chrome.storage.local.get("autoSend")).autoSend;
    $("#auto-send").onchange = event => chrome.storage.local.set({autoSend:event.target.checked});
    $("#keys").replaceChildren();
    for (const key of await chrome.commands.getAll()) {
      if (key.description) $("#keys").append(element("p",key.description + " · " + (key.shortcut || "Не задано")));
    }
    $("#key-settings").onclick = () => chrome.tabs.create({url:"chrome://extensions/shortcuts"});
    try { await load(); } catch(error) { jobs.textContent = error.message; }
  };
  for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => button.closest("dialog").close();
}

export function previewFiles(images, index, remove) {
  const dialog = $("#file-preview");
  const image = dialog.querySelector("img");
  const [close,prev,minus,plus,next,trash] = dialog.querySelectorAll("button");
  const viewer = image.parentElement;
  let source, zoom;
  function scale(value) {
    const centerX = (viewer.scrollLeft + viewer.clientWidth / 2) / viewer.scrollWidth;
    const centerY = (viewer.scrollTop + viewer.clientHeight / 2) / viewer.scrollHeight;
    zoom = Math.min(5,Math.max(1,value));
    viewer.classList.remove("zoomed");
    image.style.width = "";
    if (zoom > 1) {
      const base = image.getBoundingClientRect().width;
      viewer.classList.add("zoomed");
      image.style.width = base * zoom + "px";
      viewer.scrollLeft = centerX * viewer.scrollWidth - viewer.clientWidth / 2;
      viewer.scrollTop = centerY * viewer.scrollHeight - viewer.clientHeight / 2;
    } else viewer.scrollTo(0,0);
    minus.disabled = zoom === 1;
    plus.disabled = zoom === 5;
  }
  function show(n) {
    if (source) URL.revokeObjectURL(source);
    index = (n + images.length) % images.length;
    const file = images[index];
    source = URL.createObjectURL(file);
    image.onload = () => { plus.disabled = false; };
    image.src = source;
    image.alt = file.name;
    dialog.querySelector("p").textContent = (index+1) + " / " + images.length + " · " + file.name;
    prev.disabled = next.disabled = images.length < 2;
    scale(1);
    plus.disabled = true;
  }
  close.onclick = () => dialog.close();
  prev.onclick = () => show(index-1);
  next.onclick = () => show(index+1);
  plus.onclick = () => scale(zoom+1);
  minus.onclick = () => scale(zoom-1);
  trash.onclick = () => {
    remove(images[index]);
    images.splice(index,1);
    if (images.length) show(Math.min(index,images.length-1));
    else dialog.close();
  };
  dialog.onkeydown = event => {
    if (event.key === "ArrowLeft") prev.click();
    if (event.key === "ArrowRight") next.click();
  };
  dialog.onclose = () => {
    image.removeAttribute("src");
    URL.revokeObjectURL(source);
  };
  show(index);
  dialog.showModal();
}

export async function fieldLayout(database,fields,container,name,tab,isNew,controls,edited,valid) {
  const key = "layout:" + database;
  const config = (await chrome.storage.local.get(key))[key] || {};
  if (!valid()) return;
  const nodes = new Map(fields.map((f,i) => [f.id,container.children[i]]));
  const dialog = $("#layout");
  const list = $("#layout-list");
  const all = $("#show-all");
  let expanded = false;
  function ordered(order = []) {
    return [...new Set([...order,...nodes.keys()])].filter(id => nodes.has(id));
  }
  function apply() {
    const edited = controls.draftFields();
    const files = controls.attachments();
    let count = 0;
    for (const id of ordered(config.order)) {
      const node = nodes.get(id);
      node.hidden = !expanded && !!config.hidden?.includes(id) && !edited[id] && !files[id];
      if (!node.hidden) count++;
      container.append(node);
    }
    all.hidden = !expanded && count === fields.length;
    all.textContent = expanded ? "Свернуть" : "Все поля";
    $("#properties").hidden = !count;
  }
  all.onclick = () => { expanded = !expanded; apply(); };
  function populate(settings) {
    list.replaceChildren();
    $("#auto-title").checked = !!settings.title;
    let dragged;
    for (const id of ordered(settings.order)) {
      const field = fields.find(f => f.id === id);
      const row = element("section","");
      row.dataset.id = id;
      row.draggable = true;
      row.ondragstart = event => { dragged = row; event.dataTransfer.setData("text/plain",id); };
      row.ondragend = () => dragged = null;
      row.ondragover = event => event.preventDefault();
      row.ondrop = event => {
        event.preventDefault();
        if (dragged && dragged !== row) list.insertBefore(dragged,row.compareDocumentPosition(dragged) & Node.DOCUMENT_POSITION_PRECEDING ? row.nextSibling : row);
      };
      const check = element("input","");
      check.type = "checkbox";
      check.checked = !settings.hidden?.includes(id);
      const label = element("label",field.name);
      label.className = "record-checkbox";
      label.prepend(check);
      const up = element("button","↑");
      const down = element("button","↓");
      up.className = down.className = "secondary";
      up.title = "Поднять";
      down.title = "Опустить";
      up.onclick = () => { if (row.previousElementSibling) row.previousElementSibling.before(row); };
      down.onclick = () => { if (row.nextElementSibling) row.nextElementSibling.after(row); };
      row.append(label,up,down);
      const sources = {url:["url"],rich_text:["title","url","selected","fixed"],date:["today"],number:["fixed"],email:["fixed"],phone_number:["fixed"],select:["option"],status:["option"]}[field.type];
      if (sources) {
        const select = element("select","");
        select.setAttribute("aria-label","Значение для " + field.name);
        select.add(new Option("Без автозаполнения",""));
        for (const source of sources) {
          if (source === "option") {
            for (const option of field.options) select.add(new Option(option.name,"option:"+option.id));
          } else select.add(new Option(({url:"Адрес вкладки",title:"Заголовок вкладки",selected:"Выделенный текст",today:"Сегодня",fixed:"Постоянное значение"})[source],source));
        }
        const fixed = element("input","");
        fixed.placeholder = "Значение";
        fixed.maxLength = 2000;
        fixed.type = field.type === "number" ? "number" : "text";
        fixed.value = settings.sources?.[id]?.fixed || "";
        select.value = settings.sources?.[id]?.source || "";
        select.onchange = () => fixed.hidden = select.value !== "fixed";
        select.onchange();
        row.append(select,fixed);
      }
      list.append(row);
    }
  }
  $("#edit-layout").onclick = () => { populate(config); dialog.showModal(); };
  $("#reset-layout").onclick = () => populate({});
  $("#save-layout").onclick = async () => {
    const rows = [...list.children];
    config.order = rows.map(row => row.dataset.id);
    config.title = $("#auto-title").checked;
    config.hidden = rows.filter(row => !row.querySelector("input").checked).map(row => row.dataset.id);
    config.sources = Object.fromEntries(rows.map(row => [row.dataset.id,{
      source:row.querySelector("select")?.value || "",fixed:row.querySelector("input[placeholder]")?.value || ""
    }]));
    await chrome.storage.local.set({[key]:config});
    expanded = false;
    apply();
    dialog.close();
  };
  async function fill(manual) {
    const current = tab();
    const url = webUrl(current?.url) ? current.url : "";
    const title = current?.title?.slice(0,2000) || "";
    if (title && (manual || (config.title && !name.value))) name.value = title;
    const today = new Date();
    const date = new Date(today - today.getTimezoneOffset()*60000).toISOString().slice(0,10);
    let selected = "";
    if (fields.some(f => config.sources?.[f.id]?.source === "selected")) {
      try {
        const [result] = await chrome.scripting.executeScript({target:{tabId:current.id},func:() => window.getSelection().toString().slice(0,2000)});
        selected = result.result;
      } catch { /* Restricted tabs cannot expose selected text. */ }
    }
    if (!valid()) return;
    const urls = fields.filter(f => f.type === "url" && !nodes.get(f.id).hidden);
    const mapped = urls.some(f => config.sources?.[f.id]?.source === "url");
    for (const field of fields) {
      const node = nodes.get(field.id);
      if (node.hidden) continue;
      const {source,fixed} = config.sources?.[field.id] || {};
      if (source?.startsWith("option:") && ["select","status"].includes(field.type)) {
        controls.setDefault(field.id,source.slice(7),manual);
        continue;
      }
      const input = node.querySelector("textarea,input");
      if (!input || (!manual && input.value) || ["files","status","select","multi_select","checkbox"].includes(field.type)) continue;
      const value = manual && !mapped && field === urls[0] ? url : ({today:date,title,url,selected,fixed})[source];
      if (value && (field.type !== "url" || value.length <= 2000)) input.value = value.slice(0,2000);
    }
    container.dispatchEvent(new CustomEvent("input",{bubbles:true,detail:{manual}}));
  }
  apply();
  $("#create-fields").classList.add("layout-ready");
  $("#fill-tab").onclick = () => {
    if (!edited() || confirm("Заменить название и автозаполняемые поля данными текущей вкладки? Остальные поля и вложения сохранятся.")) return fill(true);
  };
  $("#clear-fields").onclick = () => {
    if ((edited() || Object.keys(controls.attachments()).length) && !confirm("Очистить все поля записи и удалить все вложения из черновика?")) return;
    name.value = "";
    controls.clearValues();
    container.dispatchEvent(new CustomEvent("input",{bubbles:true,detail:{manual:true}}));
    name.focus();
  };
  if (isNew) await fill(false);
}
