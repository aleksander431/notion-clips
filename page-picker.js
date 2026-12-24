// Runs in the isolated world of the active tab. All page UI belongs to one shadow root.
export function pagePicker(action, params) {
  const current = globalThis.notionClipsPicker;
  if (action === "status") return current?.status() || null;
  if (action === "collect") return current?.collect();
  current?.close();
  if (action === "close") return;
  const { mode, field, draftId } = params;
  const crop = mode === "crop";
  const selected = new Map();
  const screenshots = new Set();
  const host = document.createElement("div");
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
  const root = host.attachShadow({mode:"closed"});
  const style = document.createElement("style");
  style.textContent = `
    div {position:fixed;box-sizing:border-box}
    .box {pointer-events:auto;cursor:pointer;box-shadow:inset 0 0 0 1px #ffffff50,inset 0 0 0 2px #13261f26;container-type:size}
    .box::before {content:"";position:absolute;top:8px;right:8px;width:18px;height:18px;box-sizing:border-box;border-radius:50%;border:1.5px solid #ffffffe0;background:#10251d75;box-shadow:0 1px 4px #0005}
    .box:hover {box-shadow:inset 0 0 0 2px #ffffffde,inset 0 0 0 3px #0a342b66}
    .box:hover::before {transform:scale(1.12);background:#112a23aa}
    .box.picked::before {background:#a5f3cf;border-color:#143a2e;transform:scale(1.16)}
    .box.picked {box-shadow:inset 0 0 0 2px #80ecc1,inset 0 0 0 3px #1038299c;background:#2b966d18}
    .box.picked::after {content:"";position:absolute;top:12px;right:14px;width:5px;height:9px;border:solid #12372b;border-width:0 2px 2px 0;transform:rotate(45deg)}
    @container (width < 68px) or (height < 52px) {
      .box:not(.picked)::before {display:none}
      .box.picked::before {top:1px;right:1px;transform:scale(.85)}
      .box.picked::after {top:4px;right:7px;transform:rotate(45deg) scale(.8)}
    }
    @media (prefers-reduced-motion:no-preference) {
      .box,.box::before {transition:box-shadow .14s,background-color .14s,transform .14s}
    }
    .cover {inset:0;cursor:crosshair;pointer-events:auto;touch-action:none;background:#0002}
    .rect {border:2px solid white;outline:1px solid #24664f;box-shadow:0 0 0 100vmax #0006}
    .help {top:12px;left:50%;transform:translateX(-50%);font:14px/1.5 system-ui;padding:9px 16px;border-radius:10px;color:white;background:#143a2e;z-index:1;max-width:90vw;width:max-content}
    .help:not([hidden]) {display:flex;align-items:center;gap:12px;box-shadow:0 4px 18px #0003,0 1px 3px #0004;border:1px solid #ffffff30;border-radius:14px;background:#112a23f5;font:500 14px/1.4 system-ui}
    .help:has(button) {padding:6px 7px 6px 15px}
    .help button {display:grid;place-items:center}
    .help button {pointer-events:auto;cursor:pointer;border:0;border-radius:9px;background:#a5f3cf;color:#143a2e;width:36px;height:32px;font:bold 19px system-ui}
    .help button:hover {background:#dcf7e7}
    .help button:disabled {opacity:.55;cursor:default}
  `;
  style.textContent += `
    .box.picked::after {content:attr(data-order);transform:none;top:8px;right:8px;border:0;width:18px;height:18px;text-align:center;font:700 12px/18px system-ui;color:#12372b}
    .box:focus-visible {outline:3px solid white;outline-offset:-4px}
    .help:not([hidden]) {pointer-events:auto;gap:7px;flex-wrap:wrap}
    .help span {cursor:move;user-select:none;touch-action:none}
    .help .tool {color:white;background:#ffffff18;font:500 13px system-ui;width:auto;padding:0 9px}
    .help .tool:hover {background:#ffffff35}
    .help .preview {position:absolute;top:100%;left:0;max-width:100%;display:flex;gap:6px;padding:7px;background:#112a23;border-radius:10px;overflow:auto}
    .help .preview[hidden] {display:none}
    .preview img {height:62px;width:72px;object-fit:contain;flex:none}
  `;
  root.append(style);
  const make = cls => {
    const div = document.createElement("div");
    div.className = cls;
    root.append(div);
    return div;
  };
  const help = make("help");
  const label = document.createElement("span");
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.textContent = "✓";
  confirm.title = "Прикрепить картинки и вернуться к записи";
  confirm.setAttribute("aria-label", confirm.title);
  confirm.onclick = event => {
    event.stopPropagation();
    if (event.isTrusted) finish(true);
  };
  help.append(label);
  const preview = make("preview");
  preview.hidden = true;
  const clear = document.createElement("button");
  const show = document.createElement("button");
  show.className = clear.className = "tool";
  show.textContent = "Просмотр";
  clear.textContent = "Сбросить";
  show.onclick = () => {
    preview.hidden = !preview.hidden;
    info();
  };
  clear.onclick = () => {
    selected.clear();
    screenshots.clear();
    for (const box of boxes.values()) box.classList.remove("picked");
    info();
  };
  if (!crop) {
    help.append(show,clear,confirm,preview);
    label.title = "Перетащите панель";
    label.onpointerdown = event => {
      label.setPointerCapture(event.pointerId);
      const rect = help.getBoundingClientRect();
      label.onpointermove = e => {
        const left = Math.max(0,Math.min(innerWidth-rect.width,rect.left+e.clientX-event.clientX));
        const top = Math.max(0,Math.min(innerHeight-rect.height,rect.top+e.clientY-event.clientY));
        Object.assign(help.style,{left:left+"px",top:top+"px",transform:"none"});
        preview.style.top = top > innerHeight-140 ? "-84px" : "100%";
      };
      label.onlostpointercapture = () => label.onpointermove = null;
    };
  } else preview.remove();
  let finishing = false;
  async function finish(accept) {
    if (finishing) return;
    const images = accept ? [...selected.values()] : [];
    if (images.some(data => !data)) {
      label.textContent = "Картинки загружаются…";
      return;
    }
    finishing = true;
    confirm.disabled = true;
    label.textContent = accept ? "Прикрепляем…" : "Возвращаемся к записи…";
    try {
      const result = await chrome.runtime.sendMessage({ type:"picker-finish", key:params.key, images });
      if (result.error) throw new Error(result.error);
      close();
      if (result.opened === false) {
        root.replaceChildren(style,help);
        help.textContent = "Откройте расширение, чтобы продолжить редактирование.";
        document.documentElement.append(host);
        setTimeout(()=>host.remove(),4000);
      }
    } catch (error) {
      if (!accept) return close();
      finishing = false;
      confirm.disabled = false;
      label.textContent = error.message;
    }
  }
  const events = new AbortController();
  const opts = {capture:true, signal:events.signal};
  let timer, frame, start;
  let observer, mutations;
  const candidates = new Set();
  function close() {
    observer?.disconnect();
    mutations?.disconnect();
    events.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    host.remove();
    delete globalThis.notionClipsPicker;
  }
  function info() {
    label.textContent = crop ? "Выделите область мышью · Esc — отмена" :
      "Выбрано: " + selected.size + " · Esc — отмена";
    if (crop) return;
    const order = [...selected.keys()];
    for (const [img,box] of boxes) {
      box.dataset.order = order.indexOf(img)+1;
      box.setAttribute("aria-pressed",String(selected.has(img)));
    }
    const size = [...selected.values()].reduce((n,data)=>n+(data?.length || 0)*.75,0);
    if (size) label.textContent += " · " + (size < 104858 ? Math.ceil(size/1024) + " КиБ" : (size/1048576).toLocaleString("ru",{maximumFractionDigits:1}) + " МиБ");
    if (screenshots.size) label.textContent += " · Снимки вместо оригинала: " + screenshots.size;
    if (!selected.size) preview.hidden = true;
    show.disabled = clear.disabled = !selected.size;
    show.textContent = preview.hidden ? "Просмотр" : "Скрыть";
    preview.replaceChildren();
    if (!preview.hidden) for (const data of selected.values()) {
      if (!data) continue;
      const image = document.createElement("img");
      image.src = data;
      image.alt = "Выбор " + (preview.childElementCount + 1);
      preview.append(image);
    }
    confirm.disabled = !selected.size || [...selected.values()].includes(null);
  }
  function place(box, r) {
    Object.assign(box.style, {left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"});
  }
  function capture(r) {
    return chrome.runtime.sendMessage({type:"picker-crop", key:params.key, rect:{
      x:r.left, y:r.top, width:r.width, height:r.height, vw:innerWidth, vh:innerHeight
    }});
  }
  const repaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  async function original(img) {
    const current = img.currentSrc || img.src;
    // Use only the responsive source active for this picture, not alternate crops.
    const sets = [...(img.closest("picture")?.querySelectorAll("source") || []), img];
    const urls = [];
    for (const source of sets) {
      const variants = [];
      for (const match of source.srcset.matchAll(/(?:^|,)\s*([^,\s]+)\s+([\d.]+)[wx](?=\s*(?:,|$))/g)) {
        try { variants.push({url:new URL(match[1],img.baseURI).href, size:Number(match[2])}); } catch {}
      }
      if (variants.some(v => v.url === current) || (source === img && current === img.src)) {
        variants.sort((a,b) => b.size-a.size);
        if (variants.length) urls.push(variants[0].url);
        break;
      }
    }
    for (const url of new Set([...urls,current])) {
      if (!/^https?:/.test(url)) continue;
      try {
        const result = await chrome.runtime.sendMessage({type:"picker-original",key:params.key,url});
        if (result?.data) return result.data;
      } catch { /* The browser may deny access to a different host. */ }
    }
    // naturalWidth may be density-corrected for a 2x srcset. Use decoded pixels.
    const bitmap = await createImageBitmap(img);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap,0,0);
      const data = canvas.toDataURL("image/png");
      if (data === "data:,") throw new Error("Слишком большое изображение.");
      return data;
    } finally { bitmap.close(); }
  }
  async function toggle(img, box) {
    if (finishing) return;
    if (selected.delete(img)) {
      screenshots.delete(img);
      box.classList.remove("picked");
      info();
      return;
    }
    if (selected.size >= 20) {label.textContent = "Можно выбрать до 20 файлов";return;}
    selected.set(img, null);
    box.classList.add("picked");
    info();
    try {
      let data;
      try {
        data = await original(img);
      } catch (error) {
        if (error.name !== "SecurityError") throw error;
        if (!selected.has(img)) return;
        const r = img.getBoundingClientRect();
        if (r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight) throw new Error("Покажите картинку целиком или используйте снимок области.");
        host.style.setProperty("visibility","hidden","important");
        try {
          await repaint();
          const result = await capture(r);
          if (result.error) throw new Error(result.error);
          data = result.data;
          if (selected.has(img)) screenshots.add(img);
        } finally {host.style.removeProperty("visibility");}
      }
      if (!selected.has(img)) return;
      const bytes = [...selected.values()].reduce((n,v)=>n+(v?.length || 0),data.length);
      if (bytes > 20*1024*1024*4/3) throw new Error("Размер выбранных картинок превышает 20 МиБ.");
      selected.set(img,data);
      info();
    } catch (error) {
      selected.delete(img);
      screenshots.delete(img);
      box.classList.remove("picked");
      info();
      label.textContent = error.message;
    }
  }
  const boxes = new Map();
  function refresh() {
    const visible = new Set();
    for (const img of candidates) {
      const r = img.getBoundingClientRect();
      if (!img.isConnected || !img.naturalWidth || r.width<32 || r.height<32 || r.bottom<=0 || r.top>=innerHeight || r.right<=0 || r.left>=innerWidth ||
          !img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      // Match the visible part of a slide, including clipping by nested carousels.
      let {left,top,right,bottom} = r;
      let radius = getComputedStyle(img).borderRadius;
      for (let parent = img.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const css = getComputedStyle(parent);
        if (css.overflowX === "visible" && css.overflowY === "visible") continue;
        const bounds = parent.getBoundingClientRect();
        if (css.overflowX !== "visible") {
          left = Math.max(left,bounds.left);
          right = Math.min(right,bounds.right);
        }
        if (css.overflowY !== "visible") {
          top = Math.max(top,bounds.top);
          bottom = Math.min(bottom,bounds.bottom);
        }
        if (radius === "0px" && css.borderRadius !== "0px") radius = css.borderRadius;
      }
      const width = right-left, height = bottom-top;
      if (width < 16 || height < 16) continue;
      visible.add(img);
      let box = boxes.get(img);
      if (!box) {
        box = make("box");
        box.classList.toggle("picked",selected.has(img));
        box.tabIndex = 0;
        box.setAttribute("role","button");
        box.setAttribute("aria-label",img.alt || "Изображение");
        box.setAttribute("aria-pressed",String(selected.has(img)));
        box.dataset.order = [...selected.keys()].indexOf(img)+1;
        box.onkeydown = e => {
          if (e.isTrusted && ["Enter"," "].includes(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            toggle(img,box);
          }
        };
        box.onclick = e => {if(e.isTrusted) toggle(img,box);};
        boxes.set(img,box);
      }
      box.style.borderRadius = radius === "0px" ? "6px" : radius;
      place(box,{left,top,width,height});
    }
    for (const [img,box] of boxes) if (!visible.has(img)) {box.remove();boxes.delete(img);}
  }
  function schedule() {cancelAnimationFrame(frame);frame=requestAnimationFrame(refresh);}
  if (crop) {
    const cover = make("cover");
    const rect = make("rect");
    rect.hidden = true;
    const bounds = e => {
      const x = Math.min(innerWidth,Math.max(0,e.clientX)), y = Math.min(innerHeight,Math.max(0,e.clientY));
      return {left:Math.min(x,start.x),top:Math.min(y,start.y),width:Math.abs(x-start.x),height:Math.abs(y-start.y)};
    };
    cover.onpointerdown = e => {
      if (!e.isTrusted || e.button!==0) return;
      start={x:e.clientX,y:e.clientY};
      cover.setPointerCapture(e.pointerId);
      help.hidden=true;
    };
    cover.onpointermove = e => {if(start){rect.hidden=false;place(rect,bounds(e));}};
    cover.onpointerup = async e => {
      if (!start || !e.isTrusted) return;
      const r=bounds(e);
      start=null;
      rect.hidden=true;
      if(r.width<3 || r.height<3){help.hidden=false;return;}
      host.remove();
      await repaint();
      try {
        const result=await capture(r);
        if(result.error) throw new Error(result.error);
        close();
      } catch(error) {
        close();
        root.replaceChildren(style,help);
        help.hidden=false;
        help.textContent=error.message;
        document.documentElement.append(host);
        setTimeout(()=>host.remove(),4500);
      }
    };
    cover.onwheel=e=>e.preventDefault();
  } else {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) candidates.add(entry.target);
        else candidates.delete(entry.target);
      }
      schedule();
    });
    for (const img of document.images) observer.observe(img);
    mutations = new MutationObserver(records => {
      for (const record of records) for (const node of [...record.removedNodes,...record.addedNodes]) {
        if (node.nodeType !== 1) continue;
        for (const img of node.matches("img") ? [node] : node.querySelectorAll("img")) {
          if (img.isConnected) observer.observe(img);
          else { observer.unobserve(img); candidates.delete(img); }
        }
      }
      schedule();
    });
    mutations.observe(document.body || document.documentElement,{childList:true,subtree:true});
    addEventListener("transitionend",schedule,opts);
    addEventListener("scroll",schedule,opts);
    addEventListener("resize",schedule,opts);
    addEventListener("load",schedule,opts);
  }
  info();
  document.documentElement.append(host);
  addEventListener("keydown",e=>{
    if(e.key==="Escape" && e.isTrusted){
      e.preventDefault();
      e.stopImmediatePropagation();
      if (crop) close();
      else finish(false);
    }
  },opts);
  addEventListener("pagehide",close,opts);
  timer=setTimeout(close,600000);
  globalThis.notionClipsPicker = {
    close, status:()=>finishing ? null : ({field,draftId,mode,count:selected.size}),
    collect:()=>({field,draftId,images:[...selected.values()]})
  };
}

export async function pickedFile(data,index) {
  const match = /^data:image\/(png|jpeg|webp|gif|avif);base64,/.exec(data);
  if (!match) throw new Error("Не удалось прочитать картинку.");
  const blob = await (await fetch(data)).blob();
  const extension = match[1] === "jpeg" ? "jpg" : match[1];
  return new File([blob], "image-" + Date.now() + "-" + (index+1) + "." + extension, {type:blob.type});
}
