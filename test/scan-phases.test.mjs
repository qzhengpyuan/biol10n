// 非 walk 段（blocks/paras/templates/cleanup…）也按 scanBudgetMs 分片：
// 预算用完停在当前单元，空闲回调从断点继续；最终覆盖率必须与整页一次扫完一致。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const srcEngine = fs.readFileSync(path.join(root, "../src/engine.js"), "utf8");
const createEngine = new Function(srcEngine + "; return createEngine;")();
const read = (f) => JSON.parse(fs.readFileSync(path.join(root, "../dict", f + ".json"), "utf8"));

// 词库里现成的长句（≥100 字符，段落通道只收这种），保证测的是 paras 而不是逐节点 walk。
const LONG = "Best Match sort order uses a state-of-the-art machine learning algorithm to place the most relevant citations at the top of your results.";

function data() {
  const exact = {}, rules = [], templates = [];
  for (const f of ["common", "ncbi-help"]) {
    const d = read(f);
    Object.assign(exact, d.exact || {});
    rules.push(...(d.rules || []));
    templates.push(...(d.templates || []));
  }
  return { exact, rules, templates };
}

function makeEngine(html, scanBudgetMs) {
  const dom = new JSDOM(html, { url: "https://pubmed.ncbi.nlm.nih.gov/help/" });
  const engine = createEngine({
    document: dom.window.document,
    window: dom.window,
    data: data(),
    site: { scope: "body", rescan: false },
    scanBudgetMs
  });
  return { dom, engine };
}

const page = (n) => Array.from({ length: n }, () => "<p>" + LONG + "</p>").join("");

test("非 walk 段分片：最终段落命中与整页一次扫完一致", async () => {
  const html = page(4000);
  const plain = makeEngine(html, 0);
  plain.engine.start();
  const plainParas = plain.engine.stats.paras;
  const plainHits = plain.engine.stats.hitExact;
  assert.ok(plainParas >= 4000, "基线段落命中数异常：" + plainParas);
  plain.dom.window.close();

  const sliced = makeEngine(html, 40);
  const t0 = Date.now();
  sliced.engine.start();
  const first = Date.now() - t0;
  assert.ok(first < 500, "阶段分片后同步阻塞过长：" + first + "ms");
  assert.ok(sliced.engine.stats.backlog > 0, "应留下未完成的阶段/文本任务");

  const t1 = Date.now();
  while (sliced.engine.stats.backlog > 0 && Date.now() - t1 < 30000) await new Promise((r) => setTimeout(r, 50));
  assert.equal(sliced.engine.stats.backlog, 0, "阶段队列未在 30s 内跑完");
  assert.equal(sliced.engine.stats.paras, plainParas, "分片后的段落命中数应与整页扫描一致");
  assert.equal(sliced.engine.stats.hitExact, plainHits, "分片后的总命中数应与整页扫描一致");
  sliced.dom.window.close();
});

test("非 walk 段分片：关闭后不再继续翻译", async () => {
  const { dom, engine } = makeEngine(page(2000), 1);
  engine.start();
  engine.disable();
  const after = engine.stats.hitExact;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(engine.stats.hitExact, after, "关闭后不应再有命中");
  assert.equal(/中文/.test(dom.window.document.body.textContent), false);
  const leftover = Array.from(dom.window.document.querySelectorAll("p")).filter((p) => /[\u3400-\u9fff]/.test(p.textContent));
  assert.equal(leftover.length, 0, "关闭后不应留下中文段落");
  dom.window.close();
});