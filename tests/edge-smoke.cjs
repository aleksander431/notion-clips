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
  } finally {
    await context.close();
  }
});
