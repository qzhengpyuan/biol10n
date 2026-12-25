/**
 * BioL10n 设置面板：悬浮按钮 + 站点/词库/统计 + 未翻译文本收集（默认关闭）。
 * 设计约束：默认离线，只有用户点击「一键反馈」时向反馈服务提交所选记录；不碰页面功能；面板自身文字永不参与翻译。
 */
function bioL10nLS() {
  try {
    return (typeof window !== "undefined" && window.localStorage) || null;
  } catch (e) { return null; }
}

function bioL10nReadSettings() {
  // 0.11.0 起新增：contrast（悬停对照原文）、paused（记住暂停的站点）、pos（悬浮球位置）
  var def = { log: false, badge: true, open: false, contrast: false, paraOrig: true, dual: false, scrollMem: true, paused: [], pos: null };
  var ls = bioL10nLS();
  if (!ls) return def;
  try {
    var raw = ls.getItem("biol10n:settings");
    if (!raw) return def;
    var v = JSON.parse(raw);
    if (v && typeof v === "object") {
      def.log = !!v.log;
      def.badge = v.badge !== false;
      def.contrast = !!v.contrast;
      def.paraOrig = v.paraOrig !== false;
      def.dual = !!v.dual;
      def.scrollMem = v.scrollMem !== false;
      if (Array.isArray(v.paused)) def.paused = v.paused.filter(function (h) { return typeof h === "string" && h; }).slice(-50);
      if (v.pos && typeof v.pos.x === "number" && typeof v.pos.y === "number") def.pos = { x: v.pos.x, y: v.pos.y };
    }
  } catch (e) { /* 隐私模式/禁用存储时用默认值 */ }
  return def;
}

function bioL10nSaveSettings(s) {
  var ls = bioL10nLS();
  if (!ls) return;
  try {
    ls.setItem("biol10n:settings", JSON.stringify({
      log: !!s.log,
      badge: s.badge !== false,
      contrast: !!s.contrast,
      paraOrig: s.paraOrig !== false,
      dual: !!s.dual,
      scrollMem: s.scrollMem !== false,
      paused: (s.paused || []).slice(-50),
      pos: s.pos || null
    }));
  } catch (e) {}
}

function createBioL10nUI(opts) {
  opts = opts || {};
  var doc = document;
  var win = window;
  var site = opts.site || {};
  var dicts = opts.dicts || [];
  var version = opts.version || "";
  var missNoise = (opts.site && opts.site.missNoise) || [];
  // 站级 skip 与引擎同一语义：这些区块里的文字引擎根本不碰，漏翻清单也不该列
  // （cBioPortal 正文、GEO 的结果标题、miRBase 的分类树都是这一类）。
  var siteSkip = (opts.site && opts.site.skip) || "";
  var siteSkipFree = (opts.site && opts.site.skipFree) || [];
  var dict = opts.dict || {};
  var settings = bioL10nReadSettings();
  var engine = null;
  var settingsOpen = false;
  var logKey = "biol10n:log:" + (win.location.hostname || "");
  var entries = [];
  var persistTimer = null;
  var badge = null, panel = null;
  var dirty = true;
  var nodes = {};

  // ---------- 未翻译文本收集 ----------
  function loadEntries() {
    try {
      var raw = win.localStorage.getItem(logKey);
      var arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) entries = arr.filter(function (x) { return x && typeof x.t === "string"; }).slice(-400);
    } catch (e) { entries = []; }
  }
  function persist() {
    if (persistTimer) return;
    persistTimer = win.setTimeout(function () {
      persistTimer = null;
      try { win.localStorage.setItem(logKey, JSON.stringify(entries)); } catch (e) { /* 配额满就只留内存 */ }
    }, 600);
  }
  /** 引擎对每个没命中的文本节点都会调这里；开关关着时直接丢，不占内存。 */
  function addMiss(text, ctx) {
    if (!settings.log) return;
    if (ctx && ctx.skipLog) return;
    var t = String(text || "").replace(/\s+/g, " ").trim();
    if (t.length < 3 || t.length > 400) return;
    if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(t)) return;
    var page = win.location.pathname || "/";
    for (var i = entries.length - 1; i >= 0 && i >= entries.length - 60; i--) {
      if (entries[i].t === t && entries[i].p === page) return;
    }
    entries.push({ t: t, p: page, g: ctx && ctx.tag ? ctx.tag : "", ts: Date.now() });
    if (entries.length > 400) entries = entries.slice(-400);
    dirty = true;
    persist();
    if (settingsOpen) refresh();
  }


  // ---------- 记录库：跨网页的漏翻/误翻记录（0.18.0；0.19.0 加选区/卡片/备注/导入；0.20.0 导入旧存储） ----------
  // 存储优先级：脚本管理器的 GM 存储（按脚本跨站点共享）→ localStorage（只在本站）。
  // 记录默认只落本机；只有点「一键反馈」才上传当前列表，导出仍由用户手动复制/下载。
  var RECORD_KEY = "biol10n:records";
  var RECORD_CAP = 800;
  var feedbackUrl = opts.feedbackUrl || "https://oneplus-debian.taile6a371.ts.net:10000/feedback";
  var recFbBtn = null;
  var fbBusy = false;
  var hasGM = (typeof GM_getValue === "function") && (typeof GM_setValue === "function");
  var records = null;
  var recordsOpen = false;
  var recWin = null;
  var recTitle = null;
  var recList = null;
  var recSus = null;
  var recHostBtn = null;
  var recAllBtn = null;
  var recFilter = "host";
  var markOn = false;
  var markBox = null;
  var markHint = null;
  var markRaf = 0;
  var markCount = 0;

  function loadRecords() {
    if (records) return records;
    var raw = "";
    var fromGM = false;
    if (hasGM) {
      try { raw = GM_getValue(RECORD_KEY, ""); } catch (e1) { raw = ""; }
      fromGM = !!raw;
    }
    if (!raw) {
      try { raw = win.localStorage.getItem(RECORD_KEY) || ""; } catch (e2) { raw = ""; }
    }
    var arr = [];
    if (raw) { try { arr = JSON.parse(raw); } catch (e3) { arr = []; } }
    records = Array.isArray(arr) ? arr.filter(function (r) { return r && typeof r.en === "string" && r.en; }).map(function (r) {
      if (typeof r.note !== "string") r.note = "";
      if (!r.src) r.src = "mark";
      return r;
    }) : [];
    if (records.length > RECORD_CAP) records = records.slice(records.length - RECORD_CAP);
    // 之前没有 GM 授权时存在 localStorage 的旧记录，第一次读到就搬进跨站存储。
    if (hasGM && !fromGM && records.length) saveRecords();
    return records;
  }

  function saveRecords() {
    if (!records) return false;
    if (records.length > RECORD_CAP) records = records.slice(records.length - RECORD_CAP);
    var s = JSON.stringify(records);
    var ok = false;
    if (hasGM) {
      try { GM_setValue(RECORD_KEY, s); ok = true; } catch (e1) { ok = false; }
      if (ok) {
        try { win.localStorage.removeItem(RECORD_KEY); } catch (e2) {}
        return true;
      }
    }
    try { win.localStorage.setItem(RECORD_KEY, s); ok = true; } catch (e3) { ok = false; }
    return ok;
  }

  function recordCount() { return loadRecords().length; }

  function recKey(r) {
    return (r.host || "") + "\u0001" + (r.path || "") + "\u0001" + (r.attr || "") + "\u0001" + (r.sel || "") + "\u0001" + (r.en || "");
  }

  function addRecord(rec) {
    if (!rec || !rec.en) return null;
    loadRecords();
    var k = recKey(rec);
    for (var i = records.length - 1; i >= 0; i--) {
      if (recKey(records[i]) === k) {
        records[i].ts = rec.ts || Date.now();
        records[i].n = (records[i].n || 1) + 1;
        if (rec.zh) records[i].zh = rec.zh;
        if (rec.note) records[i].note = rec.note;
        saveRecords();
        refreshState();
        if (recordsOpen) renderRecords();
        return records[i];
      }
    }
    rec.id = "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    rec.n = 1;
    if (typeof rec.note !== "string") rec.note = "";
    if (!rec.src) rec.src = "mark";
    records.push(rec);
    saveRecords();
    refreshState();
    if (recordsOpen) renderRecords();
    return rec;
  }

  function removeRecord(id) {
    loadRecords();
    records = records.filter(function (r) { return r.id !== id; });
    saveRecords();
    refreshState();
    if (recordsOpen) renderRecords();
  }

  function clearRecords() {
    records = [];
    if (hasGM && typeof GM_deleteValue === "function") { try { GM_deleteValue(RECORD_KEY); } catch (e1) {} }
    try { win.localStorage.removeItem(RECORD_KEY); } catch (e2) {}
    refreshState();
    if (recordsOpen) renderRecords();
    toast("记录已清空");
  }

  function visibleRecords() {
    loadRecords();
    var host = win.location.hostname || "";
    var list = records.filter(function (r) { return recFilter === "all" || r.host === host; });
    list.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    return list;
  }

  var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  function cleanText(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); }
  function kindName(k) {
    if (k === "bad") return "误翻待改";
    if (k === "attr") return "属性未翻";
    return "漏翻";
  }
  function srcName(s) {
    if (s === "selection") return "选区";
    if (s === "card") return "原文卡片";
    if (s === "import") return "导入";
    if (s === "legacy") return "旧记录";
    if (s === "scan") return "扫页";
    return "标记";
  }
  function fmtTs(ts) {
    var d = new Date(ts || Date.now());
    function p(n) { return n < 10 ? "0" + n : String(n); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  var BLOCK_SEL = "p,li,td,th,dd,dt,blockquote,figcaption,caption,h1,h2,h3,h4,h5,h6,label,button,a,summary,pre,div,section,article";
  function pickBlock(t) {
    var cur = t, i = 0;
    while (cur && cur.nodeType === 1 && i < 8) {
      if (cur.matches && cur.matches(BLOCK_SEL) && cleanText(cur.textContent)) return cur;
      cur = cur.parentElement;
      i++;
    }
    return t && t.nodeType === 1 ? t : null;
  }

  function cssSelector(el0) {
    var parts = [], cur = el0, depth = 0;
    while (cur && cur.nodeType === 1 && cur !== doc.body && cur !== doc.documentElement && depth < 7) {
      var tag = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(tag + '[id="' + String(cur.id).replace(/"/g, '\\"') + '"]');
        break;
      }
      var idx = 1, sib = cur;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) idx++;
      parts.unshift(tag + ":nth-of-type(" + idx + ")");
      cur = cur.parentElement;
      depth++;
    }
    return parts.length ? parts.join(" > ") : String(el0.tagName || "").toLowerCase();
  }

  function nearestHeading(el0) {
    var cur = el0, hops = 0;
    while (cur && cur.parentElement && hops < 5) {
      var prev = cur.previousElementSibling, n = 0;
      while (prev && n < 15) {
        if (/^H[1-6]$/.test(prev.tagName)) return cleanText(prev.textContent).slice(0, 80);
        if (prev.querySelector) {
          var h = prev.querySelector("h1,h2,h3,h4,h5,h6");
          if (h) return cleanText(h.textContent).slice(0, 80);
        }
        prev = prev.previousElementSibling;
        n++;
      }
      cur = cur.parentElement;
      hops++;
    }
    return "";
  }

  function baseRecord() {
    var loc = win.location || {};
    return {
      ts: Date.now(),
      host: loc.hostname || "",
      path: loc.pathname || "/",
      url: String(loc.href || "").slice(0, 400),
      title: String(doc.title || "").slice(0, 120),
      site: site.id || "",
      dicts: dicts.map(function (d) { return d && d.id; }).filter(Boolean).slice(0, 8),
      ver: version
    };
  }

  var ATTR_NAMES = ["placeholder", "title", "aria-label", "alt"];
  function attrRecordFor(el0) {
    if (!el0 || !el0.getAttribute) return null;
    var orig = null;
    try { orig = engine && engine.originalAttrs ? engine.originalAttrs(el0) : null; } catch (e1) { orig = null; }
    for (var i = 0; i < ATTR_NAMES.length; i++) {
      var name = ATTR_NAMES[i];
      var now = cleanText(el0.getAttribute(name));
      if (!now || !/[A-Za-z]/.test(now) || CJK_RE.test(now)) continue;
      var before = orig && orig[name] ? cleanText(orig[name]) : now;
      if (before !== now) continue;
      var r = baseRecord();
      r.kind = "attr";
      r.attr = name;
      r.en = now.slice(0, 500);
      r.zh = "";
      r.sel = cssSelector(el0);
      r.head = nearestHeading(el0);
      r.tag = el0.tagName.toLowerCase();
      r.cls = String(el0.className || "").slice(0, 80);
      return r;
    }
    return null;
  }

  function textRecord(block) {
    var now = cleanText(block.textContent);
    if (!now) return null;
    var en = "";
    try { en = cleanText(engine && engine.originalText ? engine.originalText(block) : ""); } catch (e1) { en = ""; }
    var kind = "miss", zh = "";
    if (CJK_RE.test(now)) {
      kind = "bad";
      zh = now;
      if (!en) en = now;
      if (!/[A-Za-z]/.test(en)) return null;
    } else {
      en = en || now;
      if (!/[A-Za-z]/.test(en)) return null;
    }
    var r = baseRecord();
    r.kind = kind;
    r.en = en.slice(0, 1000);
    r.zh = zh.slice(0, 1000);
    r.sel = cssSelector(block);
    r.head = nearestHeading(block);
    r.tag = block.tagName.toLowerCase();
    r.cls = String(block.className || "").slice(0, 80);
    return r;
  }

  /** 记录一个元素：点控件优先记属性，否则记它所在段落的文本。src 标注入口来源。 */
  function recordElement(el0, src) {
    if (!el0 || el0.nodeType !== 1) return null;
    var block = pickBlock(el0);
    if (!block) return null;
    var tag = String(el0.tagName || "").toLowerCase();
    var rec = null;
    if (/^(input|textarea|select|img|button)$/.test(tag) || el0.getAttribute("placeholder") || el0.getAttribute("aria-label")) {
      rec = attrRecordFor(el0);
    }
    if (!rec) rec = textRecord(block);
    if (!rec) return null;
    rec.src = src || "mark";
    return addRecord(rec);
  }

  function toastAction(msg, label, fn) {
    var t = el("div", "bl-toast");
    t.setAttribute("data-biol10n-ui", "1");
    t.appendChild(doc.createTextNode(msg));
    if (label && fn) {
      var b = el("button", "bl-toast-act", label);
      b.type = "button";
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        try { fn(); } catch (e1) {}
        t.style.opacity = "0";
        win.setTimeout(function () { t.remove(); }, 250);
      });
      t.appendChild(b);
    }
    (doc.body || doc.documentElement).appendChild(t);
    if (typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(function () { t.style.opacity = "1"; });
    else t.style.opacity = "1";
    win.setTimeout(function () {
      t.style.opacity = "0";
      win.setTimeout(function () { t.remove(); }, 250);
    }, 5000);
  }

  // ---------- 标记模式：点网页段落即记录 ----------
  function hideMarkBox() { if (markBox) markBox.style.display = "none"; }

  function onMarkMove(e) {
    if (!markOn || markRaf) return;
    var t = e.target;
    var run = function () {
      if (!markOn) return;
      if (!t || !t.closest || t.closest("[data-biol10n-ui]")) { hideMarkBox(); return; }
      var block = pickBlock(t);
      if (!block || !block.getBoundingClientRect) { hideMarkBox(); return; }
      var r = block.getBoundingClientRect();
      if (!markBox) return;
      markBox.style.display = "block";
      markBox.style.left = Math.max(0, r.left) + "px";
      markBox.style.top = Math.max(0, r.top) + "px";
      markBox.style.width = Math.max(0, r.width) + "px";
      markBox.style.height = Math.max(0, r.height) + "px";
    };
    if (typeof win.requestAnimationFrame === "function") {
      markRaf = win.requestAnimationFrame(function () { markRaf = 0; run(); });
    } else {
      run();
    }
  }

  function onMarkClick(e) {
    if (!markOn) return;
    if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    var t = e.target;
    if (t && t.closest && t.closest("[data-biol10n-ui]")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    var rec = recordElement(t);
    if (!rec) { toast("这一段没有可记录的英文/中文内容"); return; }
    markCount++;
    if (markHint) markHint.textContent = "标记模式：点段落记一条 · Esc 退出 · 本次已记 " + markCount + " 条 · 累计 " + recordCount() + " 条";
    toastAction("已记录：" + rec.en.slice(0, 16) + "（累计 " + recordCount() + " 条）", "撤销", function () {
      removeRecord(rec.id);
      toast("已撤销这条记录");
    });
  }

  function toggleMark(force) {
    var want = force === undefined ? !markOn : !!force;
    if (want === markOn) return markOn;
    markOn = want;
    markCount = 0;
    if (!markBox) {
      markBox = el("div", "bl-markbox");
      markBox.setAttribute("data-biol10n-ui", "1");
      (doc.body || doc.documentElement).appendChild(markBox);
    }
    if (!markHint) {
      markHint = el("div", "bl-markhint");
      markHint.setAttribute("data-biol10n-ui", "1");
      (doc.body || doc.documentElement).appendChild(markHint);
    }
    if (markOn) {
      doc.documentElement.classList.add("bl-marking");
      markHint.style.display = "block";
      markHint.textContent = "标记模式：点段落记一条 · Esc 退出 · 累计 " + recordCount() + " 条";
      doc.addEventListener("mousemove", onMarkMove, true);
      doc.addEventListener("click", onMarkClick, true);
      toast("标记模式已开：点要记的段落");
    } else {
      doc.documentElement.classList.remove("bl-marking");
      if (markHint) markHint.style.display = "none";
      hideMarkBox();
      doc.removeEventListener("mousemove", onMarkMove, true);
      doc.removeEventListener("click", onMarkClick, true);
      toast("已退出标记模式");
    }
    refreshState();
    return markOn;
  }

  // ---------- 记录窗口 ----------
  function locateRecord(r) {
    if (!r || (r.host || "") !== (win.location.hostname || "")) { toast("记录不在当前网站，无法定位"); return false; }
    if (!r.sel) { toast("这条是扫页导入的，没有精确位置"); return false; }
    var target = null;
    try { target = doc.querySelector(r.sel); } catch (e1) { target = null; }
    if (!target) { toast("页面上找不到这条记录的位置（页面可能已更新）"); return false; }
    try { target.scrollIntoView({ block: "center" }); } catch (e2) { try { target.scrollIntoView(); } catch (e3) {} }
    target.classList.add("bl-hit", "bl-hit-cur");
    win.setTimeout(function () { target.classList.remove("bl-hit", "bl-hit-cur"); }, 2200);
    return true;
  }

  function recordsMarkdown(list) {
    list = list || visibleRecords();
    var head = "### BioL10n 漏翻/误翻记录\n\n共 " + list.length + " 条 · 脚本 v" + (version || "?") + " · 导出 " + fmtTs(Date.now()) + "\n";
    var lines = [head];
    list.forEach(function (r) {
      lines.push("- [ ] **" + kindName(r.kind) + "** · " + fmtTs(r.ts) + " · " + (r.host || "") + (r.path && r.path !== "/" ? r.path : ""));
      lines.push("  - 页面：" + (r.url || ""));
      if (r.sel) lines.push("  - 位置：\u0060" + String(r.sel).replace(/\u0060/g, "'") + "\u0060" + (r.head ? "（最近标题：" + r.head + "）" : ""));
      if (r.attr) lines.push("  - 属性：" + r.attr);
      lines.push("  - 原文：" + (r.en || ""));
      if (r.zh) lines.push("  - 当前：" + (r.zh || ""));
      if (r.note) lines.push("  - 备注：" + r.note);
      if (r.dicts && r.dicts.length) lines.push("  - 词库：" + r.dicts.join(", "));
      if (r.n > 1) lines.push("  - 重复标记：" + r.n + " 次");
    });
    return lines.join("\n");
  }

  function recordsTSV(list) {
    list = list || visibleRecords();
    var rows = ["时间\t类型\t站点\t页面\t原文\t当前\t选择器\t属性\t词库\t备注"];
    list.forEach(function (r) {
      rows.push([fmtTs(r.ts), kindName(r.kind), r.host || "", r.url || "", r.en || "", r.zh || "", r.sel || "", r.attr || "", (r.dicts || []).join(","), r.note || ""].join("\t"));
    });
    return rows.join("\n");
  }

  function recordsJSON(list) {
    list = list || visibleRecords();
    return JSON.stringify({
      tool: "BioL10n",
      version: version,
      exportedAt: new Date().toISOString(),
      storage: hasGM ? "gm" : "local",
      count: list.length,
      records: list
    }, null, 2);
  }

  // ---------- 一键反馈：只上传当前列表，不要求账号 ----------
  var FEEDBACK_BATCH = 100;
  function feedbackRecord(r) {
    return {
      ts: r.ts || 0, kind: r.kind || "miss", host: r.host || "", path: r.path || "",
      url: r.url || "", title: r.title || "", site: r.site || "",
      en: r.en || "", zh: r.zh || "", sel: r.sel || "", head: r.head || "",
      tag: r.tag || "", cls: r.cls || "", attr: r.attr || "", ver: r.ver || "",
      dicts: Array.isArray(r.dicts) ? r.dicts.slice(0, 8) : [], n: r.n || 1,
      note: r.note || "", src: r.src || "", scan: r.scan || ""
    };
  }
  function feedbackPayload(list, now) {
    return { tool: "BioL10n", version: version, sentAt: now || Date.now(), records: list.map(feedbackRecord) };
  }
  function submitFeedback(btn) {
    if (fbBusy) return false;
    var list = visibleRecords().filter(function (r) { return r && r.host && r.en && /[A-Za-z]/.test(r.en); });
    if (!list.length) { toast("还没有可反馈的记录"); return false; }
    if (typeof GM_xmlhttpRequest !== "function") { toast("当前脚本管理器不支持直接提交，请用「复制 Markdown」"); return false; }
    var batches = [];
    for (var i = 0; i < list.length; i += FEEDBACK_BATCH) batches.push(list.slice(i, i + FEEDBACK_BATCH));
    fbBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = "提交中 1/" + batches.length; }
    var total = list.length, doneCount = 0, lastId = "";
    var restore = function () {
      fbBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "一键反馈"; }
    };
    var fail = function (why) {
      restore();
      toast(why + "，已成功 " + doneCount + "/" + total + " 条；其余记录仍在本地，可用「复制 Markdown」");
    };
    var send = function (k) {
      if (k >= batches.length) {
        restore();
        toast("已提交 " + doneCount + " 条反馈" + (lastId ? "（编号 " + lastId + "）" : ""));
        return;
      }
      if (btn) btn.textContent = "提交中 " + (k + 1) + "/" + batches.length;
      try {
        GM_xmlhttpRequest({
          method: "POST",
          url: feedbackUrl,
          headers: { "Content-Type": "application/json" },
          data: JSON.stringify(feedbackPayload(batches[k])),
          timeout: 15000,
          onload: function (res) {
            var data = null;
            try { data = JSON.parse(res.responseText); } catch (e1) { data = null; }
            if (res.status === 200 && data && data.ok) {
              doneCount += batches[k].length;
              if (data.id) lastId = data.id;
              send(k + 1);
            } else {
              fail("提交失败" + (data && data.error ? "：" + data.error : "（HTTP " + res.status + "）"));
            }
          },
          onerror: function () { fail("网络不可用"); },
          ontimeout: function () { fail("提交超时"); }
        });
      } catch (e2) { fail("提交失败"); }
    };
    send(0);
    return true;
  }

  function exportMarkdown(list) {
    list = list || visibleRecords();
    if (!list.length) { toast("还没有记录"); return ""; }
    var text = recordsMarkdown(list);
    copyPayload(text, "已复制 Markdown（" + list.length + " 条）");
    return text;
  }

  function exportTSV(list) {
    list = list || visibleRecords();
    if (!list.length) { toast("还没有记录"); return ""; }
    var text = recordsTSV(list);
    copyPayload(text, "已复制 TSV（" + list.length + " 条）");
    return text;
  }

  function downloadJSON(list) {
    list = list || visibleRecords();
    if (!list.length) { toast("还没有记录"); return false; }
    var text = recordsJSON(list);
    try {
      var blob = new win.Blob([text], { type: "application/json" });
      var a = doc.createElement("a");
      a.href = win.URL.createObjectURL(blob);
      a.download = "biol10n-records-" + new Date().toISOString().slice(0, 10) + ".json";
      a.style.display = "none";
      (doc.body || doc.documentElement).appendChild(a);
      a.click();
      win.setTimeout(function () { try { win.URL.revokeObjectURL(a.href); } catch (e1) {} a.remove(); }, 800);
      toast("已下载 JSON");
      return true;
    } catch (e2) { toast("下载失败，可改用复制 Markdown"); return false; }
  }

  // 导入 JSON：逐条校验，按 recKey 合并，不整体替换。
  function normalizeImported(r) {
    if (!r || typeof r !== "object") return null;
    var en = cleanText(r.en).slice(0, 1000);
    if (!en || !/[A-Za-z]/.test(en)) return null;
    var host = String(r.host || "").slice(0, 120);
    if (!host) return null;
    var ts = Number(r.ts);
    if (!isFinite(ts) || ts <= 0) ts = Date.now();
    var kind = r.kind === "bad" || r.kind === "attr" || r.kind === "miss" ? r.kind : (CJK_RE.test(r.zh || "") ? "bad" : "miss");
    return {
      ts: ts,
      host: host,
      path: String(r.path || "/").slice(0, 300),
      url: String(r.url || "").slice(0, 400),
      title: String(r.title || "").slice(0, 120),
      site: String(r.site || "").slice(0, 40),
      dicts: Array.isArray(r.dicts) ? r.dicts.slice(0, 8).map(String) : [],
      ver: String(r.ver || "").slice(0, 20),
      kind: kind,
      en: en,
      zh: cleanText(r.zh).slice(0, 1000),
      sel: String(r.sel || "").slice(0, 500),
      head: String(r.head || "").slice(0, 80),
      tag: String(r.tag || "").slice(0, 20),
      cls: String(r.cls || "").slice(0, 80),
      attr: ATTR_NAMES.indexOf(r.attr) >= 0 ? r.attr : "",
      n: Math.max(1, Math.min(9999, parseInt(r.n, 10) || 1)),
      note: cleanText(r.note).slice(0, 200),
      src: "import"
    };
  }

  function importRecordsJSON(text, skipConfirm) {
    loadRecords();
    var data = null;
    try { data = typeof text === "string" ? JSON.parse(text) : text; } catch (e1) { toast("JSON 解析失败"); return null; }
    var list = Array.isArray(data) ? data : (data && Array.isArray(data.records) ? data.records : null);
    if (!list) { toast("不是 BioL10n 记录文件（缺 records 数组）"); return null; }
    var incoming = [], skipped = 0;
    for (var i = 0; i < list.length; i++) {
      var x = normalizeImported(list[i]);
      if (x) incoming.push(x); else skipped++;
    }
    if (!incoming.length) { toast("没有可导入的记录（跳过 " + skipped + " 条）"); return { added: 0, merged: 0, skipped: skipped, total: records.length }; }
    var seen = {};
    records.forEach(function (r) { seen[recKey(r)] = true; });
    var previewAdded = 0, previewMerged = 0;
    incoming.forEach(function (r) { if (seen[recKey(r)]) previewMerged++; else { previewAdded++; seen[recKey(r)] = true; } });
    if (!skipConfirm && typeof win.confirm === "function") {
      var ok = false;
      try { ok = win.confirm("将新增 " + previewAdded + " 条、合并 " + previewMerged + " 条、跳过 " + skipped + " 条。继续导入？"); } catch (e2) { ok = true; }
      if (!ok) return null;
    }
    var added = 0, merged = 0;
    incoming.forEach(function (rec) {
      var hit = null, k = recKey(rec);
      for (var j = records.length - 1; j >= 0; j--) if (recKey(records[j]) === k) { hit = records[j]; break; }
      if (!hit) {
        rec.id = "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        records.push(rec);
        added++;
        return;
      }
      merged++;
      hit.n = Math.max(hit.n || 1, rec.n || 1);
      hit.ts = Math.max(hit.ts || 0, rec.ts || 0);
      if (rec.zh) hit.zh = rec.zh;
      if (rec.note) hit.note = rec.note;
      if (!hit.sel && rec.sel) hit.sel = rec.sel;
    });
    records.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    if (records.length > RECORD_CAP) records = records.slice(records.length - RECORD_CAP);
    saveRecords();
    refreshState();
    if (recordsOpen) renderRecords();
    toast("导入完成：新增 " + added + " 条，合并 " + merged + " 条" + (skipped ? "，跳过 " + skipped + " 条" : ""));
    return { added: added, merged: merged, skipped: skipped, total: records.length };
  }

  // 旧存储导入（0.20.0）：本站自动漏翻日志 biol10n:log:<host> 与旧的手动漏翻 biol10n:misses
  // 都映射成 kind=miss/src=legacy，按 host+path+en 合并；旧键原样保留，用户可回退。
  // 这两个键都只存在当前 origin 的 localStorage 里，所以只能导入「本站」的旧记录。
  function importLegacyMisses(skipConfirm) {
    loadRecords();
    var host = win.location.hostname || "";
    var origin = win.location.origin || ("https://" + host);
    var incoming = [], fromLog = 0, fromMiss = 0;
    function push(t, p, ts, tag) {
      t = cleanText(t).slice(0, 1000);
      if (!t || !/[A-Za-z]/.test(t)) return;
      incoming.push({ en: t, path: String(p || "/").slice(0, 300), ts: Number(ts) || Date.now(), tag: String(tag || "").slice(0, 20) });
    }
    try {
      var rawLog = win.localStorage.getItem(logKey);
      var arrLog = rawLog ? JSON.parse(rawLog) : [];
      if (Array.isArray(arrLog)) arrLog.forEach(function (x) { if (x && typeof x.t === "string") { fromLog++; push(x.t, x.p, x.ts, x.g); } });
    } catch (e1) {}
    try {
      var rawM = win.localStorage.getItem(MISS_KEY);
      var arrM = rawM ? JSON.parse(rawM) : [];
      if (Array.isArray(arrM)) arrM.forEach(function (x) { if (x && typeof x.t === "string" && (!x.host || x.host === host)) { fromMiss++; push(x.t, x.p, x.ts, x.tag); } });
    } catch (e2) {}
    if (!incoming.length) {
      toast("本站没有旧的漏翻记录");
      return { added: 0, merged: 0, total: records.length, fromLog: 0, fromMiss: 0 };
    }
    var seenIn = Object.create(null), uniq = [];
    incoming.forEach(function (x) { var k = recKey({ host: host, path: x.path, en: x.en }); if (seenIn[k]) return; seenIn[k] = 1; uniq.push(x); });
    var seen = Object.create(null);
    records.forEach(function (r) { seen[recKey(r)] = 1; });
    var previewAdded = 0, previewMerged = 0;
    uniq.forEach(function (x) { var k = recKey({ host: host, path: x.path, en: x.en }); if (seen[k]) previewMerged++; else { previewAdded++; seen[k] = 1; } });
    if (!skipConfirm && typeof win.confirm === "function") {
      var ok = false;
      try { ok = win.confirm("将导入本站旧记录：新增 " + previewAdded + " 条、合并 " + previewMerged + " 条。旧记录不会被删除。继续？"); } catch (e3) { ok = true; }
      if (!ok) return null;
    }
    var added = 0, merged = 0;
    uniq.forEach(function (x) {
      var rec = {
        ts: x.ts, host: host, path: x.path, url: origin + x.path, title: "",
        site: site.id || "", dicts: [], ver: version || "", kind: "miss",
        en: x.en, zh: "", sel: "", head: "", tag: x.tag, cls: "", attr: "",
        n: 1, note: "", src: "legacy"
      };
      var k = recKey(rec), hit = null;
      for (var j = records.length - 1; j >= 0; j--) if (recKey(records[j]) === k) { hit = records[j]; break; }
      if (!hit) { rec.id = "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); records.push(rec); added++; return; }
      merged++;
      hit.n = Math.max(hit.n || 1, 1);
      hit.ts = Math.max(hit.ts || 0, rec.ts || 0);
    });
    records.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    if (records.length > RECORD_CAP) records = records.slice(records.length - RECORD_CAP);
    saveRecords();
    refreshState();
    if (recordsOpen) renderRecords();
    toast("旧记录导入完成：新增 " + added + " 条，合并 " + merged + " 条");
    return { added: added, merged: merged, total: records.length, fromLog: fromLog, fromMiss: fromMiss };
  }

  function recRow(r) {
    var row = el("div", "bl-rec-row");
    var top = el("div", "bl-rec-top");
    top.appendChild(el("span", "bl-rec-kind bl-k-" + (r.kind || "miss"), kindName(r.kind)));
    top.appendChild(el("span", "bl-rec-time", fmtTs(r.ts)));
    top.appendChild(el("span", "bl-rec-host", (r.host || "") + (r.path && r.path !== "/" ? r.path : "")));
    var del = el("button", "bl-rec-del", "\u00d7");
    del.type = "button";
    del.title = "删除这条";
    del.addEventListener("click", function (e) { e.stopPropagation(); removeRecord(r.id); });
    top.appendChild(del);
    row.appendChild(top);
    row.appendChild(el("div", "bl-rec-en", r.en || ""));
    if (r.zh) row.appendChild(el("div", "bl-rec-zh", "当前：" + r.zh));
    var meta = [];
    if (r.head) meta.push("标题：" + r.head);
    if (r.attr) meta.push("属性：" + r.attr);
    if (r.sel) meta.push(r.sel);
    else if (r.scan) meta.push("扫页：" + r.scan);
    if (r.n > 1) meta.push("重复 " + r.n + " 次");
    row.appendChild(el("div", "bl-rec-meta", meta.join(" · ")));
    var detail = el("div", "bl-rec-detail");
    detail.style.display = "none";
    var urlLine = el("div");
    urlLine.appendChild(el("b", null, "页面："));
    urlLine.appendChild(doc.createTextNode(r.url || ""));
    detail.appendChild(urlLine);
    if (r.title) {
      var tLine = el("div");
      tLine.appendChild(el("b", null, "标题页："));
      tLine.appendChild(doc.createTextNode(r.title));
      detail.appendChild(tLine);
    }
    if (r.dicts && r.dicts.length) {
      var dLine = el("div");
      dLine.appendChild(el("b", null, "词库："));
      dLine.appendChild(doc.createTextNode(r.dicts.join(", ")));
      detail.appendChild(dLine);
    }
    var noteLine = el("div", "bl-rec-note");
    noteLine.appendChild(el("b", null, "备注："));
    var noteInput = doc.createElement("input");
    noteInput.type = "text";
    noteInput.className = "bl-rec-note-inp";
    noteInput.maxLength = 200;
    noteInput.value = r.note || "";
    noteInput.placeholder = "译法建议或为什么错（可选，失焦保存）";
    noteInput.setAttribute("data-biol10n-ui", "1");
    noteInput.addEventListener("click", function (ev) { ev.stopPropagation(); });
    noteInput.addEventListener("change", function () {
      var v = cleanText(noteInput.value).slice(0, 200);
      if (v === (r.note || "")) return;
      r.note = v;
      saveRecords();
      toast("备注已保存");
    });
    noteLine.appendChild(noteInput);
    detail.appendChild(noteLine);
    var srcLine = el("div");
    srcLine.appendChild(el("b", null, "来源："));
    srcLine.appendChild(doc.createTextNode(srcName(r.src)));
    detail.appendChild(srcLine);
    var acts = el("div");
    var cpy = el("button", "bl-rec-act", "复制这条");
    cpy.type = "button";
    cpy.addEventListener("click", function (e) { e.stopPropagation(); copyPayload(recordsMarkdown([r]), "已复制这条记录"); });
    acts.appendChild(cpy);
    if ((r.host || "") === (win.location.hostname || "")) {
      var loc = el("button", "bl-rec-act", "定位");
      loc.type = "button";
      loc.addEventListener("click", function (e) { e.stopPropagation(); locateRecord(r); });
      acts.appendChild(loc);
    }
    detail.appendChild(acts);
    row.appendChild(detail);
    row.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest("button,input,textarea,select,a")) return;
      detail.style.display = detail.style.display === "none" ? "" : "none";
    });
    return row;
  }

  function renderRecords() {
    if (!recWin || !recList) return;
    var list = visibleRecords();
    var host = win.location.hostname || "";
    if (recTitle) recTitle.textContent = "记录（" + list.length + (recFilter === "host" ? " 本站" : " 全部") + "）";
    if (recHostBtn) recHostBtn.className = "bl-rec-fbtn" + (recFilter === "host" ? " bl-on" : "");
    if (recAllBtn) recAllBtn.className = "bl-rec-fbtn" + (recFilter === "all" ? " bl-on" : "");
    recList.textContent = "";
    if (!list.length) {
      recList.appendChild(el("div", "bl-rec-empty", recFilter === "host" ? "本站还没有记录。点悬浮球里的「标记漏翻」开始。" : "还没有任何记录。"));
      return;
    }
    list.forEach(function (r) { recList.appendChild(recRow(r)); });
    if (recFilter === "host" && loadRecords().length > list.length) {
      recList.appendChild(el("div", "bl-rec-empty", "另有 " + (loadRecords().length - list.length) + " 条来自其他网站，点「全部」查看。"));
    }
  }


  function suspectReasons(en, zh) {
    var zhLen = (zh.match(/[\u4e00-\u9fff]/g) || []).length;
    if (zhLen < 6 || zhLen > 400) return null;
    if (!/[A-Za-z]{2}/.test(en)) return null;
    var reasons = [];
    // 四个以上连续小写英文词才算「该翻没翻」；大写开头的专名、基因名、物种名不算。
    var phrase = /(?:^|[^A-Za-z])((?:[a-z][A-Za-z'’-]*)(?:\s+[a-z][A-Za-z'’-]*){3,})/.exec(zh);
    if (phrase) reasons.push("残留英文片段：" + phrase[1].slice(0, 40));
    var segs = zh.split(/[\n|·•]/).filter(function (s) { return s.trim(); });
    var words = en.trim().split(/\s+/).length;
    if (segs.length <= 2 && words >= 8) {
      var dens = zhLen / words;
      if (dens < 0.55) reasons.push("疑似漏译 " + zhLen + " 字/" + words + " 词");
    }
    return reasons.length ? reasons : null;
  }

  function scanSuspects(limit) {
    var found = [];
    var seen = {};
    var body = doc.body;
    if (!body) return found;
    var list = body.querySelectorAll("p,li,td,th,dd,dt,h1,h2,h3,h4,h5,h6,div");
    var cap = Math.min(list.length, 4000);
    for (var i = 0; i < cap; i++) {
      var e = list[i];
      if (!e || (e.closest && e.closest("[data-biol10n-ui]"))) continue;
      if (e.children.length > 3) continue;
      var zh = cleanText(e.textContent || "");
      if (!/[\u4e00-\u9fff]/.test(zh) || zh.length < 6 || zh.length > 400) continue;
      if (/[{}]|\bfill\s*:|\bstroke\s*:|\.cls-/.test(zh)) continue;
      var en = "";
      try { en = cleanText(engine && engine.originalText ? engine.originalText(e) : ""); } catch (e1) { en = ""; }
      if (!en) continue;
      var reasons = suspectReasons(en, zh);
      if (!reasons) continue;
      var key = cssSelector(e);
      var dedup = en + "\u0000" + zh;
      if (!key || seen[key] || seen[dedup]) continue;
      seen[key] = 1;
      seen[dedup] = 1;
      found.push({ el: e, en: en, zh: zh, sel: key, reasons: reasons, score: reasons.length });
      if (found.length >= (limit || 20)) break;
    }
    found.sort(function (a, b) { return b.score - a.score; });
    return found;
  }

  function runSuspectScan() {
    if (!recSus) return [];
    recSus.textContent = "";
    var list = [];
    try { list = scanSuspects(20); } catch (e) { list = []; }
    var hd = el("div", "bl-rec-sus-hd", "可疑译文（本页）：" + list.length + " 条");
    recSus.appendChild(hd);
    if (!list.length) { recSus.appendChild(el("div", "bl-rec-empty", "没扫到可疑译文")); return list; }
    list.forEach(function (c) {
      var row = el("div", "bl-rec-row");
      row.appendChild(el("div", "bl-rec-zh", "当前：" + c.zh.slice(0, 160)));
      row.appendChild(el("div", "bl-rec-en", "原文：" + c.en.slice(0, 160)));
      row.appendChild(el("div", "bl-rec-meta", c.reasons.join("；")));
      var add = el("button", "bl-btn", "记一条");
      add.type = "button";
      add.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var r = baseRecord();
        r.kind = "bad";
        r.src = "scan";
        r.en = c.en.slice(0, 1000);
        r.zh = c.zh.slice(0, 1000);
        r.sel = c.sel;
        r.tag = c.el.tagName.toLowerCase();
        r.cls = String(c.el.className || "").slice(0, 80);
        r.note = c.reasons.join("；");
        if (addRecord(r)) { add.textContent = "已记"; add.disabled = true; }
      });
      row.appendChild(add);
      recSus.appendChild(row);
    });
    return list;
  }

  function buildRecords() {
    recWin = el("div", "bl-rec");
    recWin.setAttribute("data-biol10n-ui", "1");
    recWin.setAttribute("role", "dialog");
    var hd = el("div", "bl-hd");
    recTitle = el("span", null, "记录");
    hd.appendChild(recTitle);
    hd.appendChild(el("span", "bl-v", hasGM ? "跨站 · 脚本存储" : "本站 · localStorage"));
    var x = el("button", "bl-x", "\u00d7");
    x.type = "button";
    x.title = "关闭";
    x.addEventListener("click", function () { toggleRecords(false); });
    hd.appendChild(x);
    recWin.appendChild(hd);

    var filt = el("div", "bl-rec-filter");
    recHostBtn = el("button", "bl-rec-fbtn bl-on", "本站");
    recHostBtn.type = "button";
    recHostBtn.addEventListener("click", function () { recFilter = "host"; renderRecords(); });
    filt.appendChild(recHostBtn);
    recAllBtn = el("button", "bl-rec-fbtn", "全部");
    recAllBtn.type = "button";
    recAllBtn.addEventListener("click", function () { recFilter = "all"; renderRecords(); });
    filt.appendChild(recAllBtn);
    recWin.appendChild(filt);

    recList = el("div", "bl-rec-list");
    recWin.appendChild(recList);
    recSus = el("div", "bl-rec-sus");
    recWin.appendChild(recSus);

    var ft = el("div", "bl-rec-ft");
    recFbBtn = el("button", "bl-btn bl-primary", "一键反馈");
    recFbBtn.type = "button";
    recFbBtn.title = "把当前列表的记录提交到 BioL10n 反馈服务（仅在点击时联网）";
    recFbBtn.addEventListener("click", function () { submitFeedback(recFbBtn); });
    ft.appendChild(recFbBtn);
    var md = el("button", "bl-btn", "复制 Markdown");
    md.type = "button";
    md.addEventListener("click", function () { exportMarkdown(); });
    ft.appendChild(md);
    var tsv = el("button", "bl-btn", "复制 TSV");
    tsv.type = "button";
    tsv.addEventListener("click", function () { exportTSV(); });
    ft.appendChild(tsv);
    var js = el("button", "bl-btn", "下载 JSON");
    js.type = "button";
    js.addEventListener("click", function () { downloadJSON(); });
    ft.appendChild(js);
    var imp = el("button", "bl-btn", "导入 JSON");
    imp.type = "button";
    imp.title = "合并另一个浏览器导出的记录，不覆盖现有记录";
    imp.addEventListener("click", function () { fileInput.click(); });
    ft.appendChild(imp);
    var legacy = el("button", "bl-btn", "导入旧记录");
    legacy.type = "button";
    legacy.title = "把本站旧版的自动漏翻日志与手动漏翻清单并进来；旧键保留";
    legacy.addEventListener("click", function () { importLegacyMisses(false); });
    ft.appendChild(legacy);
    var sus = el("button", "bl-btn", "查可疑译文");
    sus.type = "button";
    sus.title = "只列候选，不自动改；逐条确认后进记录库";
    sus.addEventListener("click", function () { runSuspectScan(); });
    ft.appendChild(sus);
    var clr = el("button", "bl-btn", "清空");
    clr.type = "button";
    var armed = false, armTimer = null;
    clr.addEventListener("click", function () {
      if (!armed) {
        armed = true;
        clr.textContent = "再点一次清空（不可恢复）";
        armTimer = win.setTimeout(function () { armed = false; clr.textContent = "清空"; }, 3000);
        return;
      }
      if (armTimer) win.clearTimeout(armTimer);
      armed = false;
      clr.textContent = "清空";
      clearRecords();
    });
    ft.appendChild(clr);
    var close = el("button", "bl-btn", "关闭");
    close.type = "button";
    close.addEventListener("click", function () { toggleRecords(false); });
    ft.appendChild(close);
    recWin.appendChild(ft);
    var fileInput = doc.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.style.display = "none";
    fileInput.setAttribute("data-biol10n-ui", "1");
    fileInput.addEventListener("change", function () {
      var f = fileInput.files && fileInput.files[0];
      if (!f) return;
      var done = function (txt) { importRecordsJSON(txt, false); fileInput.value = ""; };
      if (win.FileReader) {
        var fr = new win.FileReader();
        fr.onload = function () { done(String(fr.result || "")); };
        fr.onerror = function () { toast("读取文件失败"); fileInput.value = ""; };
        fr.readAsText(f);
      } else if (f.text) {
        f.text().then(done, function () { toast("读取文件失败"); });
      } else {
        toast("浏览器不支持读取本地文件");
      }
    });
    recWin.appendChild(fileInput);
    (doc.body || doc.documentElement).appendChild(recWin);
  }

  function toggleRecords(force) {
    var want = force === undefined ? !recordsOpen : !!force;
    if (!want) {
      recordsOpen = false;
      if (recWin) recWin.style.display = "none";
      return false;
    }
    if (!recWin) buildRecords();
    recordsOpen = true;
    recWin.style.display = "";
    renderRecords();
    refreshState();
    return true;
  }

  function importPageMisses() {
    var list = collectMisses();
    var added = 0;
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      var r = baseRecord();
      r.kind = "miss";
      r.en = String(x.t || "").slice(0, 1000);
      r.zh = "";
      r.sel = "";
      r.head = "";
      r.tag = x.tag || "";
      r.scan = x.at || "";
      if (addRecord(r)) added++;
    }
    toast(list.length ? "本页扫到 " + list.length + " 条，加入/更新 " + added + " 条" : "本页没扫到明显漏翻");
    if (recordsOpen) renderRecords();
    return added;
  }

  // ---------- DOM ----------
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var CSS = [
    "[data-biol10n-ui]{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'PingFang SC','Microsoft YaHei',sans-serif}",
    "[data-biol10n-ui] *{box-sizing:border-box}",
    ".bl-badge{position:fixed;right:14px;bottom:14px;width:32px;height:32px;border-radius:50%;border:1px solid rgba(0,0,0,.15);background:#1a73e8;color:#fff;font-size:14px;line-height:30px;text-align:center;cursor:pointer;z-index:2147483647;box-shadow:0 2px 8px rgba(0,0,0,.25);opacity:.72;transition:opacity .15s,transform .15s;padding:0;user-select:none}",
    ".bl-badge:hover{opacity:1;transform:scale(1.06)}",
    ".bl-badge.bl-off{background:#6b7280}",
    ".bl-panel{position:fixed;right:14px;bottom:54px;width:340px;max-height:72vh;overflow:auto;background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.28);z-index:2147483647;font-size:12px;line-height:1.55;padding:0}",
    ".bl-hd{display:flex;align-items:center;gap:6px;padding:9px 11px;border-bottom:1px solid #eaeef2;font-weight:600;font-size:13px;position:sticky;top:0;background:#fff;border-radius:10px 10px 0 0}",
    ".bl-hd .bl-v{font-weight:400;color:#8c959f;font-size:11px}",
    ".bl-x{margin-left:auto;cursor:pointer;color:#8c959f;font-size:16px;line-height:1;padding:0 2px;background:none;border:0}",
    ".bl-x:hover{color:#1f2328}",
    ".bl-body{padding:9px 11px}",
    ".bl-row{display:flex;gap:6px;margin-bottom:5px}",
    ".bl-k{color:#6e7781;flex:0 0 44px}",
    ".bl-vv{flex:1;min-width:0;word-break:break-all}",
    ".bl-chips{display:flex;flex-wrap:wrap;gap:4px}",
    ".bl-chip{background:#eef4ff;border:1px solid #c9ddff;color:#12408c;border-radius:5px;padding:0 5px;font-size:11px;line-height:17px}",
    ".bl-stats{display:flex;gap:10px;flex-wrap:wrap;margin:6px 0 2px;color:#24292f}",
    ".bl-stats b{font-weight:600}",
    ".bl-sec{border-top:1px solid #eaeef2;margin-top:8px;padding-top:8px}",
    ".bl-title{font-weight:600;margin-bottom:5px;display:flex;align-items:center;gap:6px}",
    ".bl-switch{margin-left:auto;display:inline-flex;align-items:center;gap:5px;font-weight:400;color:#57606a;cursor:pointer}",
    ".bl-hint{color:#8c959f;font-size:11px;margin:2px 0 6px}",
    ".bl-list{max-height:170px;overflow:auto;border:1px solid #eaeef2;border-radius:6px;background:#fafbfc}",
    ".bl-item{padding:4px 6px;border-bottom:1px solid #f0f2f4;cursor:copy;word-break:break-word}",
    ".bl-item:last-child{border-bottom:0}",
    ".bl-item:hover{background:#eef4ff}",
    ".bl-item .bl-p{color:#8c959f;font-size:10px;margin-left:4px}",
    ".bl-empty{padding:10px;color:#8c959f;text-align:center}",
    ".bl-btns{display:flex;gap:6px;margin-top:7px;flex-wrap:wrap}",
    ".bl-btn{border:1px solid #d0d7de;background:#f6f8fa;color:#24292f;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer}",
    ".bl-btn:hover{background:#eef1f4}",
    ".bl-btn.bl-primary{background:#1a73e8;border-color:#1a73e8;color:#fff}",
    ".bl-btn.bl-primary:hover{background:#1667d2}",
    ".bl-ft{color:#8c959f;font-size:10px;padding:6px 11px 8px;border-top:1px solid #eaeef2}",
    ".bl-toast{position:fixed;right:14px;bottom:54px;background:#24292f;color:#fff;border-radius:6px;padding:6px 10px;font-size:11px;z-index:2147483647;opacity:0;transition:opacity .2s}",
    ".bl-pop{position:fixed;width:214px;max-height:66vh;overflow:auto;background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.28);z-index:2147483647;font-size:12px;line-height:1.5;padding:8px}",
    ".bl-pop-mini{display:flex;gap:5px;margin-top:8px}",
    ".bl-pop-sbtn{flex:1;border:1px solid #d0d7de;background:#f6f8fa;color:#24292f;border-radius:6px;padding:5px 2px;font-size:11.5px;cursor:pointer;white-space:nowrap}",
    ".bl-pop-sbtn:hover{background:#eef1f4}",
    ".bl-card{position:fixed;z-index:2147483647;width:520px;max-width:90vw;max-height:56vh;overflow:auto;background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.3);font-size:12.5px;line-height:1.6;padding:10px 12px}",
    ".bl-card-hd{display:flex;align-items:center;gap:8px;color:#6e7781;font-size:11px;margin-bottom:5px}",
    ".bl-card-bd{white-space:pre-wrap;word-break:break-word;margin-bottom:8px;max-height:38vh;overflow:auto}",
    ".bl-card-x{margin-left:auto;border:0;background:none;color:#8c959f;font-size:16px;line-height:1;cursor:pointer;padding:0 2px}",
    ".bl-card-x:hover{color:#1f2328}",
    ".bl-dual{display:block;margin-top:3px;padding-left:7px;border-left:2px solid #c9d6e2;color:#6e7781;font-size:.86em;line-height:1.5;white-space:pre-wrap;word-break:break-word}",
    ".bl-hit{outline:2px solid #f59f00 !important;outline-offset:2px;background:#fff4d6 !important;border-radius:3px}",
    ".bl-hit-cur{outline-color:#f76707 !important;background:#ffd8a8 !important}",
    ".bl-find{display:flex;gap:5px;align-items:center;margin-top:8px}",
    ".bl-find input{flex:1;min-width:0;border:1px solid #d0d7de;border-radius:6px;padding:4px 6px;font-size:11.5px;color:#24292f;background:#fff}",
    ".bl-find button{border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;padding:4px 6px;font-size:11.5px;cursor:pointer;color:#24292f;white-space:nowrap}",
    ".bl-find button:hover{background:#eef1f4}",
    ".bl-find-hint{color:#8c959f;font-size:10.5px;margin:4px 0 0}",
    ".bl-sel{position:fixed;z-index:2147483647;max-width:320px;background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.22);padding:7px 9px;font-size:12px;line-height:1.5;cursor:copy}",
    ".bl-sel b{font-weight:600}",
    ".bl-sel .bl-sel-k{color:#8c959f;font-size:10.5px}",
    ".bl-sel-acts{display:flex;gap:5px;margin-top:6px}",
    ".bl-sel-act{border:1px solid #d0d7de;background:#f6f8fa;color:#24292f;border-radius:5px;padding:2px 8px;font-size:11px;cursor:pointer}",
    ".bl-sel-act:hover{background:#eef1f4}",
    ".bl-sel-act:disabled{opacity:.55;cursor:default}",
    ".bl-pop-hd{display:flex;align-items:center;gap:6px;color:#6e7781;font-size:11px;margin:0 0 6px 2px}",
    ".bl-pop-btn{display:block;width:100%;border:1px solid #1a73e8;background:#1a73e8;color:#fff;border-radius:7px;padding:7px 8px;font-size:12.5px;font-weight:600;cursor:pointer;text-align:center}",
    ".bl-pop-btn:hover{background:#1667d2}",
    ".bl-pop-btn.bl-off{background:#f6f8fa;border-color:#d0d7de;color:#24292f}",
    ".bl-pop-row{display:flex;align-items:center;gap:7px;margin-top:6px;padding:3px 2px;cursor:pointer;color:#24292f;border-radius:5px}",
    ".bl-pop-row:hover{background:#f0f4f9}",
    ".bl-pop-row input{margin:0;flex:0 0 auto}",
    ".bl-pop-row span{flex:1;min-width:0}",
    ".bl-pop-sep{border-top:1px solid #eaeef2;margin:7px 0 0}",
    ".bl-pop-more{border:0;background:none;color:#1a73e8;font-size:11.5px;cursor:pointer;padding:6px 2px 0;display:block;width:100%;text-align:left}",
    ".bl-pop-more:hover{text-decoration:underline}",
    ".bl-pop-btn.bl-markbtn{background:#f59f00;border-color:#f59f00;margin-top:6px}",
    ".bl-pop-btn.bl-markbtn:hover{background:#e08e00}",
    ".bl-badge.bl-mark{background:#f59f00;opacity:1}",
    ".bl-markbox{position:fixed;border:2px solid #f59f00;background:rgba(245,159,0,.12);border-radius:3px;pointer-events:none;z-index:2147483646;display:none}",
    ".bl-markhint{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);background:#1f2328;color:#fff;font-size:12px;line-height:1.4;padding:7px 12px;border-radius:16px;z-index:2147483647;box-shadow:0 2px 10px rgba(0,0,0,.3);pointer-events:none;display:none;max-width:calc(100vw - 28px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    "html.bl-marking,html.bl-marking *{cursor:crosshair!important}",
    ".bl-toast-act{margin-left:8px;border:0;background:rgba(255,255,255,.18);color:#fff;border-radius:4px;padding:1px 7px;font-size:11px;cursor:pointer}",
    ".bl-rec{position:fixed;left:14px;bottom:54px;width:560px;max-width:calc(100vw - 28px);max-height:76vh;overflow:auto;background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.28);z-index:2147483647;font-size:12px;line-height:1.55;padding:0}",
    ".bl-rec-list{padding:8px 11px;display:flex;flex-direction:column;gap:6px}",
    ".bl-rec-row{border:1px solid #eaeef2;border-radius:7px;padding:6px 8px;cursor:pointer}",
    ".bl-rec-row:hover{background:#f6f8fa}",
    ".bl-rec-top{display:flex;align-items:center;gap:6px;margin-bottom:2px}",
    ".bl-rec-kind{font-size:10.5px;padding:1px 6px;border-radius:9px;background:#e8f0fe;color:#1a73e8;white-space:nowrap}",
    ".bl-rec-kind.bl-k-bad{background:#fff4e5;color:#b26a00}",
    ".bl-rec-kind.bl-k-attr{background:#e6f4ea;color:#137333}",
    ".bl-rec-time{color:#8c959f;font-size:10.5px;white-space:nowrap}",
    ".bl-rec-host{color:#8c959f;font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}",
    ".bl-rec-del{margin-left:auto;border:0;background:none;color:#8c959f;cursor:pointer;font-size:15px;line-height:1;padding:0 2px}",
    ".bl-rec-del:hover{color:#cf222e}",
    ".bl-rec-en{word-break:break-word}",
    ".bl-rec-zh{color:#57606a;word-break:break-word;margin-top:1px}",
    ".bl-rec-meta{color:#8c959f;font-size:10.5px;margin-top:2px;word-break:break-all}",
    ".bl-rec-note{display:flex;align-items:center;gap:4px;margin-top:5px;color:#57606a}",
    ".bl-rec-note b{color:#1f2328;font-weight:600}",
    ".bl-rec-note-inp{flex:1;min-width:0;border:1px solid #d0d7de;border-radius:5px;padding:2px 6px;font-size:11px;color:#24292f;background:#fff}",
    ".bl-rec-detail{border-top:1px dashed #d0d7de;margin-top:5px;padding-top:5px;color:#57606a;font-size:11px;word-break:break-all}",
    ".bl-rec-detail b{color:#1f2328;font-weight:600}",
    ".bl-rec-act{border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;border-radius:5px;padding:2px 7px;font-size:11px;cursor:pointer;margin:5px 6px 0 0}",
    ".bl-rec-act:hover{background:#eaeef2}",
    ".bl-rec-empty{color:#8c959f;text-align:center;padding:18px 8px;font-size:11.5px}",
    ".bl-rec-filter{display:flex;gap:6px;padding:8px 11px 0}",
    ".bl-rec-fbtn{border:1px solid #d0d7de;background:#fff;color:#57606a;border-radius:12px;padding:2px 10px;font-size:11px;cursor:pointer}",
    ".bl-rec-fbtn.bl-on{background:#1a73e8;border-color:#1a73e8;color:#fff}",
    ".bl-rec-ft{display:flex;flex-wrap:wrap;gap:6px;padding:8px 11px;border-top:1px solid #eaeef2;position:sticky;bottom:0;background:#fff}",
    "@media (prefers-color-scheme:dark){.bl-rec{background:#161b22;color:#e6edf3;border-color:#30363d}.bl-rec-row{border-color:#30363d}.bl-rec-row:hover{background:#21262d}.bl-rec-fbtn{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-rec-fbtn.bl-on{background:#1a73e8;border-color:#1a73e8;color:#fff}.bl-rec-ft{background:#161b22;border-color:#30363d}.bl-rec-detail{border-color:#30363d;color:#8b949e}.bl-rec-detail b{color:#e6edf3}.bl-rec-zh{color:#8b949e}.bl-rec-act{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-rec-act:hover{background:#30363d}.bl-rec-note{color:#8b949e}.bl-rec-note b{color:#e6edf3}.bl-rec-note-inp{background:#0d1117;color:#e6edf3;border-color:#30363d}}",
    "@media (prefers-color-scheme:dark){.bl-card{background:#161b22;color:#e6edf3;border-color:#30363d}.bl-card-x:hover{color:#e6edf3}.bl-pop-sbtn{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-pop-sbtn:hover{background:#30363d}.bl-sel{background:#161b22;color:#e6edf3;border-color:#30363d}.bl-sel-act{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-sel-act:hover{background:#30363d}.bl-find input{background:#0d1117;color:#e6edf3;border-color:#30363d}.bl-find button{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-dual{border-color:#30363d;color:#8b949e}}",
    ".bl-orig{position:fixed;z-index:2147483647;max-width:480px;background:#24292f;color:#fff;border-radius:6px;padding:6px 9px;font-size:12px;line-height:1.5;box-shadow:0 4px 14px rgba(0,0,0,.3);pointer-events:none;white-space:pre-wrap;word-break:break-word}",
    ".bl-orig[hidden]{display:none}",
    "@media (prefers-color-scheme:dark){.bl-pop{background:#161b22;color:#e6edf3;border-color:#30363d}.bl-pop-hd{color:#8b949e}.bl-pop-row:hover{background:#21262d}.bl-pop-sep{border-color:#30363d}.bl-pop-btn.bl-off{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-orig{background:#e6edf3;color:#0d1117}}",
    "@media (prefers-color-scheme:dark){.bl-panel{background:#161b22;color:#e6edf3;border-color:#30363d}.bl-hd{background:#161b22;border-color:#30363d}.bl-x:hover{color:#e6edf3}.bl-chip{background:#12233d;border-color:#1f4b85;color:#9ecbff}.bl-list{background:#0d1117;border-color:#30363d}.bl-item{border-color:#21262d}.bl-item:hover{background:#12233d}.bl-btn{background:#21262d;border-color:#30363d;color:#e6edf3}.bl-sec,.bl-ft{border-color:#30363d}}"
  ].join("");

  function injectCSS() {
    if (doc.getElementById("biol10n-ui-css")) return;
    var st = doc.createElement("style");
    st.id = "biol10n-ui-css";
    st.setAttribute("data-biol10n-ui", "1");
    st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }

  function placeBadge() {
    if (!badge) return;
    if (settings.pos) {
      badge.style.left = Math.max(0, Math.min(win.innerWidth - 36, settings.pos.x)) + "px";
      badge.style.top = Math.max(0, Math.min(win.innerHeight - 36, settings.pos.y)) + "px";
      badge.style.right = "auto";
      badge.style.bottom = "auto";
    } else {
      badge.style.left = "";
      badge.style.top = "";
      badge.style.right = "14px";
      badge.style.bottom = "14px";
    }
  }

  function makeBadge() {
    badge = el("button", "bl-badge", "中");
    badge.type = "button";
    badge.setAttribute("data-biol10n-ui", "1");
    badge.setAttribute("aria-label", "BioL10n 快捷菜单（拖动可移动）");
    placeBadge();

    // 单击=快捷菜单；双击=立即中英切换；按住拖动=挪位置（移动超过 4px 就不算点击）
    var drag = null;
    badge.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      var r = badge.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
      try { badge.setPointerCapture(e.pointerId); } catch (err) {}
    });
    badge.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      drag.moved = true;
      settings.pos = { x: drag.left + dx, y: drag.top + dy };
      placeBadge();
      if (pop && pop) positionPop();
    });
    badge.addEventListener("pointerup", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var moved = drag.moved;
      drag = null;
      try { badge.releasePointerCapture(e.pointerId); } catch (err) {}
      if (moved) {
        if (settings.pos) {
          settings.pos = {
            x: Math.max(0, Math.min(win.innerWidth - 36, settings.pos.x)),
            y: Math.max(0, Math.min(win.innerHeight - 36, settings.pos.y))
          };
          placeBadge();
        }
        bioL10nSaveSettings(settings);
        return;
      }
      toggleQuick();
    });
    badge.addEventListener("dblclick", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (pop) toggleQuick(false);
      toggleLanguage();
    });
    (doc.body || doc.documentElement).appendChild(badge);
  }

  // ---------- 快捷菜单（悬浮球单击） ----------
  var pop = null;
  var popOpen = false;

  function positionPop() {
    if (!pop || !badge) return;
    var r = badge.getBoundingClientRect();
    var w = 208;
    var left = Math.min(Math.max(6, r.left + r.width / 2 - w / 2), win.innerWidth - w - 6);
    var top = r.top - (pop.offsetHeight || 170) - 8;
    if (top < 6) top = Math.min(win.innerHeight - (pop.offsetHeight || 170) - 6, r.bottom + 8);
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  }

  function langOn() {
    return !(engine && engine.stats && engine.stats.enabled === false);
  }

  function toggleLanguage() {
    if (!engine) { toast("页面还在初始化，稍后再试"); return; }
    if (langOn()) { engine.disable(); removeDual(); } else { engine.enable(); if (settings.dual) applyDual(); }
    refreshState();
    toast(langOn() ? "已切回中文" : "已切回原文");
  }

  function hostPaused() {
    var h = win.location.hostname || "";
    return (settings.paused || []).indexOf(h) >= 0;
  }

  function setPaused(on) {
    var h = win.location.hostname || "";
    settings.paused = (settings.paused || []).filter(function (x) { return x !== h; });
    if (on) settings.paused.push(h);
    bioL10nSaveSettings(settings);
    if (!engine) return;
    if (on && langOn()) engine.disable();
    if (!on && !langOn()) engine.enable();
    refreshState();
    toast(on ? "本站已记住：默认显示原文" : "本站已恢复：默认显示中文");
  }

  function buildPop() {
    pop = el("div", "bl-pop");
    pop.setAttribute("data-biol10n-ui", "1");
    pop.setAttribute("role", "menu");

    var hd = el("div", "bl-pop-hd");
    hd.appendChild(el("span", null, "BioL10n 快捷菜单"));
    pop.appendChild(hd);

    nodes.langBtn = el("button", "bl-pop-btn", "切回原文");
    nodes.langBtn.type = "button";
    nodes.langBtn.addEventListener("click", function (e) { e.stopPropagation(); toggleLanguage(); });
    pop.appendChild(nodes.langBtn);

    nodes.markBtn = el("button", "bl-pop-btn bl-markbtn", "标记漏翻（0）");
    nodes.markBtn.type = "button";
    nodes.markBtn.title = "进入标记模式：点网页上的段落、控件即记一条（Alt+Shift+M）";
    nodes.markBtn.addEventListener("click", function (e) { e.stopPropagation(); toggleQuick(false); toggleMark(true); });
    pop.appendChild(nodes.markBtn);

    nodes.contrast = popRow("对照模式（悬停看原文）", function (box) {
      settings.contrast = box.checked;
      bioL10nSaveSettings(settings);
      applyContrast();
    });
    pop.appendChild(nodes.contrast.row);

    nodes.pauseRow = popRow("本站暂停（记住）", function (box) { setPaused(box.checked); });
    pop.appendChild(nodes.pauseRow.row);

    nodes.dualRow = popRow("双语对照（中文下显示原文）", function (box) {
      settings.dual = box.checked;
      bioL10nSaveSettings(settings);
      if (box.checked) { var n = applyDual(); toast(n ? "已在 " + n + " 段下方显示原文" : "本页没有可对照的段落"); }
      else { removeDual(); toast("已关闭双语对照"); }
    });
    pop.appendChild(nodes.dualRow.row);

    nodes.scrollRow = popRow("记住阅读位置", function (box) {
      settings.scrollMem = box.checked;
      bioL10nSaveSettings(settings);
      toast(box.checked ? "下次打开同一页会回到上次位置" : "已关闭阅读位置记忆");
    });
    pop.appendChild(nodes.scrollRow.row);

    nodes.paraRow = popRow("段落看原文（按住 Alt 点击）", function (box) {
      settings.paraOrig = box.checked;
      bioL10nSaveSettings(settings);
      toast(box.checked ? "按住 Alt 点任意段落即可看原文" : "已关闭段落看原文");
    });
    pop.appendChild(nodes.paraRow.row);

    var mini = el("div", "bl-pop-mini");
    var cZh = el("button", "bl-pop-sbtn", "复制中文");
    cZh.type = "button";
    cZh.title = "复制当前选区；没选区就复制整页中文";
    cZh.addEventListener("click", function (e) { e.stopPropagation(); copyKind("zh"); });
    mini.appendChild(cZh);
    var cEn = el("button", "bl-pop-sbtn", "复制原文");
    cEn.type = "button";
    cEn.title = "复制当前选区；没选区就复制整页英文原文";
    cEn.addEventListener("click", function (e) { e.stopPropagation(); copyKind("en"); });
    mini.appendChild(cEn);
    var cMiss = el("button", "bl-pop-sbtn", "收集漏翻");
    cMiss.type = "button";
    cMiss.title = "扫出本页仍是英文的短句，存到本机并复制，攒够一批可并进词库";
    cMiss.addEventListener("click", function (e) { e.stopPropagation(); reportMisses(); });
    mini.appendChild(cMiss);
    pop.appendChild(mini);

    nodes.recBtn = el("button", "bl-pop-more", "漏翻记录（0）…");
    nodes.recBtn.type = "button";
    nodes.recBtn.addEventListener("click", function (e) { e.stopPropagation(); toggleQuick(false); toggleRecords(true); });
    pop.appendChild(nodes.recBtn);

    pop.appendChild(el("div", "bl-pop-sep"));

    var findBox = el("div", "bl-find");
    findInput = doc.createElement("input");
    findInput.type = "search";
    findInput.placeholder = "教程里的英文名，如 Submit";
    findInput.setAttribute("data-biol10n-ui", "1");
    findInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); runFind(); }
    });
    findBox.appendChild(findInput);
    var goBtn = el("button", null, "定位");
    goBtn.type = "button";
    goBtn.addEventListener("click", function (e) { e.stopPropagation(); runFind(); });
    findBox.appendChild(goBtn);
    var nextBtn = el("button", null, "下一个");
    nextBtn.type = "button";
    nextBtn.addEventListener("click", function (e) { e.stopPropagation(); nextHit(); });
    findBox.appendChild(nextBtn);
    pop.appendChild(findBox);
    findHint = el("div", "bl-find-hint", "输入原文里的英文名，页面上对应控件会高亮并滚到视野内");
    pop.appendChild(findHint);

    pop.appendChild(el("div", "bl-pop-sep"));
    var more = el("button", "bl-pop-more", "更多设置与漏翻记录…");
    more.type = "button";
    more.addEventListener("click", function (e) {
      e.stopPropagation();
      toggleQuick(false);
      togglePanel(true);
    });
    pop.appendChild(more);

    pop.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
    (doc.body || doc.documentElement).appendChild(pop);
    applyContrast();
    refreshState();
  }

  function popRow(label, onChange) {
    var row = el("label", "bl-pop-row");
    var box = doc.createElement("input");
    box.type = "checkbox";
    box.addEventListener("change", function () { onChange(box); });
    row.appendChild(box);
    row.appendChild(el("span", null, label));
    return { row: row, box: box };
  }

  function toggleQuick(force) {
    var want = force === undefined ? !popOpen : !!force;
    if (want && !pop) buildPop();
    if (!pop) return;
    popOpen = want;
    pop.style.display = want ? "" : "none";
    if (want) {
      refreshState();
      positionPop();
    }
  }

  function refreshState() {
    var on = langOn();
    var n = recordCount();
    if (badge) {
      badge.className = "bl-badge" + (markOn ? " bl-mark" : "") + (on ? "" : " bl-off");
      badge.textContent = markOn ? "标" : (on ? "中" : "英");
      badge.title = "BioL10n 快捷菜单 · 已记录 " + n + " 条 · Alt+Shift+M 标记漏翻";
    }
    if (nodes.markBtn) nodes.markBtn.textContent = (markOn ? "退出标记（" : "标记漏翻（") + n + "）";
    if (nodes.markBtn2) nodes.markBtn2.textContent = (markOn ? "退出标记" : "标记漏翻");
    if (nodes.recBtn) nodes.recBtn.textContent = "漏翻记录（" + n + "）…";
    if (nodes.recBtn2) nodes.recBtn2.textContent = "记录列表（" + n + "）";
    if (nodes.langBtn) {
      nodes.langBtn.textContent = on ? "切回原文" : "显示中文";
      nodes.langBtn.className = "bl-pop-btn" + (on ? "" : " bl-off");
    }
    if (nodes.contrast && nodes.contrast.box) nodes.contrast.box.checked = !!settings.contrast;
    if (nodes.pauseRow && nodes.pauseRow.box) nodes.pauseRow.box.checked = hostPaused();
    if (nodes.paraRow && nodes.paraRow.box) nodes.paraRow.box.checked = settings.paraOrig !== false;
    if (nodes.dualRow && nodes.dualRow.box) nodes.dualRow.box.checked = !!settings.dual;
    if (nodes.scrollRow && nodes.scrollRow.box) nodes.scrollRow.box.checked = settings.scrollMem !== false;
    updateTitle();
  }

  // ---------- 对照模式：悬停看英文原文 ----------
  var origTip = null;
  var contrastBound = false;

  function showOrig(x, y, text) {
    if (!origTip) {
      origTip = el("div", "bl-orig");
      origTip.setAttribute("data-biol10n-ui", "1");
      origTip.hidden = true;
      (doc.body || doc.documentElement).appendChild(origTip);
    }
    origTip.textContent = text;
    origTip.hidden = false;
    var w = origTip.offsetWidth, h = origTip.offsetHeight;
    origTip.style.left = Math.max(6, Math.min(win.innerWidth - w - 6, x - w / 2)) + "px";
    origTip.style.top = (y - h - 12 < 6 ? y + 18 : y - h - 12) + "px";
  }

  function hideOrig() {
    if (origTip) origTip.hidden = true;
  }

  function onHover(e) {
    if (!settings.contrast || !engine) return;
    var el0 = e.target;
    for (var i = 0; i < 4 && el0; i++) {
      try {
        if (el0.getAttribute && el0.getAttribute("data-biol10n-ui")) return;
        var orig = engine.originalText(el0);
        var now = (el0.textContent || "").replace(/\s+/g, " ").trim();
        if (orig && orig !== now && /[A-Za-z]/.test(orig)) {
          showOrig(e.clientX, e.clientY, orig.length > 600 ? orig.slice(0, 600) + "…" : orig);
          return;
        }
      } catch (err) {}
      el0 = el0.parentElement;
    }
    hideOrig();
  }

  function applyContrast() {
    if (settings.contrast && !contrastBound) {
      doc.addEventListener("mousemove", onHover, true);
      contrastBound = true;
    } else if (!settings.contrast && contrastBound) {
      doc.removeEventListener("mousemove", onHover, true);
      contrastBound = false;
      hideOrig();
    }
  }

  function statLine() {
    var s = (engine && engine.stats) || {};
    return { nodes: s.nodes || 0, exact: s.hitExact || 0, rule: s.hitRule || 0, attrs: s.attrs || 0, attrHit: s.attrHit || 0, titleHit: s.titleHit || 0, paras: s.paras || 0, tpl: s.tpl || 0, inline: s.inline || 0, miss: s.miss || 0 };
  }

  function buildPanel() {
    panel = el("div", "bl-panel");
    panel.setAttribute("data-biol10n-ui", "1");
    panel.setAttribute("role", "dialog");

    var hd = el("div", "bl-hd");
    hd.appendChild(el("span", null, "BioL10n 汉化设置"));
    hd.appendChild(el("span", "bl-v", version ? "v" + version : ""));
    var x = el("button", "bl-x", "\u00d7");
    x.type = "button";
    x.title = "关闭";
    x.addEventListener("click", function () { togglePanel(false); });
    hd.appendChild(x);
    panel.appendChild(hd);

    var body = el("div", "bl-body");

    var rowSite = el("div", "bl-row");
    rowSite.appendChild(el("span", "bl-k", "站点"));
    nodes.site = el("span", "bl-vv");
    rowSite.appendChild(nodes.site);
    body.appendChild(rowSite);

    var rowDict = el("div", "bl-row");
    rowDict.appendChild(el("span", "bl-k", "词库"));
    nodes.dict = el("span", "bl-vv");
    rowDict.appendChild(nodes.dict);
    body.appendChild(rowDict);

    nodes.stats = el("div", "bl-stats");
    body.appendChild(nodes.stats);

    var secRec = el("div", "bl-sec");
    var tRec = el("div", "bl-title");
    tRec.appendChild(el("span", null, "漏翻与误翻记录"));
    tRec.appendChild(el("span", "bl-v", hasGM ? "跨站保存" : "仅本站"));
    secRec.appendChild(tRec);
    secRec.appendChild(el("div", "bl-hint", "点「标记漏翻」后点网页段落/控件即可记一条；记录默认只存本机，点「一键反馈」才上传，也可复制成 issue 或下载 JSON。"));
    var bRec = el("div", "bl-btns");
    nodes.markBtn2 = el("button", "bl-btn", "标记漏翻");
    nodes.markBtn2.type = "button";
    nodes.markBtn2.addEventListener("click", function () { togglePanel(false); toggleMark(true); });
    bRec.appendChild(nodes.markBtn2);
    nodes.recBtn2 = el("button", "bl-btn", "记录列表");
    nodes.recBtn2.type = "button";
    nodes.recBtn2.addEventListener("click", function () { toggleRecords(true); });
    bRec.appendChild(nodes.recBtn2);
    var scanBtn = el("button", "bl-btn", "扫本页加入");
    scanBtn.type = "button";
    scanBtn.addEventListener("click", function () { importPageMisses(); });
    bRec.appendChild(scanBtn);
    secRec.appendChild(bRec);
    body.appendChild(secRec);

    var sec = el("div", "bl-sec");
    var title = el("div", "bl-title");
    title.appendChild(el("span", null, "未翻译文本"));
    var lab = el("label", "bl-switch");
    nodes.logInput = doc.createElement("input");
    nodes.logInput.type = "checkbox";
    nodes.logInput.checked = !!settings.log;
    nodes.logInput.addEventListener("change", function () {
      settings.log = nodes.logInput.checked;
      bioL10nSaveSettings(settings);
      updateTitle();
      refresh();
    });
    lab.appendChild(nodes.logInput);
    lab.appendChild(el("span", null, "记录"));
    title.appendChild(lab);
    sec.appendChild(title);
    sec.appendChild(el("div", "bl-hint", "开启后只在本机记录本页没被词库命中的文字，用于补词库；默认关闭。"));

    nodes.list = el("div", "bl-list");
    sec.appendChild(nodes.list);

    var btns = el("div", "bl-btns");
    nodes.copyBtn = el("button", "bl-btn", "复制全部");
    nodes.copyBtn.type = "button";
    nodes.copyBtn.addEventListener("click", copyAll);
    nodes.clearBtn = el("button", "bl-btn", "清空");
    nodes.clearBtn.type = "button";
    nodes.clearBtn.addEventListener("click", function () {
      entries = [];
      try { win.localStorage.removeItem(logKey); } catch (e) {}
      dirty = true;
      refresh();
    });
    btns.appendChild(nodes.copyBtn);
    btns.appendChild(nodes.clearBtn);
    sec.appendChild(btns);
    body.appendChild(sec);

    var sec2 = el("div", "bl-sec");
    var btns2 = el("div", "bl-btns");
    nodes.pauseBtn = el("button", "bl-btn", "暂停本页汉化");
    nodes.pauseBtn.type = "button";
    nodes.pauseBtn.addEventListener("click", function () {
      if (!engine) return;
      var on = !(engine.stats && engine.stats.enabled === false);
      if (on) engine.disable(); else engine.enable();
      updateTitle();
      refresh();
    });
    btns2.appendChild(nodes.pauseBtn);
    var hide = el("button", "bl-btn", "隐藏悬浮按钮");
    hide.type = "button";
    hide.addEventListener("click", function () {
      settings.badge = false;
      bioL10nSaveSettings(settings);
      if (badge) badge.style.display = "none";
      togglePanel(false);
      toast("已隐藏，按 Alt+Shift+B 可重新显示");
    });
    btns2.appendChild(hide);
    sec2.appendChild(btns2);
    body.appendChild(sec2);

    panel.appendChild(body);
    var ft = el("div", "bl-ft", "快捷键 Alt+Shift+L 中英切换 · 默认离线，仅「一键反馈」时上传");
    panel.appendChild(ft);
    (doc.body || doc.documentElement).appendChild(panel);
  }

  function toast(msg) {
    var t = el("div", "bl-toast", msg);
    t.setAttribute("data-biol10n-ui", "1");
    (doc.body || doc.documentElement).appendChild(t);
    if (typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(function () { t.style.opacity = "1"; });
    else t.style.opacity = "1";
    win.setTimeout(function () {
      t.style.opacity = "0";
      win.setTimeout(function () { t.remove(); }, 250);
    }, 1600);
  }

  function copyAll() {
    var payload = entries.map(function (e) { return e.t + (e.p && e.p !== "/" ? "\t" + e.p : ""); }).join("\n");
    if (!payload) { toast("还没有记录"); return; }
    var done = function () { toast("已复制 " + entries.length + " 条"); };
    var fail = function () { toast("复制失败，请手动选中"); };
    if (win.navigator && win.navigator.clipboard && win.navigator && win.navigator.clipboard.writeText) {
      win.navigator && win.navigator.clipboard.writeText(payload).then(done, function () { legacyCopy(payload) ? done() : fail(); });
    } else {
      legacyCopy(payload) ? done() : fail();
    }
  }
  function legacyCopy(text) {
    try {
      var ta = doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("data-biol10n-ui", "1");
      ta.style.cssText = "position:fixed;left:-9999px;top:0";
      doc.body.appendChild(ta);
      ta.select();
      var ok = doc.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }


  // ---------- 复制正文 / 收集漏翻 / 段落看原文（0.11.2） ----------
  var PAGE_SKIP = "script,style,noscript,template,svg,textarea,[data-biol10n-ui]";

  // ---------- 中英互查（选中即查 / 英文名定位 共用） ----------
  var revIndex = null;

  function normTerm(s) { return String(s || "").replace(/\s+/g, " ").trim(); }

  function lookupPair(term) {
    var t = normTerm(term);
    if (!t) return null;
    if (dict && Object.prototype.hasOwnProperty.call(dict, t)) return { en: t, zh: dict[t] };
    if (!revIndex) {
      revIndex = new Map();
      var ks = Object.keys(dict || {});
      for (var i = 0; i < ks.length; i++) {
        var v = dict[ks[i]];
        if (v && !revIndex.has(v)) revIndex.set(v, ks[i]);
      }
    }
    var en = revIndex.get(t);
    if (en) return { en: en, zh: t };
    // 选中的往往只是长句/长标签里的一段（如「数据提交」之于「数据提交门户」），
    // 精确匹配不到时退回包含匹配，优先取最短的那条词条。
    var best = null;
    var ks2 = Object.keys(dict || {});
    for (var j = 0; j < ks2.length; j++) {
      var k = ks2[j], v2 = dict[k];
      if (!v2) continue;
      if (v2.indexOf(t) >= 0 || k.toLowerCase().indexOf(t.toLowerCase()) >= 0) {
        if (!best || k.length < best.en.length) best = { en: k, zh: v2 };
      }
    }
    return best;
  }

  function visibleText() {
    var body = doc.body;
    if (!body) return "";
    var w = doc.createTreeWalker(body, 4, null, false), n, parts = [];
    while ((n = w.nextNode())) {
      var p = n.parentElement;
      if (p && p.closest && p.closest(PAGE_SKIP)) continue;
      parts.push(String(n.nodeValue || ""));
    }
    return parts.join("").replace(/[ \t\u00a0]+/g, " ").replace(/[ \t]*\n[ \t]*/g, "\n").trim();
  }

  /** 有选区就复制选区；否则整页（英文走引擎的原文拼装，不需要关脚本刷新）。 */
  function pickText(kind) {
    var sel = "";
    try { sel = String(win.getSelection ? win.getSelection().toString() : ""); } catch (e) {}
    if (sel && /\S/.test(sel)) return sel.trim();
    if (kind === "en" && engine && typeof engine.englishText === "function") {
      try {
        var t = engine.englishText();
        if (t) return t;
      } catch (e) {}
    }
    return visibleText();
  }

  function copyPayload(payload, okMsg) {
    if (!payload) { toast("没有可复制的内容"); return false; }
    // 页面没焦点时 navigator.clipboard.writeText 可能一直 pending（不 resolve 也不 reject），
    // 用户点了按钮却看不到任何反馈；900ms 后换 execCommand 兜底，保证一定有提示。
    var settled = false;
    var done = function () { if (settled) return; settled = true; toast(okMsg || "已复制"); };
    var fail = function () { if (settled) return; settled = true; toast("复制失败，请手动选中"); };
    var fallback = function () { if (settled) return; legacyCopy(payload) ? done() : fail(); };
    if (win.navigator && win.navigator.clipboard && win.navigator.clipboard.writeText) {
      win.setTimeout(fallback, 900);
      win.navigator.clipboard.writeText(payload).then(done, fallback);
    } else {
      fallback();
    }
    return true;
  }

  function copyKind(kind) {
    var t = pickText(kind);
    if (!t) { toast("这一页没有可复制的文字"); return ""; }
    copyPayload(t, (kind === "en" ? "已复制原文" : "已复制中文") + " " + t.length + " 字");
    return t;
  }

  var MISS_KEY = "biol10n:misses";

  function looksUntranslated(t) {
    if (!t || t.length < 3 || t.length > 90) return false;
    if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(t)) return false;
    if (/[：，。；！？、（）「」【】《》]/.test(t)) return false;   // 全角标点：已中文化或标识符
    if (!/[A-Za-z]{2}/.test(t)) return false;
    if (/^[\s\dA-Za-z._:/-]+$/.test(t) && !/ /.test(t)) return false;   // 纯编号/ID/文件名
    if (/@|https?:\/\/|www\./i.test(t)) return false;                  // 邮箱/URL
    return true;
  }

  /**
   * 站级噪音名单：流程名/工具名/品牌这类「本来就不翻」的词，不进漏翻清单。
   * 普通条目按子串匹配（大小写不敏感）；"re:" 开头的条目当正则用，作者自己加 ^ $ 决定整串还是前缀，
   * 用来覆盖登录号、基因组坐标、测序平台名这类成百上千的取值（枚举不完，但形状固定）。
   */
  var noiseRules = null;
  /** 名单只解析一次：blast 这类站点的正则条目有一千多字符，逐条 new RegExp 太贵。 */
  function noiseRuleSet() {
    if (noiseRules) return noiseRules;
    noiseRules = [];
    for (var i = 0; i < missNoise.length; i++) {
      var n = String(missNoise[i] || "").trim();
      if (!n) continue;
      var low = n.toLowerCase();
      // re: = 大小写不敏感正则；rec: = 大小写敏感正则（基因符号 A1BG 这类必须区分大小写，
      // 否则 "Search" 也会被 ^[A-Z][A-Z0-9]*$ 吃掉）。
      if (low.slice(0, 4) === "rec:") {
        try { noiseRules.push({ re: new RegExp(n.slice(4)), cs: true }); } catch (e) {}
      } else if (low.slice(0, 3) === "re:") {
        try { noiseRules.push({ re: new RegExp(n.slice(3), "i") }); } catch (e) {}
      } else {
        noiseRules.push({ sub: low });
      }
    }
    return noiseRules;
  }
  function isNoise(t) {
    var rules = noiseRuleSet();
    if (!rules.length) return false;
    var raw = String(t).trim();
    var s = raw.toLowerCase();
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      // rec: 的正则必须拿原串比：先把输入转小写，^[A-Z] 这类模式永远匹配不上
      if (r.re) { if (r.re.test(r.cs ? raw : s)) return true; }
      else if (s.indexOf(r.sub) >= 0) return true;
    }
    return false;
  }

  /** 扫本页仍是英文的短句（跳过代码块、UI 自身与站级噪音名单）；返回去重后的条目。 */
  function collectMisses() {
    var body = doc.body;
    if (!body) return [];
    var SKIP = "script,style,noscript,template,svg,pre,code,kbd,samp,textarea,[data-biol10n-ui]";
    var out = [], seen = Object.create(null);
    var w = doc.createTreeWalker(body, 4, null, false), n;
    while ((n = w.nextNode())) {
      var p = n.parentElement;
      if (!p || (p.closest && p.closest(SKIP))) continue;
      if (siteSkip && p.closest) {
        var skipped = false;
        try { skipped = !!p.closest(siteSkip); } catch (e2) { skipped = false; }
        if (skipped) {
          for (var fi = 0; fi < siteSkipFree.length; fi++) {
            try { if (p.closest(siteSkipFree[fi])) { skipped = false; break; } } catch (e3) {}
          }
        }
        if (skipped) continue;
      }
      var t = String(n.nodeValue || "").replace(/\s+/g, " ").trim();
      if (!looksUntranslated(t) || seen[t] || isNoise(t)) continue;
      try {
        var cs = win.getComputedStyle(p);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;
      } catch (e1) {}
      seen[t] = 1;
      var blk = p.closest("p,li,td,th,dd,dt,div,section,article,h1,h2,h3,h4,h5,h6,label,button,a,figcaption,caption");
      var cls = blk && typeof blk.className === "string" ? blk.className.split(/\s+/)[0] : "";
      out.push({
        t: t,
        host: win.location.hostname || "",
        p: win.location.pathname || "/",
        tag: p.tagName.toLowerCase(),
        at: blk ? blk.tagName.toLowerCase() + (cls ? "." + cls : "") : ""
      });
      if (out.length >= 200) break;
    }
    return out;
  }

  function saveMisses(list) {
    var all = [];
    try {
      var raw = win.localStorage.getItem(MISS_KEY);
      all = raw ? JSON.parse(raw) : [];
    } catch (e) { all = []; }
    if (!Array.isArray(all)) all = [];
    var key = Object.create(null);
    all.forEach(function (x) { if (x && x.t) key[x.host + "\u0001" + x.p + "\u0001" + x.t] = 1; });
    var added = 0;
    list.forEach(function (x) {
      var k = x.host + "\u0001" + x.p + "\u0001" + x.t;
      if (key[k]) return;
      key[k] = 1;
      all.push({ t: x.t, host: x.host, p: x.p, tag: x.tag, at: x.at, ts: Date.now() });
      added++;
    });
    if (all.length > 800) all = all.slice(-800);
    try { win.localStorage.setItem(MISS_KEY, JSON.stringify(all)); } catch (e2) {}
    return { added: added, total: all.length, all: all };
  }

  function reportMisses() {
    var list = collectMisses();
    var res = saveMisses(list);
    var payload = list.map(function (x) { return x.t + "\t" + x.host + x.p.replace(/\/$/, "") + (x.at ? "\t" + x.at : ""); }).join("\n");
    if (!list.length) {
      toast("本页没扫到明显漏翻（累计已记 " + res.total + " 条）");
      return { found: 0, added: 0, total: res.total, list: list };
    }
    copyPayload(payload, "本页 " + list.length + " 条，新记 " + res.added + " 条（累计 " + res.total + "），已复制");
    return { found: list.length, added: res.added, total: res.total, list: list };
  }

  // ---------- 段落看原文：按住 Alt 点段落，弹出英文原文卡片 ----------
  var cardEl = null;

  function hideCard() {
    if (cardEl) { try { cardEl.remove(); } catch (e) {} cardEl = null; }
  }

  function recordCard(blk, en) {
    var now = cleanText(blk && blk.textContent);
    if (!now) return null;
    var r = baseRecord();
    r.kind = "bad";
    r.en = cleanText(en).slice(0, 1000);
    r.zh = now.slice(0, 1000);
    r.sel = cssSelector(blk);
    r.head = nearestHeading(blk);
    r.tag = blk.tagName.toLowerCase();
    r.cls = String(blk.className || "").slice(0, 80);
    r.src = "card";
    return addRecord(r);
  }

  function showCard(text, x, y, blk) {
    hideCard();
    cardEl = el("div", "bl-card");
    cardEl.setAttribute("data-biol10n-ui", "1");
    cardEl.setAttribute("role", "dialog");
    var hd = el("div", "bl-card-hd");
    hd.appendChild(el("span", null, "英文原文"));
    var x2 = el("button", "bl-card-x", "\u00d7");
    x2.type = "button";
    x2.title = "关闭（Esc）";
    x2.addEventListener("click", hideCard);
    hd.appendChild(x2);
    cardEl.appendChild(hd);
    cardEl.appendChild(el("div", "bl-card-bd", text));
    var btns = el("div", "bl-btns");
    var c1 = el("button", "bl-btn", "复制英文");
    c1.type = "button";
    c1.addEventListener("click", function () { copyPayload(text, "已复制英文"); });
    btns.appendChild(c1);
    if (blk) {
      var mk = el("button", "bl-btn", "记误翻");
      mk.type = "button";
      mk.addEventListener("click", function () {
        var rec = recordCard(blk, text);
        if (!rec) { toast("这一页没有可记录的原文"); return; }
        mk.textContent = "已记";
        mk.disabled = true;
        toastAction("已记录误翻，累计 " + recordCount() + " 条", "撤销", function () { removeRecord(rec.id); });
      });
      btns.appendChild(mk);
    }
    cardEl.appendChild(btns);
    (doc.body || doc.documentElement).appendChild(cardEl);
    var w = cardEl.offsetWidth || 360, h = cardEl.offsetHeight || 200;
    var left = Math.max(6, Math.min(win.innerWidth - w - 6, (x || 12) - 24));
    var top = (y || 12) + 16;
    if (top + h > win.innerHeight - 8) top = Math.max(6, (y || 12) - h - 16);
    cardEl.style.left = Math.round(left) + "px";
    cardEl.style.top = Math.round(top) + "px";
  }

  function onAltClick(e) {
    if (!settings.paraOrig || !e.altKey || !engine) return;
    var t = e.target;
    if (!t || !t.closest || t.closest("[data-biol10n-ui]")) return;
    if (engine.stats && engine.stats.enabled === false) { toast("当前显示的就是原文"); return; }
    var blk = t.closest("p,li,td,th,dd,dt,div,section,article,h1,h2,h3,h4,h5,h6,figcaption,caption,label,blockquote,summary");
    if (!blk) return;
    var orig = null;
    try { orig = engine.originalText(blk); } catch (e1) {}
    if (!orig) {
      var cur = blk.parentElement, hops = 0;
      while (cur && hops < 4 && !orig) {
        try { orig = engine.originalText(cur); } catch (e2) {}
        cur = cur.parentElement;
        hops++;
      }
    }
    var now = (blk.textContent || "").replace(/\s+/g, " ").trim();
    if (!orig || orig === now) { toast("这段没有可还原的原文"); return; }
    e.preventDefault();
    e.stopPropagation();
    // 原文常带缩进/换行（HTML 里的制表符与换行），卡片里折成单行更好读
    showCard(String(orig).replace(/\s+/g, " ").trim(), e.clientX, e.clientY, blk);
  }


  // ---------- 选中即查：选中中文/英文，浮出中英对照（0.12.0） ----------
  var selPop = null;

  function hideSel() {
    if (selPop) { try { selPop.remove(); } catch (e) {} selPop = null; }
  }

  // 选区记录：只选了一段中文/英文也能记，不要求词典里有对应词条。
  function recordFromSelection(kind, text, block) {
    text = cleanText(text);
    if (!text || !block) return null;
    var r = baseRecord();
    if (kind === "bad" || CJK_RE.test(text)) {
      r.kind = "bad";
      r.zh = text.slice(0, 1000);
      var en = "";
      try { en = cleanText(engine && engine.originalText ? engine.originalText(block) : ""); } catch (e1) { en = ""; }
      if (!en || !/[A-Za-z]/.test(en)) { toast("这一段没有可还原的英文原文，先切回英文再试"); return null; }
      r.en = en.slice(0, 1000);
    } else {
      if (!/[A-Za-z]/.test(text)) { toast("选中的内容里没有英文"); return null; }
      r.kind = "miss";
      r.en = text.slice(0, 1000);
      r.zh = "";
    }
    r.sel = cssSelector(block);
    r.head = nearestHeading(block);
    r.tag = block.tagName.toLowerCase();
    r.cls = String(block.className || "").slice(0, 80);
    r.src = "selection";
    return addRecord(r);
  }

  function showSel(pair, x, y, ctx) {
    hideSel();
    ctx = ctx || {};
    var picked = cleanText(ctx.text || (pair && pair.en) || "");
    if (!picked) return;
    selPop = el("div", "bl-sel");
    selPop.setAttribute("data-biol10n-ui", "1");
    if (pair) {
      var r1 = el("div", null);
      r1.appendChild(el("span", "bl-sel-k", "英文 "));
      r1.appendChild(el("b", null, pair.en));
      selPop.appendChild(r1);
      var r2 = el("div", null);
      r2.appendChild(el("span", "bl-sel-k", "中文 "));
      r2.appendChild(el("b", null, pair.zh));
      selPop.appendChild(r2);
      selPop.appendChild(el("div", "bl-sel-k", "点击复制中英对照"));
    } else {
      var r0 = el("div", null);
      r0.appendChild(el("span", "bl-sel-k", "选中 "));
      r0.appendChild(el("b", null, picked));
      selPop.appendChild(r0);
      selPop.appendChild(el("div", "bl-sel-k", "记下来，补词库或报问题时用"));
    }
    var acts = el("div", "bl-sel-acts");
    var missBtn = null, badBtn = null;
    if (!CJK_RE.test(picked)) {
      missBtn = el("button", "bl-sel-act", "记漏翻");
      missBtn.type = "button";
      missBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        var rec = recordFromSelection("miss", picked, ctx.block);
        if (rec) { missBtn.textContent = "已记"; missBtn.disabled = true; toastAction("已记录漏翻，累计 " + recordCount() + " 条", "撤销", function () { removeRecord(rec.id); }); }
      });
      acts.appendChild(missBtn);
    }
    if (pair || CJK_RE.test(picked)) {
      badBtn = el("button", "bl-sel-act", "记误翻");
      badBtn.type = "button";
      badBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        var rec = recordFromSelection("bad", picked, ctx.block);
        if (rec) { badBtn.textContent = "已记"; badBtn.disabled = true; toastAction("已记录误翻，累计 " + recordCount() + " 条", "撤销", function () { removeRecord(rec.id); }); }
      });
      acts.appendChild(badBtn);
    }
    if (acts.childNodes.length) selPop.appendChild(acts);
    if (pair) {
      selPop.addEventListener("click", function (e) {
        if (e.target && e.target.closest && e.target.closest(".bl-sel-act")) return;
        copyPayload(pair.zh + "\t" + pair.en, "已复制中英对照"); hideSel();
      });
    } else {
      selPop.addEventListener("click", function () { hideSel(); });
    }
    (doc.body || doc.documentElement).appendChild(selPop);
    var w = selPop.offsetWidth || 260, h = selPop.offsetHeight || 70;
    selPop.style.left = Math.max(6, Math.min(win.innerWidth - w - 6, (x || 12))) + "px";
    selPop.style.top = Math.max(6, Math.min(win.innerHeight - h - 6, (y || 12) + 16)) + "px";
  }

  function selectionBlock() {
    var sel = null;
    try { sel = win.getSelection ? win.getSelection() : null; } catch (e1) { sel = null; }
    var node = sel && (sel.anchorNode || sel.focusNode);
    var el0 = node && (node.nodeType === 3 ? node.parentElement : node);
    return el0 ? pickBlock(el0) : null;
  }

  function onSelect(e) {
    if (e && e.target && e.target.closest && e.target.closest("[data-biol10n-ui]")) return;
    win.setTimeout(function () {
      var s = "";
      try { s = String(win.getSelection ? win.getSelection().toString() : ""); } catch (err) {}
      s = normTerm(s);
      if (s.length < 3 || s.length > 60 || s.indexOf("\n") >= 0) { hideSel(); return; }
      if (!/[A-Za-z\u3400-\u4dbf\u4e00-\u9fff]/.test(s)) { hideSel(); return; }
      var pair = lookupPair(s);
      var block = selectionBlock();
      if (!pair && !block) { hideSel(); return; }
      showSel(pair, e.clientX, e.clientY, { text: s, block: block });
    }, 30);
  }

  // ---------- 按英文名找控件（教程里点名的按钮） ----------
  var findList = [], findIdx = -1, findInput = null, findHint = null;

  function clearHits() {
    for (var i = 0; i < findList.length; i++) {
      var h = findList[i];
      if (h && h.classList) { h.classList.remove("bl-hit"); h.classList.remove("bl-hit-cur"); }
    }
    findList = [];
    findIdx = -1;
  }

  function findEnglish(q) {
    clearHits();
    q = normTerm(q).toLowerCase();
    if (!q || !engine) return 0;
    var cands = doc.body ? doc.body.querySelectorAll("a,button,label,th,td,li,h1,h2,h3,h4,h5,h6,span,div,option,p,summary") : [];
    var out = [];
    for (var i = 0; i < cands.length && out.length < 400; i++) {
      var e = cands[i];
      if (e.closest && e.closest("[data-biol10n-ui]")) continue;
      var orig = null;
      try { orig = engine.originalText(e); } catch (err) {}
      if (!orig) continue;
      var o = normTerm(orig).toLowerCase();
      if (!o || o.indexOf(q) < 0) continue;
      out.push(e);
    }
    // 父子同时命中时只留后代，避免一个容器和它里面的按钮同时高亮
    findList = out.filter(function (e) {
      return !out.some(function (x) { return x !== e && e.contains && e.contains(x); });
    }).slice(0, 80);
    for (var j = 0; j < findList.length; j++) if (findList[j].classList) findList[j].classList.add("bl-hit");
    findIdx = findList.length ? 0 : -1;
    if (findIdx >= 0) scrollHit();
    return findList.length;
  }

  function scrollHit() {
    if (findIdx < 0 || !findList[findIdx]) return;
    var target = findList[findIdx];
    for (var i = 0; i < findList.length; i++) if (findList[i].classList && findList[i] !== target) findList[i].classList.remove("bl-hit-cur");
    if (target.classList) target.classList.add("bl-hit-cur");
    try { target.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { try { target.scrollIntoView(); } catch (e2) {} }
    if (findHint) findHint.textContent = "第 " + (findIdx + 1) + " / " + findList.length + " 个匹配";
  }

  function nextHit() {
    if (!findList.length) { if (findHint) findHint.textContent = "先输入英文名再定位"; return; }
    findIdx = (findIdx + 1) % findList.length;
    scrollHit();
  }

  function runFind() {
    if (!findInput) return 0;
    var n = findEnglish(findInput.value);
    if (findHint) findHint.textContent = n ? "找到 " + n + " 个匹配，按「下一个」逐个跳" : "没找到：试试更短的英文或控件全名";
    return n;
  }

  // ---------- 双语对照（中文段落下方灰字原文） ----------
  var DUAL_SEL = "p,li,dd,dt,td,th,caption,figcaption,blockquote,h1,h2,h3,h4";
  var dualDone = new WeakSet();

  function removeDual() {
    var nodes = doc.querySelectorAll(".bl-dual");
    for (var i = 0; i < nodes.length; i++) nodes[i].remove();
    dualDone = new WeakSet();
  }

  function applyDual() {
    if (!settings.dual || !engine || (engine.stats && engine.stats.enabled === false)) { removeDual(); return 0; }
    var els = doc.body ? doc.body.querySelectorAll(DUAL_SEL) : [];
    var added = 0;
    for (var i = 0; i < els.length && i < 4000; i++) {
      var e = els[i];
      if (e.closest && e.closest("[data-biol10n-ui]")) continue;
      // 导航/页眉/页脚里的短链接不适合逐条加原文，会把菜单撑乱
      if (e.closest && e.closest("nav,header,footer,.md-nav,.md-sidebar,.md-header,.toc,.navbar")) continue;
      if (dualDone.has(e)) continue;
      var orig = null;
      try { orig = engine.originalText(e); } catch (err) {}
      if (!orig) continue;
      var now = normTerm(e.textContent);
      orig = normTerm(orig);
      var minLen = (e.tagName === "LI" || e.tagName === "TD" || e.tagName === "TH") ? 40 : 12;
      if (!orig || orig === now || orig.length < minLen || !/[A-Za-z]{3}/.test(orig)) continue;
      var line = el("div", "bl-dual", orig.length > 420 ? orig.slice(0, 420) + "…" : orig);
      line.setAttribute("data-biol10n-ui", "1");
      line.setAttribute("data-bl-dual", "1");
      e.appendChild(line);
      dualDone.add(e);
      added++;
    }
    return added;
  }

  // ---------- 记住阅读位置 ----------
  var SCROLL_KEY = "biol10n:scroll";

  function scrollStore() {
    try { return JSON.parse(win.localStorage.getItem(SCROLL_KEY) || "{}") || {}; } catch (e) { return {}; }
  }

  function saveScroll() {
    if (!settings.scrollMem) return;
    var y = win.pageYOffset || win.scrollY || 0;
    if (y < 200) return;
    var o = scrollStore();
    var k = (win.location.pathname || "/") + (win.location.search || "");
    o[k] = { y: Math.round(y), t: Date.now() };
    var keys = Object.keys(o);
    if (keys.length > 80) {
      keys.sort(function (a, b) { return (o[a].t || 0) - (o[b].t || 0); });
      keys.slice(0, keys.length - 80).forEach(function (x) { delete o[x]; });
    }
    try { win.localStorage.setItem(SCROLL_KEY, JSON.stringify(o)); } catch (e1) {}
  }

  function restoreScroll(immediate) {
    if (!settings.scrollMem) return 0;
    var o = scrollStore();
    var k = (win.location.pathname || "/") + (win.location.search || "");
    var rec = o[k];
    if (!rec || !rec.y || rec.y < 400) return 0;
    if (immediate) {
      try { win.scrollTo(0, rec.y); } catch (e) {}
      return rec.y;
    }
    // 首次 1.2s 时页面可能还没铺开，scrollTo 会被文档高度夹短；隔一会儿再补两次。
    // 只有在「我们还没动过、用户也没动过」时才抢滚动，之后只补夹短的差额。
    var tries = 0, did = false;
    var attempt = function () {
      var cur = win.pageYOffset || win.scrollY || 0;
      if (!did && cur > 40) return;   // 用户自己先滚了，不再抢
      try { win.scrollTo(0, rec.y); } catch (e) {}
      did = true;
      tries++;
      if (tries < 4 && (win.pageYOffset || win.scrollY || 0) < rec.y - 60) win.setTimeout(attempt, 1600);
    };
    win.setTimeout(attempt, 1200);
    return rec.y;
  }

  function updateTitle() {
    if (!badge) return;
    var s = statLine();
    var on = !engine || !engine.stats || engine.stats.enabled !== false;
    badge.className = "bl-badge" + (on ? "" : " bl-off");
    var mark = on ? "中" : "英";
    if (badge.textContent !== mark) badge.textContent = mark;
    // 计数要按通道求和：RCSB/GTEx 这类页面大部分命中走规则与属性，
    // 只看 nodes 会让徽标长期显示 0（检查方反馈）。
    var total = (s.nodes || 0) + (s.attrHit || 0) + (s.titleHit || 0);
    var tip = "BioL10n" + (on ? "：本页已汉化 " + total + " 处" : "：本页已切回英文") +
      (settings.log ? " · 记录中（" + entries.length + " 条）" : "");
    if (badge.title !== tip) badge.title = tip;
  }

  function renderList() {
    if (!nodes.list) return;
    nodes.list.textContent = "";
    if (!entries.length) {
      nodes.list.appendChild(el("div", "bl-empty", settings.log ? "本页暂未发现漏翻文本" : "记录未开启（已发现漏翻 " + ((engine && engine.stats && engine.stats.miss) || 0) + " 条，开启后显示明细）"));
      return;
    }
    var frag = doc.createDocumentFragment();
    for (var i = entries.length - 1; i >= 0 && i >= entries.length - 120; i--) {
      var e = entries[i];
      var it = el("div", "bl-item", e.t);
      it.title = "点击复制：" + e.t;
      if (e.p && e.p !== "/") it.appendChild(el("span", "bl-p", e.p.length > 34 ? e.p.slice(0, 34) + "…" : e.p));
      (function (txt) {
        it.addEventListener("click", function () {
          if (win.navigator && win.navigator.clipboard && win.navigator && win.navigator.clipboard.writeText) win.navigator && win.navigator.clipboard.writeText(txt).then(function () { toast("已复制"); }, function () { legacyCopy(txt); toast("已复制"); });
          else { legacyCopy(txt); toast("已复制"); }
        });
      })(e.t);
      frag.appendChild(it);
    }
    nodes.list.appendChild(frag);
  }

  function refresh() {
    if (!panel || !settingsOpen) return;
    var s = statLine();
    nodes.site.textContent = (site.name || site.id || "本站") + (win.location.hostname ? "（" + win.location.hostname + "）" : "");
    nodes.dict.textContent = "";
    var chips = el("span", "bl-chips");
    if (dicts.length) {
      dicts.forEach(function (d) {
        chips.appendChild(el("span", "bl-chip", d.id + " " + d.count + " 条"));
      });
    } else {
      chips.appendChild(el("span", "bl-chip", "通用词库"));
    }
    nodes.dict.appendChild(chips);
    nodes.stats.textContent = "";
    var parts = [["已替换", s.nodes], ["整条命中", s.exact], ["规则命中", s.rule], ["整段", s.paras], ["模板", s.tpl], ["属性", s.attrs], ["漏翻", s.miss]];
    parts.forEach(function (p) {
      var d = el("span", null);
      d.appendChild(el("b", null, String(p[1])));
      d.appendChild(doc.createTextNode(" " + p[0]));
      nodes.stats.appendChild(d);
    });
    nodes.pauseBtn.textContent = (engine && engine.stats && engine.stats.enabled === false) ? "恢复汉化" : "暂停本页汉化";
    dirty = false;
    renderList();
    updateTitle();
  }

  function togglePanel(force) {
    var want = force === undefined ? !settingsOpen : !!force;
    if (want && !panel) buildPanel();
    settingsOpen = want;
    if (panel) panel.style.display = want ? "" : "none";
    if (want) refresh();
  }

  function onKey(e) {
    if (markOn && (e.key === "Escape" || (e.altKey && e.shiftKey && (e.key === "M" || e.key === "m")))) {
      if (e.key === "Escape") e.preventDefault();
      toggleMark(false);
      return;
    }
    if (e.altKey && e.shiftKey && (e.key === "M" || e.key === "m")) {
      e.preventDefault();
      toggleMark(!markOn);
      return;
    }
    if (e.key === "Escape") {
      if (selPop) { hideSel(); return; }
      if (findList.length) { clearHits(); if (findHint) findHint.textContent = ""; return; }
      if (cardEl) { hideCard(); return; }
      if (recordsOpen) { toggleRecords(false); return; }
      if (settingsOpen) { togglePanel(false); return; }
      if (popOpen) { toggleQuick(false); return; }
    }
    if (e.altKey && e.shiftKey && (e.key === "B" || e.key === "b")) {
      settings.badge = !settings.badge;
      bioL10nSaveSettings(settings);
      if (badge) badge.style.display = settings.badge ? "" : "none";
      if (!settings.badge) togglePanel(false);
    }
  }

  function mount() {
    injectCSS();
    if (settings.badge) makeBadge();
    refreshState();
    applyContrast();
    doc.addEventListener("keydown", onKey, true);
    // 按住 Alt 点段落 = 就地看该段英文原文（不整页切换、不刷新）
    doc.addEventListener("click", onAltClick, true);
    // 选中即查：选中一段中文或英文，浮出中英对照
    doc.addEventListener("mouseup", onSelect, true);
    // 记住阅读位置：离开页面前存，进页面后恢复
    win.addEventListener("pagehide", saveScroll);
    win.addEventListener("beforeunload", saveScroll);
    doc.addEventListener("visibilitychange", function () { if (doc.visibilityState === "hidden") saveScroll(); });
    restoreScroll(false);
    // 点空白处收起快捷菜单、原文卡片与选中查询
    doc.addEventListener("pointerdown", function (e) {
      var t = e.target;
      if (selPop && !selPop.contains(t)) hideSel();
      if (cardEl && !cardEl.contains(t)) hideCard();
      if (!popOpen) return;
      if (t === badge || (pop && pop.contains(t)) || (badge && badge.contains(t))) return;
      toggleQuick(false);
    }, true);
    win.addEventListener("resize", function () { if (popOpen) positionPop(); });
    // 徽标/统计/面板都是活数据：每秒刷一次（只在文案变化时才写 DOM）
    win.setInterval(function () { refreshState(); if (settingsOpen) refresh(); }, 1000);
    // 双语对照要跟得上 SPA 新渲染的段落；没开启时这个定时器只做一次布尔判断
    win.setInterval(function () { if (settings.dual) applyDual(); }, 2500);
  }

  function attach(eng) {
    engine = eng;
    // 记住过「本站暂停」的站点，刷新后直接保持原文
    if (hostPaused() && langOn()) engine.disable();
    applyContrast();
    refreshState();
    if (settings.dual) applyDual();
    if (settingsOpen) refresh();
  }

  loadEntries();
  if (doc.body) mount();
  else doc.addEventListener("DOMContentLoaded", mount, { once: true });

  return {
    settings: settings,
    attach: attach,
    addMiss: addMiss,
    toggle: togglePanel,
    toggleLanguage: toggleLanguage,
    refreshState: refreshState,
    badge: function () { return badge; },
    panel: function () { return panel; },
    entries: function () { return entries.slice(); },
    // 0.11.2：复制与漏翻上报（暴露出来给单测与排查用）
    textOf: pickText,
    copyKind: copyKind,
    collectMisses: collectMisses,
    reportMisses: reportMisses,
    // 0.18.0：跨站记录库（GM 存储优先）、标记模式与导出；0.19.0：选区/卡片记录、备注、导入
    toggleMark: toggleMark,
    markOn: function () { return markOn; },
    recordElement: recordElement,
    records: function () { return loadRecords().slice(); },
    recordCount: recordCount,
    removeRecord: removeRecord,
    clearRecords: clearRecords,
    recordsMarkdown: recordsMarkdown,
    recordsTSV: recordsTSV,
    recordsJSON: recordsJSON,
    importRecordsJSON: importRecordsJSON,
    importLegacyMisses: importLegacyMisses,
    scanSuspects: scanSuspects,
    runSuspectScan: runSuspectScan,
    exportMarkdown: exportMarkdown,
    exportTSV: exportTSV,
    submitFeedback: submitFeedback,
    feedbackPayload: feedbackPayload,
    toggleRecords: toggleRecords,
    recordsUI: function () { return recWin; },
    importPageMisses: importPageMisses,
    card: function () { return cardEl; },
    // 0.12.0：中英互查、英文名定位、双语对照、阅读位置
    lookupPair: lookupPair,
    findEnglish: findEnglish,
    nextHit: nextHit,
    applyDual: applyDual,
    removeDual: removeDual,
    saveScroll: saveScroll,
    restoreScroll: restoreScroll,
    selPair: function () { return selPop; },
    misses: function () {
      try { return JSON.parse(win.localStorage.getItem(MISS_KEY) || "[]"); } catch (e) { return []; }
    }
  };
}
