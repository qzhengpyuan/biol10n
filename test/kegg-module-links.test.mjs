// KEGG module 页头部链接与 Type 值：0.17.8 实机抽查发现 Module menu / Module entry /
// Pathway module 三处漏翻（div.list 之外的界面文字）。整节点 exact，不碰模块名与编号。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const srcEngine = fs.readFileSync(path.join(root, "../src/engine.js"), "utf8");
const createEngine = new Function(srcEngine + "; return createEngine;")();
const sites = JSON.parse(fs.readFileSync(path.join(root, "../config/sites.json"), "utf8")).sites;
const keggSite = sites.find((s) => s.id === "kegg");
assert.ok(keggSite, "config/sites.json 里应有 kegg 站点");

function stackData(site) {
  const data = { exact: {}, rules: [], templates: [] };
  for (const id of site.dicts) {
    let b;
    try {
      b = JSON.parse(fs.readFileSync(path.join(root, "../dict", id + ".json"), "utf8"));
    } catch (e) {
      continue;
    }
    Object.assign(data.exact, b.exact || {});
    data.rules = data.rules.concat(b.rules || []);
    data.templates = data.templates.concat(b.templates || []);
  }
  return data;
}

function mount(site, html, url) {
  const dom = new JSDOM(html, { url });
  const engine = createEngine({
    document: dom.window.document,
    window: dom.window,
    data: stackData(site),
    site
  });
  engine.start();
  return dom.window.document;
}

const zh = (s) => String(s).replace(/\s+/g, " ").trim();

test("kegg module 页：头部 Module menu / Module entry 与 Type=Pathway module 翻成中文，模块名保持英文", () => {
  const doc = mount(
    keggSite,
    "<div class=\"entry\" data-entry=\"M00010\">" +
      "<h1>Citrate cycle, first carbon oxidation, oxaloacetate =&gt; 2-oxoglutarate</h1>" +
      "[ <a href=\"/brite/htext=ko00002a.keg\">Module menu</a> | " +
      "<a href=\"/entry/M00010\">Module entry</a> | " +
      "<a href=\"javascript:void(0)\">Help</a> ]" +
      "<table><tr><td>Type</td><td>Pathway module</td></tr></table></div>",
    "https://www.kegg.jp/kegg-bin/show_module?M00010"
  );
  const links = [...doc.querySelectorAll("a")].map((a) => zh(a.textContent));
  assert.deepEqual(links, ["模块菜单", "模块条目", "帮助"]);
  const tds = [...doc.querySelectorAll("td")].map((td) => zh(td.textContent));
  assert.deepEqual(tds, ["类型", "通路模块"]);
  assert.equal(zh(doc.querySelector("h1").textContent),
    "Citrate cycle, first carbon oxidation, oxaloacetate => 2-oxoglutarate");
});
