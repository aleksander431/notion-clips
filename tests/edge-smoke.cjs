// Run with Node and Playwright on a machine with Edge. Uses a temporary profile only.
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("playwright");

test("Edge registers shortcuts and queues offline and uncertain writes",async () => {
  const root = path.resolve(__dirname, "..");
  const context = await chromium.launchPersistentContext("", {
    channel:"msedge", headless:true,
    args:["--disable-extensions-except=" + root,"--load-extension=" + root]
  });
  try {
    context.setDefaultTimeout(6000);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const commands = await worker.evaluate(() => chrome.commands.getAll());
    assert.deepEqual(commands.filter(c => c.description).map(c => c.name).sort(),["note","record","save","shot"]);
    await worker.evaluate(async () => {
      const page = {id:"11111111111111111111111111111111", name:"Test", icon:"🍎"};
      await chrome.storage.local.set({
        settings:{token:"test-only"},
        notionTree:{pages:[page],databases:[],loadedParents:[page.id],templatesFiltered:true},
        selectedPage:page
      });
      self.calls = 0;
      self.fetch = async () => {
        self.calls++;
        if (self.fail) throw Error("lost response");
        return new Response("{}");
      };
      Object.defineProperty(navigator,"onLine",{value:false, configurable:true});
    });
    const page = await context.newPage();
    page.on("dialog", d => d.accept());
    await page.goto(worker.url().replace("background.js","popup.html"));
    await page.waitForSelector(".notion-icon");
    async function submit(text) {
      await page.click("#new-note");
      await page.fill("#note-form textarea",text);
      await page.locator('#note-dialog input[type="file"]').dispatchEvent("cancel",{bubbles:true});
      assert.equal(await page.inputValue("#note-form textarea"),text);
      assert.equal(await page.isVisible("#note-dialog"),true);
      await page.press("#note-form textarea","Control+Enter");
      await page.waitForSelector("#note-dialog",{state:"hidden"});
    }
    const status = () => page.evaluate(async () => {
      const {items} = await chrome.runtime.sendMessage({type:"journal"});
      return items.map(item => item.status);
    });
    await submit("Offline");
    assert.deepEqual(await status(),["waiting"]);
    assert.equal(await worker.evaluate(() => self.calls),0);
    await worker.evaluate(async () => {
      delete navigator.onLine;
      await chrome.storage.local.set({autoSend:true});
      await chrome.alarms.create("outbox",{when:Date.now()+100});
    });
    for (let i=0; i<60 && (await status())[0] !== "done"; i++) await page.waitForTimeout(100);
    assert.deepEqual(await status(),["done"]);
    await worker.evaluate(() => { self.fail = true; });
    await submit("Uncertain");
    assert.deepEqual(await status(),["check","done"]);
    await worker.evaluate(async () => {
      self.fail = false;
      await chrome.alarms.create("outbox",{when:Date.now()+100});
    });
    for (let i=0; i<60 && await worker.evaluate(() => chrome.alarms.get("outbox")); i++) await page.waitForTimeout(100);
    assert.deepEqual(await status(),["check","done"]);
    await page.click("#journal");
    await page.locator("#jobs article button").first().click();
    await page.waitForFunction(() => document.querySelector("#jobs").innerText.includes("История · 2"));
    assert.equal(await worker.evaluate(() => self.calls),3);
    await worker.evaluate(async () => {
      const {notionTree} = await chrome.storage.local.get("notionTree");
      notionTree.databases.push({kind:"database",id:"db",databaseId:"db",name:"Travel",parentId:notionTree.pages[0].id});
      await chrome.storage.local.set({notionTree,"layout:db":{title:true,sources:{url:{source:"url"}}}});
      self.fetch = async () => Response.json({templates:[],properties:{
        URL:{id:"url",type:"url"},Notes:{id:"notes",type:"rich_text"},Files:{id:"files",type:"files"}
      }});
    });
    await page.addInitScript(() => {
      chrome.tabs.query = async () => [{id:1,title:location.hash.slice(1),url:"https://example.org/" + location.hash.slice(1)}];
    });
    async function openRecord(tab,expected) {
      await page.evaluate(tab => { location.hash = tab; },tab);
      await page.reload();
      await page.waitForSelector("#new-page:enabled");
      if (!await page.isVisible("#create-dialog")) await page.click("#new-page");
      await page.waitForSelector("#submit-create:enabled");
      assert.equal(await page.inputValue("#new-name"),expected);
      assert.equal(await page.inputValue("#record-fields input[type=url]"),"https://example.org/" + expected);
    }
    async function park() {
      await page.click("#cancel-create");
      await page.waitForSelector("#create-dialog",{state:"hidden"});
    }
    await openRecord("A","A");
    await park();
    await openRecord("B","B");
    await page.fill("#record-fields textarea","manual");
    await park();
    await openRecord("C","B");
    assert.equal(await page.inputValue("#record-fields textarea"),"manual");
    await page.click("#delete-create");
    await page.waitForSelector("#create-dialog",{state:"hidden"});
    await openRecord("D","D");
    await page.locator(".record-files input").setInputFiles({name:"doc.txt",mimeType:"text/plain",buffer:Buffer.from("test")});
    await park();
    await openRecord("E","D");
    await page.click("#fill-tab");
    assert.equal(await page.inputValue("#new-name"),"E");
    assert.equal(await page.inputValue("#record-fields input[type=url]"),"https://example.org/E");
    assert.equal(await page.locator(".file-tile").count(),1);
    await page.click("#clear-fields");
    assert.equal(await page.inputValue("#new-name"),"");
    assert.equal(await page.inputValue("#record-fields input[type=url]"),"");
    assert.equal(await page.locator(".file-tile").count(),0);
    await park();
    await page.reload();
    await page.click("#new-page");
    await page.waitForSelector("#submit-create:enabled");
    assert.equal(await page.inputValue("#new-name"),"");
    assert.equal(await page.inputValue("#record-fields input[type=url]"),"");
    assert.equal(await page.locator(".file-tile").count(),0);
  } finally {
    await context.close();
  }
});
