// 0.21.0：可疑译文扫描（只出候选）。判据要能解释，误报比漏报更伤。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(root, "../src/ui.js"), "utf8");

function boot(html) {
  const dom = new JSDOM(html, { url: "https://pubmed.ncbi.nlm.nih.gov/12345/" });
  global.window = dom.window;
  global.document = dom.window.document;
  const factory = new Function(src + "; return { createBioL10nUI };" )();
  return { dom, factory, doc: dom.window.document };
}

function makeUI(factory, enMap) {
  const ui = factory.createBioL10nUI({
    site: { id: "pubmed", name: "PubMed" },
    dicts: [{ id: "ncbi", count: 12 }],
    version: "0.21.0"
  });
  ui.attach({
    stats: { enabled: true },
    originalText: (el) => enMap[el.id] || null,
    originalAttrs: () => null
  });
  return ui;
}

const EN20 = "This study evaluates the safety and efficacy of the new treatment in patients with advanced disease.";

test("译文长度与原文明显不匹配时报漏译", () => {
  const { dom, factory, doc } = boot('<p id="short">该疗法对晚期患者有效。</p>');
  try {
    const ui = makeUI(factory, { short: EN20 });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].sel.includes("short"));
    assert.ok(list[0].reasons.some((r) => r.includes("漏译")));
  } finally { dom.window.close(); }
});

test("正常长度的译文不报", () => {
  const { dom, factory } = boot('<p id="good">本研究评估新疗法在晚期疾病患者中的安全性与有效性，覆盖多个中心。</p>');
  try {
    const ui = makeUI(factory, { good: EN20 });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("中文里混入成片英文词时报残留", () => {
  const { dom, factory } = boot('<p id="mix">本研究使用 Gateway 平台完成 sample preparation 与质量评估。</p>');
  try {
    const ui = makeUI(factory, { mix: "This study uses the Gateway platform for sample preparation and quality assessment." });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].reasons.some((r) => r.includes("英文") || r.includes("混入")));
  } finally { dom.window.close(); }
});

test("中文里出现英文标点时给提示", () => {
  const { dom, factory } = boot('<p id="punct">第一组患者的疗效较好, 第二组较差; 其余仍在随访。</p>');
  try {
    const ui = makeUI(factory, { punct: "The first group responded better, the second worse; the rest remain in follow up." });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].reasons.some((r) => r.includes("标点")));
  } finally { dom.window.close(); }
});

test("没有英文原文的节点不参与扫描", () => {
  const { dom, factory } = boot('<p id="none">这是一段本来就用中文写的说明文字。</p>');
  try {
    const ui = makeUI(factory, {});
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});
