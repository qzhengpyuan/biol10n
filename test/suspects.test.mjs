// 0.20.0：可疑译文扫描（只出候选）。判据要能解释，误报比漏报更伤。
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
    version: "0.20.0"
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
  const { dom, factory, doc } = boot('<p id="short">该疗法经证实有效。</p>');
  try {
    const ui = makeUI(factory, { short: EN20 });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].sel.includes("short"));
    assert.ok(list[0].reasons.some((r) => r.includes("漏译")));
    assert.ok(list[0].zh.length < 20);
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
  const { dom, factory } = boot('<p id="mix">本研究使用 Gateway 平台完成 sample preparation and quality assessment 三部分。</p>');
  try {
    const ui = makeUI(factory, { mix: "This study uses the Gateway platform for sample preparation and quality assessment." });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].reasons.some((r) => r.includes("英文")));
  } finally { dom.window.close(); }
});

test("首字母大写的物种名与 MeSH 词不算英文残留（PubMed 实测）", () => {
  const { dom, factory } = boot('<p id="mesh">Animals 操作 在 PubMed 中检索 在 MeSH 中检索 添加到检索</p>');
  try {
    const ui = makeUI(factory, { mesh: "Animals Actions Search in PubMed Search in MeSH Add to Search" });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("中文里混用半角逗号不再误报（真实页面高频，已去掉该信号）", () => {
  const { dom, factory } = boot('<p id="punct">第一组患者的疗效较好, 第二组较差; 其余仍在随访。</p>');
  try {
    const ui = makeUI(factory, { punct: "The first group responded better, the second worse; the rest remain in follow up." });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("三个英文词不算残留，四个以上才算（避免专名短语误报）", () => {
  const { dom, factory } = boot('<p id="three">显示选项 view complete list 全部条目</p>');
  try {
    const ui = makeUI(factory, { three: "Display options view complete list all entries here" });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("内联样式的文本不进候选", () => {
  const { dom, factory } = boot('<p id="css">联系 NLM .st10 { fill: #FFFFFF; } .st110 { fill: none; stroke: #FFFFFF; }</p>');
  try {
    const ui = makeUI(factory, { css: "Connect with NLM Lots of style text here in the page body" });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("多标签拼接块不按长度比判定（PubMed 表格实测）", () => {
  const { dom, factory } = boot('<p id="joined">显示选项 格式 摘要 PubMed PMID：</p>');
  try {
    const ui = makeUI(factory, { joined: "Display options Format AbstractPubMedPMID Display options" });
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});

test("整句英文残留即使只有一段也报", () => {
  const { dom, factory } = boot('<p id="sent">主成分分析图注 Results of principal component analysis of identified proteins</p>');
  try {
    const ui = makeUI(factory, { sent: "Display options Results of principal component analysis of identified proteins in the proteome" });
    const list = ui.scanSuspects(10);
    assert.equal(list.length, 1);
    assert.ok(list[0].reasons.some((r) => r.includes("英文")));
  } finally { dom.window.close(); }
});

test("没有英文原文的节点不参与扫描", () => {
  const { dom, factory } = boot('<p id="none">这是一段本来就用中文写的说明文字。</p>');
  try {
    const ui = makeUI(factory, {});
    assert.equal(ui.scanSuspects(10).length, 0);
  } finally { dom.window.close(); }
});
