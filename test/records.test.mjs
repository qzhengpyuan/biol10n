// 0.18.0：跨站记录库（漏翻/误翻）、标记模式与导出。
// 覆盖：GM 存储优先、跨站读取、localStorage 回退、去重/上限、字段、Markdown/TSV/JSON、点击拦截。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(root, "../src/ui.js"), "utf8");

// 返回 dom 由测试自己关：UI 会起 1s / 2.5s 两个 interval，只在窗口 close 时清掉。
function boot(html, url) {
  const dom = new JSDOM(html, { url: url || "https://pubmed.ncbi.nlm.nih.gov/12345/" });
  global.window = dom.window;
  global.document = dom.window.document;
  const factory = new Function(src + "; return { createBioL10nUI, bioL10nReadSettings };" )();
  return { dom, factory, doc: dom.window.document, win: dom.window };
}

function withGM() {
  const store = new Map();
  globalThis.GM_getValue = (k, d) => (store.has(k) ? store.get(k) : d);
  globalThis.GM_setValue = (k, v) => { store.set(k, v); };
  globalThis.GM_deleteValue = (k) => { store.delete(k); };
  return store;
}

function clearGM() {
  delete globalThis.GM_getValue;
  delete globalThis.GM_setValue;
  delete globalThis.GM_deleteValue;
}

function makeUI(factory, extra) {
  return factory.createBioL10nUI(Object.assign({
    site: { id: "pubmed", name: "PubMed" },
    dicts: [{ id: "ncbi", count: 12 }],
    version: "0.18.0"
  }, extra || {}));
}

function eng(originalText, originalAttrs) {
  return {
    stats: { enabled: true },
    originalText: originalText || function () { return null; },
    originalAttrs: originalAttrs || function () { return null; }
  };
}

test("记录英文段落：字段齐全，同一段重复点只累加次数", () => {
  const gm = withGM();
  const { dom, factory, doc, win } = boot("<main><h2>Search results</h2><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    const p = doc.querySelector("p");
    ui.recordElement(p);
    ui.recordElement(p);
    const list = ui.records();
    assert.equal(list.length, 1, "同页同段同文应去重");
    assert.equal(list[0].kind, "miss");
    assert.equal(list[0].en, "Hello world");
    assert.equal(list[0].zh, "");
    assert.equal(list[0].host, "pubmed.ncbi.nlm.nih.gov");
    assert.equal(list[0].path, "/12345/");
    assert.equal(list[0].site, "pubmed");
    assert.equal(list[0].ver, "0.18.0");
    assert.deepEqual(list[0].dicts, ["ncbi"]);
    assert.match(list[0].sel, /^main:nth-of-type\(1\) > p:nth-of-type\(1\)$/);
    assert.equal(list[0].head, "Search results");
    assert.equal(list[0].n, 2);
    assert.ok(gm.has("biol10n:records"), "应写入 GM 存储");
    assert.equal(win.localStorage.getItem("biol10n:records"), null, "有 GM 时不再写本站 localStorage");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("中文段落取回英文原文，标成误翻待改", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><p>显示第 1 条，共 20 条结果</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Showing 1 of 20 results"; }));
    const rec = ui.recordElement(doc.querySelector("p"));
    assert.equal(rec.kind, "bad");
    assert.equal(rec.en, "Showing 1 of 20 results");
    assert.equal(rec.zh, "显示第 1 条，共 20 条结果");
    assert.equal(ui.recordCount(), 1);
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("控件属性未翻记成 attr，并带属性名", () => {
  withGM();
  const { dom, factory, doc } = boot('<main><input placeholder="Search PubMed"></main>');
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return null; }));
    const rec = ui.recordElement(doc.querySelector("input"));
    assert.equal(rec.kind, "attr");
    assert.equal(rec.attr, "placeholder");
    assert.equal(rec.en, "Search PubMed");
    assert.match(rec.sel, /input:nth-of-type\(1\)$/);
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("标记模式：点击段落记录并拦截页面点击，Esc 退出", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    let pageClicked = false;
    doc.querySelector("p").addEventListener("click", function () { pageClicked = true; });
    ui.toggleMark(true);
    assert.equal(ui.markOn(), true);
    const ev = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    const dispatched = doc.querySelector("p").dispatchEvent(ev);
    assert.equal(dispatched, false, "preventDefault 后 dispatchEvent 应返回 false");
    assert.equal(pageClicked, false, "页面自己的 click 不应触发");
    assert.equal(ui.recordCount(), 1);
    assert.match(doc.querySelector(".bl-markhint").textContent, /已记 1 条/);
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(ui.markOn(), false);
    assert.equal(doc.querySelector(".bl-markhint").style.display, "none");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("记录上限 800，超出丢最旧", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><p>Sentence 0</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function (el) { return el.textContent; }));
    const p = doc.querySelector("p");
    for (let i = 0; i < 805; i++) {
      p.textContent = "Sentence " + i;
      ui.recordElement(p);
    }
    const list = ui.records();
    assert.equal(list.length, 800);
    assert.equal(list[list.length - 1].en, "Sentence 804");
    assert.ok(!list.some(function (r) { return r.en === "Sentence 0"; }), "最旧的应被丢弃");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("同一份 GM 存储在另一个网站也能读到记录（跨站）", () => {
  withGM();
  const a = boot("<main><p>Hello from A</p></main>", "https://pubmed.ncbi.nlm.nih.gov/");
  let b = null;
  try {
    const uiA = makeUI(a.factory);
    uiA.attach(eng(function () { return "Hello from A"; }));
    uiA.recordElement(a.doc.querySelector("p"));
    assert.equal(uiA.recordCount(), 1);

    // 第二个窗口要在第一条记录写完后再打开：记录里的 host/path 取的是当时的全局 location。
    b = boot("<main><p>Hello from B</p></main>", "https://www.ncbi.nlm.nih.gov/");
    const uiB = makeUI(b.factory);
    assert.equal(uiB.recordCount(), 1, "换一个站点也应读同一条记录");
    assert.equal(uiB.records()[0].host, "pubmed.ncbi.nlm.nih.gov");
    assert.equal(uiB.records()[0].en, "Hello from A");
  } finally {
    a.dom.window.close();
    if (b) b.dom.window.close();
    clearGM();
  }
});

test("没有 GM 接口时退回 localStorage，本站刷新后仍在", () => {
  clearGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello"; }));
    ui.recordElement(doc.querySelector("p"));
    assert.ok(win.localStorage.getItem("biol10n:records"), "应写本站 localStorage");
    const ui2 = makeUI(factory);
    assert.equal(ui2.recordCount(), 1);
    assert.equal(ui2.records()[0].en, "Hello");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("导出 Markdown / TSV / JSON 带上页面与位置", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><h2>Results</h2><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    ui.recordElement(doc.querySelector("p"));
    const md = ui.recordsMarkdown();
    assert.match(md, /### BioL10n 漏翻\/误翻记录/);
    assert.match(md, /漏翻/);
    assert.match(md, /Hello world/);
    assert.match(md, /pubmed\.ncbi\.nlm\.nih\.gov/);
    assert.match(md, /main:nth-of-type\(1\) > p:nth-of-type\(1\)/);
    const tsv = ui.recordsTSV();
    assert.match(tsv.split("\n")[0], /时间\t类型\t站点/);
    assert.match(tsv, /Hello world/);
    const json = JSON.parse(ui.recordsJSON());
    assert.equal(json.tool, "BioL10n");
    assert.equal(json.storage, "gm");
    assert.equal(json.count, 1);
    assert.equal(json.records[0].sel, "main:nth-of-type(1) > p:nth-of-type(1)");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("删除单条与清空会同步 GM 存储", () => {
  const gm = withGM();
  const { dom, factory, doc } = boot("<main><p>Hello</p><p>World</p></main>");
  try {
    const ui = makeUI(factory);
    let text = "Hello";
    ui.attach(eng(function () { return text; }));
    const ps = doc.querySelectorAll("p");
    ui.recordElement(ps[0]);
    text = "World";
    ui.recordElement(ps[1]);
    assert.equal(ui.recordCount(), 2);
    ui.removeRecord(ui.records()[0].id);
    assert.equal(ui.recordCount(), 1);
    ui.clearRecords();
    assert.equal(ui.recordCount(), 0);
    assert.equal(gm.has("biol10n:records"), false, "清空应删掉 GM 键");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("记录窗口能打开并列出记录", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><p>Hello</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello"; }));
    ui.recordElement(doc.querySelector("p"));
    ui.toggleRecords(true);
    assert.ok(ui.recordsUI());
    assert.equal(ui.recordsUI().style.display, "");
    assert.match(ui.recordsUI().textContent, /记录（1 本站）/);
    assert.match(ui.recordsUI().textContent, /复制 Markdown/);
    assert.equal(doc.querySelectorAll(".bl-rec-row").length, 1);
    ui.toggleRecords(false);
    assert.equal(ui.recordsUI().style.display, "none");
  } finally {
    dom.window.close();
    clearGM();
  }
});

// ---------- 0.19.0 P1：选区记录、原文卡片记录、备注、导入 ----------

test("选中中文即出记录按钮，记误翻写入 src=selection", async () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><h2>Results</h2><p>显示第 1 条，共 20 条结果</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Showing 1 of 20 results"; }));
    const p = doc.querySelector("p");
    const range = doc.createRange();
    range.selectNodeContents(p);
    const s = win.getSelection();
    s.removeAllRanges();
    s.addRange(range);
    p.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    await new Promise(function (r) { win.setTimeout(r, 80); });
    const pop = doc.querySelector(".bl-sel");
    assert.ok(pop, "没有词典命中时，选中一段话也应浮出卡片");
    const btn = Array.prototype.slice.call(pop.querySelectorAll(".bl-sel-act")).filter(function (b) { return b.textContent === "记误翻"; })[0];
    assert.ok(btn, "应提供记误翻按钮");
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    const list = ui.records();
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, "bad");
    assert.equal(list[0].src, "selection");
    assert.equal(list[0].zh, "显示第 1 条，共 20 条结果");
    assert.equal(list[0].en, "Showing 1 of 20 results");
    assert.equal(btn.disabled, true, "记完按钮应禁用，避免重复点");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("选中英文只给记漏翻，写入 kind=miss", async () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    const p = doc.querySelector("p");
    const range = doc.createRange();
    range.selectNodeContents(p);
    const s = win.getSelection();
    s.removeAllRanges();
    s.addRange(range);
    p.dispatchEvent(new win.MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }));
    await new Promise(function (r) { win.setTimeout(r, 80); });
    const pop = doc.querySelector(".bl-sel");
    assert.ok(pop);
    const acts = Array.prototype.slice.call(pop.querySelectorAll(".bl-sel-act")).map(function (b) { return b.textContent; });
    assert.deepEqual(acts, ["记漏翻"]);
    pop.querySelector(".bl-sel-act").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    const rec = ui.records()[0];
    assert.equal(rec.kind, "miss");
    assert.equal(rec.src, "selection");
    assert.equal(rec.en, "Hello world");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("Alt+点击的原文卡片能记误翻，src=card", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>显示第 1 条，共 20 条结果</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Showing 1 of 20 results"; }));
    const p = doc.querySelector("p");
    p.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true, clientX: 40, clientY: 50 }));
    const card = doc.querySelector(".bl-card");
    assert.ok(card, "Alt+点击应弹出原文卡片");
    const btn = Array.prototype.slice.call(card.querySelectorAll("button")).filter(function (b) { return b.textContent === "记误翻"; })[0];
    assert.ok(btn);
    btn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    const rec = ui.records()[0];
    assert.equal(rec.kind, "bad");
    assert.equal(rec.src, "card");
    assert.equal(rec.en, "Showing 1 of 20 results");
    assert.equal(rec.zh, "显示第 1 条，共 20 条结果");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("记录窗口能存备注，导出 Markdown/TSV/JSON 都带上", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    ui.recordElement(doc.querySelector("p"));
    ui.toggleRecords(true);
    const inp = doc.querySelector(".bl-rec-note-inp");
    assert.ok(inp, "记录行里应有备注输入框");
    inp.value = "建议译成：你好世界";
    inp.dispatchEvent(new win.Event("change", { bubbles: true }));
    assert.equal(ui.records()[0].note, "建议译成：你好世界");
    const md = ui.recordsMarkdown();
    assert.match(md, /备注：建议译成：你好世界/);
    const tsv = ui.recordsTSV();
    assert.match(tsv.split("\n")[0], /备注$/);
    assert.match(tsv, /建议译成：你好世界/);
    const json = JSON.parse(ui.recordsJSON());
    assert.equal(json.records[0].note, "建议译成：你好世界");
    assert.equal(json.records[0].src, "mark");
    assert.match(doc.querySelector(".bl-rec-row").textContent, /来源：标记/);
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("导入 JSON：合并同一条、新增别站、坏数据跳过", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello world"; }));
    ui.recordElement(doc.querySelector("p"));
    const data = JSON.parse(ui.recordsJSON());
    data.records[0].n = 5;
    data.records[0].note = "把 20 改成二十";
    data.records[0].ts = Date.now() + 1000;
    data.records.push({ host: "example.org", path: "/x", en: "New sentence", kind: "miss", sel: "div" });
    data.records.push({ host: "", en: "bad" });
    const res = ui.importRecordsJSON(JSON.stringify(data), true);
    assert.deepEqual(res, { added: 1, merged: 1, skipped: 1, total: 2 });
    const list = ui.records();
    const old = list.filter(function (r) { return r.host === "pubmed.ncbi.nlm.nih.gov"; })[0];
    assert.equal(old.n, 5);
    assert.equal(old.note, "把 20 改成二十");
    assert.equal(old.src, "mark", "合并时不该改已有记录的来源");
    const fresh = list.filter(function (r) { return r.host === "example.org"; })[0];
    assert.equal(fresh.src, "import");
    assert.equal(fresh.en, "New sentence");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("导入坏文件不写记录", () => {
  withGM();
  const { dom, factory, doc } = boot("<main><p>Hello</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng(function () { return "Hello"; }));
    assert.equal(ui.importRecordsJSON("not json", true), null);
    assert.equal(ui.importRecordsJSON("{\"a\":1}", true), null);
    assert.equal(ui.recordCount(), 0);
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("导入旧记录：自动日志与手动清单合并，旧键保留且幂等", () => {
  withGM();
  const { dom, factory, win } = boot("<main><p>Hello world</p></main>");
  try {
    win.localStorage.setItem("biol10n:log:pubmed.ncbi.nlm.nih.gov", JSON.stringify([
      { t: "Auto log text", p: "/12345/", g: "p", ts: 111 },
      { t: "Auto log text", p: "/12345/", g: "p", ts: 112 }
    ]));
    win.localStorage.setItem("biol10n:misses", JSON.stringify([
      { t: "Manual miss text", host: "pubmed.ncbi.nlm.nih.gov", p: "/12345/", tag: "p", at: "p.x", ts: 222 },
      { t: "Other host text", host: "example.org", p: "/x", tag: "p", ts: 1 }
    ]));
    const ui = makeUI(factory);
    ui.attach(eng());
    const a = ui.importLegacyMisses(true);
    assert.equal(a.added, 2);
    assert.equal(a.fromLog, 2);
    assert.equal(a.fromMiss, 1);
    const recs = ui.records();
    assert.equal(recs.length, 2);
    assert.ok(recs.every(function (r) { return r.src === "legacy" && r.kind === "miss"; }));
    assert.ok(recs.some(function (r) { return r.en === "Auto log text"; }));
    assert.ok(recs.some(function (r) { return r.en === "Manual miss text"; }));
    assert.equal(recs.some(function (r) { return r.en === "Other host text"; }), false);
    const b = ui.importLegacyMisses(true);
    assert.equal(b.added, 0);
    assert.equal(b.merged, 2);
    assert.equal(ui.records().length, 2);
    assert.ok(win.localStorage.getItem("biol10n:log:pubmed.ncbi.nlm.nih.gov"), "旧日志键应保留");
    assert.ok(win.localStorage.getItem("biol10n:misses"), "旧清单键应保留");
  } finally {
    dom.window.close();
    clearGM();
  }
});

test("没有旧记录时不写入，也不抛错", () => {
  withGM();
  const { dom, factory } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng());
    const res = ui.importLegacyMisses(true);
    assert.equal(res.added, 0);
    assert.equal(ui.recordCount(), 0);
    assert.equal(ui.importLegacyMisses(true).added, 0);
  } finally {
    dom.window.close();
    clearGM();
  }
});
