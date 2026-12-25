/**
 * BioL10n boot：由构建脚本注入 DICT 与 SITES，除用户点击「一键反馈」外运行时不发起网络请求。
 * 词库在构建时 gzip + base85 打包，运行时只解压本站用到的那几本。
 */
(function () {
  "use strict";

  var DICT_SRC = __BIOL10N_DICT__;
  var SITES = __BIOL10N_SITES__;
  var VERSION = "__BIOL10N_VERSION__";
  var parsedDicts = {};
  var dictPromises = {};
  var t0 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
  // ready = 从脚本注入到 body 可翻（whenBodyReady 放行）的耗时；dict = ready + 解压解析本站词库，
  // load = 纯词库解压解析耗时。冷启动慢在等 DOM 还是解压在词库，靠这三个数分开看。
  var timing = { ready: 0, load: 0, dict: 0, start: 0 };

  // 构建期 base85 打包（比 base64 省约 25% 字符，GreasyFork 2,097,152 字符上限）。
  // 字母表与 build.mjs 的 B85 必须逐字一致；不含双引号与反斜杠，避免 JSON 转义吃掉收益。
  var B85 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]_";
  var B85_REV = null;
  function decodeB85(s) {
    if (!B85_REV) {
      B85_REV = {};
      for (var r = 0; r < 85; r++) B85_REV[B85.charAt(r)] = r;
    }
    var n = s.length;
    var out = new Uint8Array(Math.ceil(n * 4 / 5));
    var o = 0;
    var i = 0;
    while (i + 5 <= n) {
      var v = 0;
      for (var k = 0; k < 5; k++) v = v * 85 + B85_REV[s.charAt(i + k)];
      out[o++] = (v >>> 24) & 255;
      out[o++] = (v >>> 16) & 255;
      out[o++] = (v >>> 8) & 255;
      out[o++] = v & 255;
      i += 5;
    }
    var rem = n - i;
    if (rem > 1) {
      var v2 = 0;
      for (var k2 = 0; k2 < rem; k2++) v2 = v2 * 85 + B85_REV[s.charAt(i + k2)];
      // 末组只带前 rem 个 85 进制位，缺的位按最大值 84 补（ascii85 规约），
      // 这样重建值与原值只差在低位，前 rem-1 个字节仍然相同。
      for (var k3 = rem; k3 < 5; k3++) v2 = v2 * 85 + 84;
      for (var b = 0; b < rem - 1; b++) out[o++] = (v2 >>> (24 - b * 8)) & 255;
    }
    return out.subarray(0, o);
  }

  // 浏览器原生解压（Chrome 80+ / Firefox 113+ / Safari 16.4+）
  var canInflate = typeof DecompressionStream === "function" && typeof Blob === "function" && typeof Response === "function";

  function loadDict(id) {
    if (dictPromises[id]) return dictPromises[id];
    var packed = DICT_SRC[id];
    if (!packed) return Promise.resolve(null);
    dictPromises[id] = new Response(
      new Blob([decodeB85(packed)]).stream().pipeThrough(new DecompressionStream("gzip"))
    ).text().then(function (text) {
      return JSON.parse(text);
    }).catch(function (e) {
      console.warn("[BioL10n] 词库解压失败:", id, e);
      return null;
    }).then(function (d) {
      parsedDicts[id] = d;
      return d;
    });
    return dictPromises[id];
  }

  var host = location.hostname || "";
  var path = location.pathname || "";

  function isChallengePage() {
    try {
      if (/\/cdn-cgi\//.test(location.pathname || "")) return true;
      var t = String(document.title || "").trim();
      if (/^(请稍候…|请稍候|Just a moment\.\.\.|Just a moment|Attention Required!?|Checking your browser)/i.test(t)) return true;
      if (document.querySelector("#challenge-form, #cf-challenge-running, .cf-browser-verification")) return true;
      var b = document.body;
      if (b && b.childElementCount <= 6 && /Ray ID|Enable JavaScript and cookies to continue/.test(String(b.textContent || ""))) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function pick(list) {
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var hosts = s.hosts || [];
      var ok = hosts.some(function (h) {
        return h === host || (h.charAt(0) === "*" && host.slice(-(h.length - 1)) === h.slice(1));
      });
      if (!ok) continue;
      if (s.path && !(new RegExp(s.path).test(path))) continue;
      return s;
    }
    return null;
  }

  // 注入时机：脚本是 document-start 注入的，但翻译要等 body 有内容。
  // 0.17.5 试过「body 出现就开工」，独立复核（冷缓存 A/B、可见中文时点探针）显示没有稳定收益：
  // 静态页 first ≈ ready（门控时间），但 ready 差值小于运行间抖动；SPA 的正文本来就要等数据，
  // 门控提前不改变用户看到中文的时刻。反而在「body 下裸文本先到、首元素晚到」的流式页面上
  // 会把半句先翻掉（Search + 后续  results for TP53 → 「检索 results for TP53」）。
  // 结论：回退到「有子节点或 readyState 不是 loading」，只保留 timing 相位拆分。
  // 为什么不留在 document-end：有些站点 HTML 一直流不完（dbSNP 变异页 25 秒后 document.readyState
  // 仍是 "loading"，DOMContentLoaded 从不触发），document-end 的脚本根本不会被注入，整页零汉化。
  function whenBodyReady(fn) {
    var started = false;
    function go() {
      if (started || !document.body) return;
      started = true;
      fn();
    }
    if (document.body && document.readyState !== "loading") { go(); return; }
    document.addEventListener("DOMContentLoaded", go);
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (document.body && (document.body.childElementCount > 0 || document.readyState !== "loading")) {
        clearInterval(timer);
        go();
      } else if (tries > 12) {   // 6 秒还没铺开也先跑，MutationObserver 会继续补后续节点
        clearInterval(timer);
        go();
      }
    }, 500);
  }

  whenBodyReady(function () {
  timing.ready = Math.round(((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now()) - t0);

  var site = pick(SITES.sites);
  if (!site) return;
  // Cloudflare 质询页 / 维护页不翻：这类页面正文就是挑战文案（请稍候… / Ray ID），
  // 翻了只会把"被拦住了"这件事藏起来，排查时更难判断（r32 实测 Europe PMC）。
  if (isChallengePage()) return;
  if (!canInflate) {
    console.warn("[BioL10n] 当前浏览器不支持 DecompressionStream，脚本未启用");
    return;
  }

  var tDict = ((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now());
  Promise.all((site.dicts || ["common"]).map(loadDict)).then(function () {
    var tNow = ((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now());
    timing.load = Math.round(tNow - tDict);
    timing.dict = Math.round(tNow - t0);
    var exact = {};
    var rules = [];
    var templates = [];
    var dictInfo = [];
    (site.dicts || ["common"]).forEach(function (id) {
      var d = parsedDicts[id];
      if (!d) return;
      dictInfo.push({ id: id, count: Object.keys(d.exact || {}).length });
      Object.keys(d.exact || {}).forEach(function (k) { exact[k] = d.exact[k]; });
      if (d.rules) rules = rules.concat(d.rules);
      if (d.templates) templates = templates.concat(d.templates);
    });

    // 面板先建好：引擎第一次扫描就会产生"漏翻"回调，晚建会丢掉首页那一批。
    var ui = createBioL10nUI({
      site: { id: site.id, name: site.name || site.id, missNoise: site.missNoise || [], skip: site.skip || "", skipFree: site.skipFree || [] },
      dicts: dictInfo,
      dict: exact,
      version: VERSION
    });

    // 站级 attrs 是追加：有些站点把 tooltip 放在 data-original-title / mouseovertext 里，
    // 只传 defaults 会让这些属性永远走不到属性通道（hgGeneGraph 的 4417 条 tooltip 就是这么漏的）。
    function mergedAttrs(s) {
      var out = ((SITES.defaults && SITES.defaults.attrs) || []).slice();
      var extra = (s && s.attrs) || [];
      for (var i = 0; i < extra.length; i++) if (out.indexOf(extra[i]) < 0) out.push(extra[i]);
      return out;
    }
    var engine = createEngine({
      document: document,
      window: window,
      data: { exact: exact, rules: rules, templates: templates },
      site: {
        scope: site.scope || "",
        // 站点可以整条覆盖默认 blocklist（Europe PMC 的侧栏当前项是 div.highlight，
        // 全局 blacklist 会把它整块跳过；站点级覆盖只影响该站，别改 defaults）
        block: site.block || (SITES.defaults && SITES.defaults.block) || "",
        attrs: mergedAttrs(site),
        skip: site.skip || "",
        skipFree: site.skipFree || [],
        funcWords: site.funcWords !== false,
        inlineExact: !!site.inlineExact,
        attrSkipFree: site.attrSkipFree || [],
        proseGuard: site.proseGuard !== false,
        proseMax: site.proseMax || 120,
        proseExempt: site.proseExempt || "",
        logSkip: site.logSkip || "",
        valueText: !!site.valueText,
        translateNoAllow: site.translateNoAllow || [],
        punctFix: site.punctFix !== false,
        rescan: site.rescan,
        blocks: site.blocks || [],
        spa: !!site.spa,
        scopedExact: site.scopedExact || [],
        waitFor: site.waitFor || ""
      },
      onMiss: function (text, ctx) { ui.addMiss(text, ctx); },
      // 首扫按 120ms 分片：超长页面（UCSC/GDC 表格动辄 3–6 万节点）上，
      // 一轮同步 walk 会占住主线程半秒以上，滚动和点击都卡；分片后先翻文档顺序靠前的部分
      // （基本就是首屏），其余在空闲回调里按同样预算补完。
      scanBudgetMs: 120
    });

    ui.attach(engine);
    engine.start();
    timing.start = Math.round(((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now()) - t0);

    // 调试接口：控制台里 __BIOL10N.stats() / __BIOL10N.misses()
    try {
      window.__BIOL10N = {
        stats: function () { return engine.stats; },
        scan: function () { engine.scan(); return engine.stats; },
        why: function (el) {
          var n = el && el.nodeType === 3 ? el : el && el.firstChild;
          return engine.debugWhy(n);
        },
        misses: function () {
          var m = engine.misses();
          console.table(m);
          return m.length;
        },
        // 真正的开关：关时 restore，再开时重新扫（engine.enable 会重置 processed）
        toggle: function () {
          if (engine.stats && engine.stats.enabled === false) engine.enable();
          else engine.disable();
          ui.refreshState();
          return engine.stats && engine.stats.enabled !== false;
        },
        disable: function () { engine.disable(); ui.refreshState(); },
        enable: function () { engine.enable(); ui.refreshState(); },
        ui: ui,
        originalText: function (el) { return engine.originalText(el); },
        // 0.18.0 起：跨站记录的调试入口（真机验证用）
        records: function () { return ui.records(); },
        recordCount: function () { return ui.recordCount(); },
        recordsMarkdown: function () { return ui.recordsMarkdown(); },
        mark: function (on) { return ui.toggleMark(on); },
        tpl: function () { return { count: templates.length }; },
        timing: function () { return timing; }
      };
    } catch (e) { /* 页面可能禁止写 window */ }
    // @grant unsafeWindow 后，TM 沙盒里的页面上下文是 unsafeWindow；两个都挂，
    // 控制台与 CDP 才都能读到同一份调试接口。
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow) unsafeWindow.__BIOL10N = window.__BIOL10N;
    } catch (e2) { /* 页面可能禁止写 unsafeWindow */ }

    // Alt+Shift+L 一键切回英文（挂 document：TM 沙盒里 window 的键盘事件不保证送达）
    document.addEventListener("keydown", function (e) {
      if (e.altKey && e.shiftKey && (e.key === "L" || e.key === "l")) {
        editorToggle(engine);
      }
    }, true);

    var chinese = true;
    function editorToggle(eng) {
      if (chinese) { eng.disable(); chinese = false; }
      else { eng.enable(); chinese = true; }
      try { ui.refreshState(); } catch (e) {}
    }
  });
  });
})();
