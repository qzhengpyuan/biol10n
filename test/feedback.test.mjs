// 记录窗口「一键反馈」：单批 POST、100 条分批、失败保留与缺 GM_xmlhttpRequest。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(root, "../src/ui.js"), "utf8");

function boot(html, url) {
  const dom = new JSDOM(html, { url: url || "https://pubmed.ncbi.nlm.nih.gov/12345/" });
  global.window = dom.window;
  global.document = dom.window.document;
  const factory = new Function(src + "; return { createBioL10nUI };" )();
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

function withRequest(mock) {
  const calls = [];
  globalThis.GM_xmlhttpRequest = function (opts) {
    calls.push(opts);
    mock(opts, calls.length - 1);
    return { abort: function () {} };
  };
  return calls;
}

function clearRequest() {
  delete globalThis.GM_xmlhttpRequest;
}

function eng() {
  return { stats: { enabled: true }, originalText: function () { return null; }, originalAttrs: function () { return null; } };
}

function makeUI(factory, extra) {
  return factory.createBioL10nUI(Object.assign({
    site: { id: "pubmed", name: "PubMed" },
    dicts: [{ id: "ncbi", count: 12 }],
    version: "0.21.0",
    feedbackUrl: "https://feedback.test/feedback"
  }, extra || {}));
}

function click(el, win) {
  el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function toasts(doc) {
  return Array.from(doc.querySelectorAll(".bl-toast")).map(function (t) { return t.textContent; });
}

test("一键反馈：点按钮把当前记录 POST 到反馈服务", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><h2>Results</h2><p>Hello world</p></main>");
  try {
    const calls = withRequest(function (opts) {
      const body = JSON.parse(opts.data);
      opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, id: "20261226-003512-abcdef01", count: body.records.length }) });
    });
    const ui = makeUI(factory);
    ui.attach(eng());
    ui.recordElement(doc.querySelector("p"));
    ui.toggleRecords(true);
    const btn = doc.querySelector(".bl-rec-ft .bl-btn.bl-primary");
    assert.ok(btn, "记录窗口应有主按钮");
    assert.equal(btn.textContent, "一键反馈");
    click(btn, win);
    assert.equal(calls.length, 1);
    const c = calls[0];
    assert.equal(c.method, "POST");
    assert.equal(c.url, "https://feedback.test/feedback");
    assert.equal(c.headers["Content-Type"], "application/json");
    assert.equal(c.timeout, 15000);
    const body = JSON.parse(c.data);
    assert.equal(body.tool, "BioL10n");
    assert.equal(body.version, "0.21.0");
    assert.equal(body.records.length, 1);
    const rec = body.records[0];
    assert.equal(rec.en, "Hello world");
    assert.equal(rec.host, "pubmed.ncbi.nlm.nih.gov");
    assert.equal(rec.kind, "miss");
    assert.equal(rec.sel, "main:nth-of-type(1) > p:nth-of-type(1)");
    assert.ok(!Object.prototype.hasOwnProperty.call(rec, "id"), "不应提交本地记录 id");
    assert.equal(btn.disabled, false);
    assert.equal(btn.textContent, "一键反馈");
    assert.ok(toasts(doc).some(function (t) { return t.indexOf("已提交 1 条反馈（编号 20261226-003512-abcdef01）") >= 0; }), toasts(doc).join(" | "));
  } finally {
    dom.window.close();
    clearGM();
    clearRequest();
  }
});

test("超过 100 条自动分批提交", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello</p></main>");
  try {
    const calls = withRequest(function (opts, idx) {
      const body = JSON.parse(opts.data);
      opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, id: "batch-" + (idx + 1), count: body.records.length }) });
    });
    const ui = makeUI(factory);
    const recs = [];
    for (let i = 0; i < 101; i++) {
      recs.push({ ts: Date.now() - i, kind: "miss", host: "pubmed.ncbi.nlm.nih.gov", path: "/p/" + i, url: "https://pubmed.ncbi.nlm.nih.gov/p/" + i, en: "Hello world " + i, zh: "", sel: "", attr: "", note: "", src: "mark" });
    }
    ui.importRecordsJSON({ records: recs }, true);
    assert.equal(ui.recordCount(), 101);
    ui.toggleRecords(true);
    const btn = doc.querySelector(".bl-rec-ft .bl-btn.bl-primary");
    click(btn, win);
    assert.equal(calls.length, 2);
    const sizes = calls.map(function (c) { return JSON.parse(c.data).records.length; });
    assert.deepEqual(sizes, [100, 1]);
    assert.equal(btn.disabled, false);
    assert.ok(toasts(doc).some(function (t) { return t.indexOf("已提交 101 条反馈（编号 batch-2）") >= 0; }), toasts(doc).join(" | "));
  } finally {
    dom.window.close();
    clearGM();
    clearRequest();
  }
});

test("提交失败保留记录并恢复按钮", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello world</p></main>");
  try {
    const calls = withRequest(function (opts) {
      opts.onload({ status: 429, responseText: JSON.stringify({ ok: false, error: "提交太频繁，请稍后再试" }) });
    });
    const ui = makeUI(factory);
    ui.attach(eng());
    ui.recordElement(doc.querySelector("p"));
    ui.toggleRecords(true);
    const btn = doc.querySelector(".bl-rec-ft .bl-btn.bl-primary");
    click(btn, win);
    assert.equal(calls.length, 1);
    assert.equal(ui.recordCount(), 1, "失败后记录仍在本地");
    assert.equal(btn.disabled, false);
    const texts = toasts(doc).join(" | ");
    assert.match(texts, /提交失败：提交太频繁，请稍后再试/);
    assert.match(texts, /已成功 0\/1 条/);
  } finally {
    dom.window.close();
    clearGM();
    clearRequest();
  }
});

test("没有 GM_xmlhttpRequest 时提示改用复制 Markdown", () => {
  withGM();
  const { dom, factory, doc, win } = boot("<main><p>Hello world</p></main>");
  try {
    const ui = makeUI(factory);
    ui.attach(eng());
    ui.recordElement(doc.querySelector("p"));
    ui.toggleRecords(true);
    const btn = doc.querySelector(".bl-rec-ft .bl-btn.bl-primary");
    click(btn, win);
    assert.match(toasts(doc).join(" | "), /不支持直接提交/);
    assert.equal(ui.recordCount(), 1);
    assert.equal(btn.disabled, false);
  } finally {
    dom.window.close();
    clearGM();
    clearRequest();
  }
});
