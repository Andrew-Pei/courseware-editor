/* 课件编辑器 · 界面逻辑 */
(function () {
  'use strict';
  var CORE = window.CWCore;
  var $ = function (id) { return document.getElementById(id); };
  var LS_CFG = 'cw_ed_cfg_v1', LS_DRAFT = 'cw_ed_draft_v1', LS_OAUTH = 'cw_ed_oauth_v1';
  var API = 'https://api.github.com';
  /* 一键登录（设备码流程）需要自建中转：relay 为中转地址，clientId 为 OAuth App 的 Client ID */
  var OAUTH = { relay: '', clientId: '' };

  var state = {
    src: 'gh',
    cfg: { owner: 'Andrew-Pei', repo: 'scitech-edu', branch: 'main', token: '', remember: true, lastPath: '', auth: '' },
    connected: false,
    files: [],
    titles: {},
    path: '', dir: '', sha: '', doc: '', origDoc: '', parsed: null,
    isGithub: false, localName: '',
    edits: {}, structN: 0, bakedN: 0,
    openBlocks: {},
    filter: '', onlyDirty: false,
    slotById: {}
  };

  /* ============================== 小工具 ============================== */
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function escAttr(s) { return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  var toastT = null;
  function toast(msg, kind) {
    var t = $('toast'); t.textContent = msg;
    t.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastT); toastT = setTimeout(function () { t.className = 'toast'; }, 3400);
  }
  function setStatus(msg) { $('statusMsg').textContent = msg; }
  function fmtSize(n) { return n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(2) + ' MB' : Math.round(n / 1024) + ' KB'; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function b64(bytes) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }
  function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

  /* ============================== 富文本处理 ============================== */
  function sanitizeRich(html) {
    var root = document.createElement('div');
    root.innerHTML = html;
    function walk(node) {
      var out = '';
      for (var i = 0; i < node.childNodes.length; i++) {
        var ch = node.childNodes[i];
        if (ch.nodeType === 3) out += esc(ch.nodeValue);
        else if (ch.nodeType === 1) {
          var t = ch.tagName.toLowerCase();
          if (t === 'br') out += '<br>';
          else if (t === 'em' || t === 'i') out += '<em>' + walk(ch) + '</em>';
          else if (t === 'b' || t === 'strong') out += '<b>' + walk(ch) + '</b>';
          else if (t === 'div' || t === 'p') out += (out && out.slice(-4) !== '<br>' ? '<br>' : '') + walk(ch);
          else out += walk(ch);
        }
      }
      return out;
    }
    return walk(root).replace(/\u200b/g, '');
  }
  function canonRich(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    return sanitizeRich(d.innerHTML);
  }

  /* ============================== 数据访问 ============================== */
  function hasEdit(sid) { return Object.prototype.hasOwnProperty.call(state.edits, sid); }
  function baseVal(slot) {
    if (slot.kind === 'rich') return slot._canon !== undefined ? slot._canon : slot.value;
    return slot.value;
  }
  function getVal(slot) { return hasEdit(slot.id) ? state.edits[slot.id] : baseVal(slot); }
  function editCount() { return Object.keys(state.edits).length; }
  /* 已改处数 = 尚未写回的文字改动 + 已写回文档的块操作次数 + 已随块操作一起写回的文字改动 */
  function dirtyCount() { return editCount() + state.structN + state.bakedN; }
  function visibleGroups() {
    if (!state.parsed) return [];
    return state.parsed.groups.filter(function (g) { return g.slots.length > 0 || (g.containers && g.containers.length > 0); });
  }

  /* ============================== 渲染：结构树与编辑区 ============================== */
  var EMPTY_HTML = '';
  function navIdx(g) {
    if (g.kind === 'station') return String(g.stationIndex + 1).padStart(2, '0');
    if (g.kind === 'section') return '页';
    if (g.kind === 'head') return '题';
    if (g.kind === 'nav') return '目';
    if (g.kind === 'other') return '文';
    if (g.kind === 'ui') return '界';
    return '·';
  }
  function cardIdx(g) {
    if (g.kind === 'station') return String(g.stationIndex + 1).padStart(2, '0');
    return navIdx(g);
  }
  function groupDirtyN(g) {
    var n = 0;
    for (var i = 0; i < g.slots.length; i++) if (hasEdit(g.slots[i].id)) n++;
    return n;
  }
  function buildFieldHtml(slot) {
    var dirty = hasEdit(slot.id);
    var val = getVal(slot);
    var ctrl;
    if (slot.kind === 'rich') {
      ctrl = '<div class="richtools">' +
        '<button class="rt" data-rt="em" title="强调（青色加粗）">强调</button>' +
        '<button class="rt" data-rt="b" title="加粗">加粗</button>' +
        '<button class="rt" data-rt="clear" title="清除选中部分的格式">清除格式</button></div>' +
        '<div class="rich" contenteditable="true" spellcheck="false" data-rich="' + slot.id + '">' + val + '</div>';
    } else if (slot.kind === 'raw' || slot.multiline || /\n/.test(val) || val.length > 44) {
      ctrl = '<textarea class="in ta' + (slot.kind === 'raw' ? ' mono' : '') + '" data-in="' + slot.id + '" rows="1" spellcheck="false">' + esc(val) + '</textarea>';
    } else {
      ctrl = '<input class="in' + (slot.big ? ' big' : '') + '" type="text" data-in="' + slot.id + '" value="' + escAttr(val) + '" spellcheck="false">';
    }
    return '<div class="field' + (dirty ? ' dirty' : '') + '" data-sid="' + slot.id + '">' +
      '<div class="fhead"><span class="chip">' + esc(slot.label) + '</span>' +
      (slot.hint ? '<span class="fhint">' + esc(slot.hint) + '</span>' : '') +
      (slot.kind === 'raw' ? '<span class="fhint">含 HTML 标签，请保留标签结构</span>' : '') +
      '<button class="rv" data-rv="' + slot.id + '"' + (dirty ? '' : ' hidden') + ' title="还原这一处">还原</button></div>' +
      '<div class="fwrap">' + ctrl + '</div>' +
      '</div>';
  }
  /* 紧凑行：标签在左、输入框在右（控件文字、脚本文案等短字段） */
  function buildCompactFieldHtml(slot) {
    var dirty = hasEdit(slot.id);
    var val = getVal(slot);
    var multi = slot.kind === 'raw' || slot.multiline || /\n/.test(val) || val.length > 56;
    var ctrl;
    if (multi) {
      ctrl = '<textarea class="in ta' + (slot.kind === 'raw' ? ' mono' : '') + '" data-in="' + slot.id + '" rows="1" spellcheck="false">' + esc(val) + '</textarea>';
    } else {
      ctrl = '<input class="in" type="text" data-in="' + slot.id + '" value="' + escAttr(val) + '" spellcheck="false">';
    }
    return '<div class="field compact' + (dirty ? ' dirty' : '') + (multi ? ' multi' : '') + '" data-sid="' + slot.id + '">' +
      '<span class="chip" title="' + escAttr(slot.label) + '">' + esc(slot.label) + '</span>' +
      '<div class="fwrap">' + ctrl + '</div>' +
      '<button class="rv" data-rv="' + slot.id + '"' + (dirty ? '' : ' hidden') + ' title="还原这一处">还原</button>' +
      '</div>';
  }
  function isCompactKind(slot) {
    return slot.kind === 'htmltext' || slot.kind === 'attr' ||
      (slot.kind === 'text' && slot.ctx !== 't') || slot.kind === 'raw';
  }

  /* ---------- 内容块（增 / 删 / 复制 / 调序）面板 ---------- */
  function containerLabel(c) {
    if (c.kind === 'brief') return '引导语段落（每段是一个字符串）';
    if (c.kind === 'ctrlsarr') return '控件块（每个元素是一段 HTML）';
    if (c.kind === 'cards') return (c.desc || '卡片组') + '（数据卡片 · 每块 = 一张卡片，顺序即显示顺序）';
    if (c.kind === 'chain') return (c.desc || '内容区') + (c.depth ? ' · 内部嵌套（第 ' + (c.depth + 1) + ' 层）' : '') + ' · + 拼接';
    return (c.desc || '内容区') + (c.depth ? ' · 内部嵌套（第 ' + (c.depth + 1) + ' 层）' : '');
  }
  function blockItemHtml(b, i, n) {
    var pv = b.preview ? esc(b.preview) : (b.card ? '<span class="bdim">（空卡片 · 文字留空）</span>' : '<span class="bdim">（装饰块 · 无文字）</span>');
    var tags = '';
    // 块本身带文字、内部又含图片（如图片 + 图注 / 图 + 说明）：额外标出“图片”
    if (b.hasImg && !b.hasSub && ((b.texts && b.texts.length) || b.card)) {
      var it = '含图片' + (b.imgAlt ? '：' + b.imgAlt : '') + (b.imgFile ? '（' + b.imgFile + '）' : '');
      tags += '<span class="bbadge pic" title="' + escAttr(it) + '">图片</span>';
    }
    if (b.hasHook) tags += '<span class="bbadge hook" title="含 data-act / data-i / onclick 等交互标记，删除或复制后请检查对应交互是否仍正常">交互</span>';
    if (b.hasId) tags += '<span class="bbadge bid" title="含 id 属性，脚本可能引用它；删除或复制后请检查">id</span>';
    if (b.locked) tags += '<span class="bbadge hole" title="这一块夹在动态拼接的片段里，不能整体移动 / 复制 / 删除；它的文字仍可在上方表单里修改">动态</span>';
    else if (b.hasHole) tags += '<span class="bbadge hole" title="含 ${…} 动态片段；以它为模板新增时会按普通文字保留，不再随参数变化">${}</span>';
    var lk = b.locked ? ' disabled title="这一块含动态拼接片段，不能整体移动 / 复制 / 删除"' : '';
    return '<li class="blk' + (b.locked ? ' locked' : '') + '" data-bid="' + b.id + '" data-cid="' + b.cid + '">' +
      '<span class="bn">' + (i + 1) + '</span>' +
      '<span class="btag" title="' + escAttr(b.desc) + '">' + esc(b.kindLabel) + '</span>' +
      '<span class="bp" title="' + escAttr(b.desc + (b.preview ? ' · ' + b.preview : '')) + '">' + pv + '</span>' +
      tags +
      '<span class="bops">' +
      '<button class="bop" data-bop="up" data-bid="' + b.id + '"' + (lk || (i === 0 ? ' disabled title="上移一位"' : ' title="上移一位"')) + '>↑</button>' +
      '<button class="bop" data-bop="down" data-bid="' + b.id + '"' + (lk || (i === n - 1 ? ' disabled title="下移一位"' : ' title="下移一位"')) + '>↓</button>' +
      '<button class="bop" data-bop="dup" data-bid="' + b.id + '"' + (lk || ' title="在它后面复制一份相同的块"') + '>复制</button>' +
      '<button class="bop" data-bop="add" data-bid="' + b.id + '"' + (lk || ' title="在它后面新增一块（可仿照它的样式）"') + '>＋</button>' +
      '<button class="bop del" data-bop="del" data-bid="' + b.id + '"' + (lk || ' title="删除这一块"') + '>删除</button>' +
      '</span></li>';
  }
  function containerHtml(c) {
    var n = c.blocks.length;
    var h = '<div class="bcont"' + (c.depth ? ' style="margin-left:' + Math.min(c.depth, 3) * 14 + 'px"' : '') + '>' +
      '<div class="bcont-head">' +
      '<span class="bdesc" title="' + escAttr(c.desc) + '">' + esc(containerLabel(c)) + '</span>' +
      '<span class="bcount">' + n + ' 块</span>' +
      '<button class="badd" data-blk-add="' + c.id + '" title="在这个容器的末尾新增一块">＋ 新增一块</button>' +
      '</div><ol class="blist">';
    for (var i = 0; i < n; i++) h += blockItemHtml(c.blocks[i], i, n);
    return h + '</ol></div>';
  }
  function buildBlockPanelHtml(g) {
    var cs = (g.containers || []).filter(function (c) { return c.blocks && c.blocks.length; });
    if (!cs.length) return '';
    var total = 0; cs.forEach(function (c) { total += c.blocks.length; });
    var open = !!state.openBlocks[g.id];
    var out = '<div class="blockbar">' +
      '<button class="blktoggle" data-blk-toggle="' + g.id + '" title="展开后可以新增 / 删除 / 复制 / 上下调序内容块（段落、卡片、图片、按钮等）">' +
      '<span class="bar">' + (open ? '▾' : '▸') + '</span>内容块 · ' + total + ' 块（' + cs.length + ' 个容器）' +
      '<span class="bsub">图片与文字可调序 · 可新增 / 删除 / 复制</span></button></div>';
    if (!open) return out;
    out += '<div class="blocks"><div class="blk-tip">每行是一块（图片、卡片、按钮、段落、标题都在里面）：点 <b>↑ ↓</b> 调整先后，<b>复制</b> / <b>删除</b> / <b>＋</b> 增删；带缩进的“内部嵌套”容器是上一行某块里面的结构（例如卡片里的图片与文字）。标注 <b>卡片组</b> 的容器由数据数组（items / 题目等）生成，每块就是一张卡片，调序即改变显示顺序；标“动态”的块夹在动态拼接片段里，只能改文字、不能整块搬动。</div>';
    cs.forEach(function (c) { out += containerHtml(c); });
    out += '</div>';
    return out;
  }
  function buildEditorHTML() {
    var out = '';
    visibleGroups().forEach(function (g) {
      var dn = groupDirtyN(g);
      out += '<section class="card kind-' + g.kind + (g.collapsed ? ' collapsed' : '') + '" id="card-' + g.id + '" data-gid="' + g.id + '">' +
        '<div class="card-head">' +
        '<span class="idx">' + esc(cardIdx(g)) + '</span>' +
        '<div class="ttl">' + esc(g.title) + '</div>' +
        '<div class="meta" data-meta="' + g.id + '">' + g.slots.length + ' 处' + (dn ? ' · <b>已改 ' + dn + '</b>' : '') + '</div>' +
        '<button class="foldbtn" data-fold="' + g.id + '" title="收起 / 展开">' + (g.collapsed ? '▸' : '▾') + '</button>' +
        '</div>' +
        (g.note ? '<div class="card-note">' + esc(g.note) + '</div>' : '') +
        '<div class="card-body">' + g.slots.map(function (s) { return isCompactKind(s) ? buildCompactFieldHtml(s) : buildFieldHtml(s); }).join('') +
        buildBlockPanelHtml(g) + '</div>' +
        '</section>';
    });
    return out;
  }
  function buildNavHTML() {
    var out = '';
    visibleGroups().forEach(function (g) {
      var dn = groupDirtyN(g);
      out += '<a class="nav-item kind-' + g.kind + (dn ? ' dirty' : '') + '" href="#card-' + g.id + '" data-gid="' + g.id + '">' +
        '<span class="n">' + esc(navIdx(g)) + '</span><span class="t" title="' + escAttr(g.title) + '">' + esc(g.title) + '</span><i class="dot"></i></a>';
    });
    return out;
  }

  function renderAll() {
    state.slotById = {};
    if (state.parsed) {
      // 富文本规范值（在首屏渲染前算好，用于比较“是否改动”）
      state.parsed.slots.forEach(function (s) {
        state.slotById[s.id] = s;
        if (s.kind === 'rich') s._canon = canonRich(s.value);
      });
    }
    $('nav').innerHTML = state.parsed ? buildNavHTML() : '';
    $('editor').innerHTML = state.parsed ? buildEditorHTML() : EMPTY_HTML;
    // 自适应高度
    var tas = $('editor').querySelectorAll('textarea.in');
    for (var i = 0; i < tas.length; i++) autoGrow(tas[i]);
    applyFilter();
    refreshChrome();
    renderGroupMetaAll();
  }
  function autoGrow(el) {
    if (!el || el.offsetParent === null) return;
    el.style.height = 'auto';
    el.style.height = Math.max(32, el.scrollHeight + 2) + 'px';
  }
  function renderGroupMetaAll() {
    visibleGroups().forEach(function (g) {
      var el = document.querySelector('[data-meta="' + g.id + '"]');
      if (!el) return;
      var dn = groupDirtyN(g);
      el.innerHTML = g.slots.length + ' 处' + (dn ? ' · <b>已改 ' + dn + '</b>' : '');
    });
  }
  function refreshChrome() {
    var n = dirtyCount();
    var cd = $('chipDirty');
    cd.textContent = n ? '已改 ' + n + ' 处' : '未修改';
    cd.className = 'chipstat' + (n ? ' on' : '');
    var hasDoc = !!state.parsed;
    $('btnPreview').disabled = !hasDoc;
    $('btnDownload').disabled = !hasDoc;
    $('btnValidate').disabled = !hasDoc;
    $('btnUndoAll').disabled = !(n > 0);
    $('btnCommit').disabled = !(n > 0 && state.isGithub && state.sha);
    $('btnCommit').title = state.isGithub ? '' : '「本地文件」模式不能直接提交：请切换到 GitHub 仓库模式，或下载后手动上传';
  }

  /* 单个字段的脏状态刷新（不重绘，保持输入焦点） */
  function markSlot(slot) {
    var row = document.querySelector('.field[data-sid="' + slot.id + '"]');
    var dirty = hasEdit(slot.id);
    if (row) {
      row.classList.toggle('dirty', dirty);
      var rv = row.querySelector('.rv');
      if (rv) rv.hidden = !dirty;
      var ta = row.querySelector('textarea.in');
      if (ta) autoGrow(ta);
    }
    var g = groupById(slot.groupId);
    if (g) {
      var meta = document.querySelector('[data-meta="' + g.id + '"]');
      if (meta) {
        var dn = groupDirtyN(g);
        meta.innerHTML = g.slots.length + ' 处' + (dn ? ' · <b>已改 ' + dn + '</b>' : '');
      }
      var nav = document.querySelector('.nav-item[data-gid="' + g.id + '"]');
      if (nav) nav.classList.toggle('dirty', groupDirtyN(g) > 0);
    }
    refreshChrome();
  }
  function groupById(gid) {
    if (!state.parsed) return null;
    for (var i = 0; i < state.parsed.groups.length; i++) if (state.parsed.groups[i].id === gid) return state.parsed.groups[i];
    return null;
  }

  /* ============================== 编辑事件 ============================== */
  var draftTimer = null, validateTimer = null;
  function setEdit(sid, val) {
    var slot = state.slotById[sid];
    if (!slot) return;
    var base = baseVal(slot);
    if (val === base) delete state.edits[sid];
    else state.edits[sid] = val;
    markSlot(slot);
    scheduleDraft();
    scheduleValidate();
  }
  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 500);
  }
  function draftKey() {
    if (!state.parsed) return '';
    if (state.isGithub) return 'gh:' + state.cfg.owner + '/' + state.cfg.repo + '@' + state.cfg.branch + ':' + state.path;
    return 'local:' + state.localName + ':' + state.origDoc.length;
  }
  function saveDraft() {
    var key = draftKey(); if (!key) return;
    var n = dirtyCount();
    try {
      if (!n) { localStorage.removeItem(LS_DRAFT); return; }
      var sd = {
        key: key, edits: state.edits,
        doc: state.doc !== state.origDoc ? state.doc : '',
        structN: state.structN, bakedN: state.bakedN, ts: Date.now()
      };
      try { localStorage.setItem(LS_DRAFT, JSON.stringify(sd)); }
      catch (e1) {
        // 含块操作后的整份文档可能超出本地存储配额：退而只存文字改动
        if (!sd.doc) throw e1;
        sd.doc = ''; sd.structN = 0; sd.bakedN = 0;
        localStorage.setItem(LS_DRAFT, JSON.stringify(sd));
      }
    } catch (e) { /* 忽略存储配额错误 */ }
  }
  function clearDraft() { try { localStorage.removeItem(LS_DRAFT); } catch (e) { } }

  function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(runValidate, 450);
  }
  function runValidate() {
    var chip = $('chipCheck');
    if (!state.parsed || !dirtyCount()) { chip.style.display = 'none'; return 'idle'; }
    var res;
    try {
      var doc = buildDoc();
      res = CORE.syntaxCheck(doc);
    } catch (e) { res = { ok: false, message: String(e && e.message || e) }; }
    chip.style.display = '';
    if (res.ok) { chip.className = 'chipstat ok'; chip.textContent = '✓ 脚本语法通过'; }
    else { chip.className = 'chipstat err'; chip.textContent = '✗ 语法错误：' + String(res.message || '').slice(0, 60); }
    return res.ok;
  }

  function buildDoc() {
    if (!state.parsed || !dirtyCount()) return state.doc;
    if (!editCount()) return state.doc;
    return CORE.applyEdits(state.doc, state.parsed.slots, state.edits);
  }

  /* ============================== 内容块操作 ============================== */
  function containerOfGroup(cid) {
    var c = CORE.containerById(state.parsed, cid);
    return c ? c.groupId : '';
  }
  /**
   * 应用一次结构操作（上移 / 下移 / 复制 / 删除 / 新增）。
   * 管线：先把未写回的文字改动烘焙进 state.doc → 在当前文档上规划块操作 → 校验语法 → 重新解析 → 重绘。
   * 结构操作直接改写 state.doc（不再是单纯的文字替换），所以统一计入改动数，撤销走「撤销全部」。
   */
  function applyStructOp(op) {
    if (!state.parsed) return false;
    var gid = '';
    if (op.cid) gid = containerOfGroup(op.cid);
    if (!gid && op.blockId) {
      var bb = CORE.blockById(state.parsed, op.blockId);
      if (bb) gid = containerOfGroup(bb.cid);
    }
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var ec = editCount();
    var cur = ec ? CORE.applyEdits(state.doc, state.parsed.slots, state.edits) : state.doc;
    var parsedCur = ec ? CORE.parseCourseware(cur) : state.parsed;
    var plan, next;
    try {
      plan = CORE.planBlockOp(cur, parsedCur, op);
      next = CORE.applyChanges(cur, plan.changes);
    } catch (e) {
      toast((e && e.message) || '操作失败', 'err');
      return false;
    }
    var nextParsed;
    try {
      nextParsed = CORE.parseCourseware(next);
    } catch (e) {
      toast('操作后的页面无法解析，已取消：' + ((e && e.message) || ''), 'err');
      return false;
    }
    var sc = CORE.syntaxCheck(next);
    if (!sc.ok) {
      toast('这个操作会破坏脚本语法，已取消：' + (sc.message || ''), 'err');
      return false;
    }
    state.bakedN += ec;
    state.edits = {};
    state.doc = next;
    state.parsed = nextParsed;
    state.structN += 1;
    if (gid) state.openBlocks[gid] = true;
    renderAll();
    if (scrollY) window.scrollTo(0, scrollY);
    clearTimeout(validateTimer);
    clearTimeout(draftTimer);
    setStatus(plan.label + '成功 · 共 ' + dirtyCount() + ' 处改动（内容块的改动可用「撤销全部」恢复整份文件）');
    scheduleDraft();
    runValidate();
    return true;
  }
  function blockOp(type, bid) {
    if (!state.parsed) return;
    var b = CORE.blockById(state.parsed, bid);
    if (!b) { toast('找不到这一块，请重新打开课件后再试', 'err'); return; }
    if (type === 'up' || type === 'down') {
      applyStructOp({ type: 'move', blockId: bid, dir: type === 'up' ? -1 : 1 });
    } else if (type === 'dup') {
      applyStructOp({ type: 'duplicate', blockId: bid });
    } else if (type === 'del') {
      var warn = '';
      if (b.hasHook) warn += '\n⚠ 这一块含交互标记（data-act / onclick 等），删除后对应的点击、拖拽或输入逻辑可能失效。';
      if (b.hasId) warn += '\n⚠ 这一块含 id 属性，脚本可能通过 id 引用它，删除后可能影响交互。';
      if (!window.confirm('确定删除第 ' + (b.idx + 1) + ' 块「' + (b.preview || b.desc) + '」？' + warn + '\n\n删除会立即写入待提交内容；点「撤销全部」可恢复整份文件。')) return;
      applyStructOp({ type: 'remove', blockId: bid });
    } else if (type === 'add') {
      openInsertDialog(b.cid, bid);
    }
  }

  /* ---------- “新增一块”对话框 ---------- */
  var ins = null;
  function insertTemplates(c) {
    var opts = [];
    if (c.kind === 'cards') {
      c.blocks.forEach(function (b, i) {
        var label = '仿照第 ' + (i + 1) + ' 张（' + b.kindLabel + (b.preview ? ' · ' + b.preview.slice(0, 20) : '') + '）';
        opts.push({ value: b.id, label: label });
      });
      opts.push({ value: '__card', label: '空白卡片（沿用第 1 张的字段，文字留空）' });
      return opts;
    }
    c.blocks.forEach(function (b, i) {
      var label = '仿照第 ' + (i + 1) + ' 块（' + b.desc + '）' + (b.preview ? ' · ' + b.preview.slice(0, 18) : ' · 原样复制');
      opts.push({ value: b.id, label: label });
    });
    if (c.kind !== 'brief') {
      Object.keys(CORE.BLANK_DEFS).forEach(function (k) { opts.push({ value: k, label: CORE.BLANK_DEFS[k].label }); });
    }
    return opts;
  }
  function insertFields(c, tplId) {
    if (c.kind === 'brief') return [{ label: '段落内容（可用 <em> 强调、<b> 加粗）', value: '' }];
    if (c.kind === 'cards') {
      var blank = !tplId || tplId === '__card';
      var tb = blank ? (c.blocks[0] || null) : CORE.blockById(state.parsed, tplId);
      if (!tb) return [];
      var cf = [];
      (tb.fields || []).forEach(function (f) {
        if (!f.edit || f.dyn) return;
        if (f.kind === 'str') cf.push({ label: f.label, value: blank ? '' : f.value });
        else if (f.kind === 'strarr') cf.push({ label: f.label, value: blank ? '' : f.items.map(function (x) { return x.value; }).join('\n') });
      });
      return cf;
    }
    if (CORE.BLANK_DEFS[tplId]) return CORE.BLANK_DEFS[tplId].fields.map(function (f) { return { label: f, value: '' }; });
    var b = CORE.blockById(state.parsed, tplId);
    if (!b) return [];
    return b.texts.map(function (t) { return { label: t.label, value: t.value }; });
  }
  function openInsertDialog(cid, afterId) {
    var c = CORE.containerById(state.parsed, cid);
    if (!c) { toast('找不到要插入的位置', 'err'); return; }
    var tpls = insertTemplates(c);
    ins = { cid: cid, afterId: afterId || '', tplId: tpls.length ? tpls[0].value : '', c: c };
    renderInsertDialog();
    $('dlgInsert').showModal();
    setTimeout(function () {
      var tas = $('inFields').querySelectorAll('textarea');
      for (var i = 0; i < tas.length; i++) autoGrow(tas[i]);
      if (tas.length) tas[0].focus();
    }, 60);
  }
  function renderInsertDialog() {
    if (!ins) return;
    var c = ins.c;
    var after = ins.afterId ? CORE.blockById(state.parsed, ins.afterId) : null;
    var tpls = insertTemplates(c);
    var html = '<div class="insmeta">容器：<b>' + esc(containerLabel(c)) + '</b>（共 ' + c.blocks.length + ' 块） · 位置：' +
      (after ? '第 ' + (c.blocks.indexOf(after) + 1) + ' 块之后' : '末尾') + '</div>';
    if (tpls.length) {
      html += '<label class="insrow"><span>样式模板</span><select class="in" id="inTpl">' +
        tpls.map(function (o) { return '<option value="' + escAttr(o.value) + '"' + (o.value === ins.tplId ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('') +
        '</select></label>';
    }
    html += '<div id="inFields" class="infields"></div><div id="inWarn" class="inswarn"></div>';
    $('inBody').innerHTML = html;
    var tplSel = $('inTpl');
    if (tplSel) tplSel.addEventListener('change', function () { ins.tplId = tplSel.value; renderInsertFields(); });
    renderInsertFields();
  }
  function renderInsertFields() {
    if (!ins) return;
    var c = ins.c, tplId = ins.tplId;
    var fs = insertFields(c, tplId);
    var tplBlk = tplId && !CORE.BLANK_DEFS[tplId] ? CORE.blockById(state.parsed, tplId) : null;
    var box = $('inFields');
    if (!fs.length) {
      box.innerHTML = '<div class="inshint">这一块不含可编辑文字，将按原样复制一份。</div>';
    } else {
      box.innerHTML = (tplBlk ? '<div class="inshint">已按模板块的文字预填，直接改文字即可；清空某一栏会删掉对应的文字。</div>' : '') +
        fs.map(function (f, i) {
          return '<label class="insfield"><span class="chip">' + esc(f.label) + '</span>' +
            '<textarea class="in ta" data-ins-f="' + i + '" rows="2" spellcheck="false">' + esc(f.value) + '</textarea></label>';
        }).join('');
      var tas = box.querySelectorAll('textarea');
      for (var k = 0; k < tas.length; k++) autoGrow(tas[k]);
    }
    var warn = '';
    if (tplBlk) {
      if (tplBlk.hasHole) warn += '⚠ 模板块含 ${…} 动态片段：插入后的新块里这部分会变成本字面文字，不再随参数变化。\n';
      if (tplBlk.hasHook) warn += '⚠ 模板块含交互标记（data-act / onclick 等）：复制后可能与原块共用同一交互目标，请检查。\n';
      if (tplBlk.hasId) warn += '⚠ 模板块含 id 属性：复制后会出现重复 id，建议插入后手动调整。\n';
    }
    $('inWarn').textContent = warn;
    $('inLeft').textContent = '确认后会立即写入待提交内容';
    $('inGo').disabled = false; $('inGo').textContent = '插入';
  }
  function doInsert() {
    if (!ins) return;
    var c = ins.c;
    var tas = $('inFields').querySelectorAll('[data-ins-f]');
    var texts = [];
    for (var i = 0; i < tas.length; i++) texts.push(tas[i].value);
    var tplId = c.kind === 'brief' ? '' : ins.tplId;
    var raw;
    try { raw = CORE.buildInsertRaw(state.parsed, ins.cid, tplId, texts); }
    catch (e) { toast('生成内容失败：' + ((e && e.message) || e), 'err'); return; }
    if (!raw || !raw.trim()) { toast('请先填写要新增的内容', 'err'); return; }
    var op = { type: 'insert', cid: ins.cid, afterId: ins.afterId || null, raw: raw };
    if (applyStructOp(op)) {
      $('dlgInsert').close();
      ins = null;
      toast('已新增一块', 'ok');
    }
  }

  /* 编辑器事件委托 */
  function bindEditor() {
    var ed = $('editor');

    ed.addEventListener('input', function (e) {
      var t = e.target;
      if (t.hasAttribute && t.hasAttribute('data-in')) {
        autoGrow(t);
        setEdit(t.getAttribute('data-in'), t.value);
        return;
      }
      var rich = t.closest ? t.closest('[data-rich]') : null;
      if (rich) {
        setEdit(rich.getAttribute('data-rich'), sanitizeRich(rich.innerHTML));
      }
    });

    ed.addEventListener('keydown', function (e) {
      var rich = e.target.closest ? e.target.closest('[data-rich]') : null;
      if (rich && e.key === 'Enter') { e.preventDefault(); return; }
      if (rich && (e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'i')) {
        e.preventDefault();
        document.execCommand(e.key === 'i' ? 'italic' : 'bold');
        setEdit(rich.getAttribute('data-rich'), sanitizeRich(rich.innerHTML));
      }
    });

    ed.addEventListener('paste', function (e) {
      var rich = e.target.closest ? e.target.closest('[data-rich]') : null;
      if (!rich) return;
      e.preventDefault();
      var text = (e.clipboardData || window.clipboardData).getData('text/plain') || '';
      text = text.replace(/\s*\n\s*/g, ' ');
      document.execCommand('insertText', false, text);
    });

    ed.addEventListener('mousedown', function (e) {
      var rt = e.target.closest ? e.target.closest('.rt') : null;
      if (rt) e.preventDefault(); // 保持富文本选区
    });

    ed.addEventListener('click', function (e) {
      var bop = e.target.closest ? e.target.closest('[data-bop]') : null;
      if (bop) {
        if (!bop.disabled) blockOp(bop.getAttribute('data-bop'), bop.getAttribute('data-bid'));
        return;
      }
      var badd = e.target.closest ? e.target.closest('[data-blk-add]') : null;
      if (badd) { openInsertDialog(badd.getAttribute('data-blk-add'), ''); return; }
      var btg = e.target.closest ? e.target.closest('[data-blk-toggle]') : null;
      if (btg) {
        var tgid = btg.getAttribute('data-blk-toggle');
        state.openBlocks[tgid] = !state.openBlocks[tgid];
        var sy = window.scrollY || window.pageYOffset || 0;
        renderAll();
        if (sy) window.scrollTo(0, sy);
        return;
      }
      var rt = e.target.closest ? e.target.closest('.rt') : null;
      if (rt) {
        var field = rt.closest('.field');
        var rich = field.querySelector('[data-rich]');
        rich.focus();
        var cmd = rt.getAttribute('data-rt');
        try {
          if (cmd === 'em') document.execCommand('italic');
          else if (cmd === 'b') document.execCommand('bold');
          else document.execCommand('removeFormat');
        } catch (err) { }
        setEdit(rich.getAttribute('data-rich'), sanitizeRich(rich.innerHTML));
        return;
      }
      var rv = e.target.closest ? e.target.closest('[data-rv]') : null;
      if (rv) {
        var sid = rv.getAttribute('data-rv');
        var slot = state.slotById[sid];
        if (!slot) return;
        delete state.edits[sid];
        var row = rv.closest('.field');
        // 回填控件原值
        var inp = row.querySelector('[data-in]');
        if (inp) inp.value = baseVal(slot);
        var richEl = row.querySelector('[data-rich]');
        if (richEl) richEl.innerHTML = baseVal(slot);
        if (inp && inp.tagName === 'TEXTAREA') autoGrow(inp);
        markSlot(slot);
        scheduleDraft(); scheduleValidate();
        return;
      }
      var fold = e.target.closest ? e.target.closest('[data-fold]') : null;
      if (fold) {
        var card = fold.closest('.card');
        card.classList.toggle('collapsed');
        fold.textContent = card.classList.contains('collapsed') ? '▸' : '▾';
        return;
      }
    });
  }

  /* ============================== 侧栏：搜索与过滤 ============================== */
  function applyFilter() {
    if (!state.parsed) return;
    var q = state.filter;
    var shown = 0;
    var rows = $('editor').querySelectorAll('.field');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var slot = state.slotById[row.getAttribute('data-sid')];
      if (!slot) continue;
      var ok = true;
      if (state.onlyDirty && editCount() > 0 && !hasEdit(slot.id)) ok = false;
      if (ok && q) {
        var hay = (slot.label + ' ' + slot.ctx + ' ' + getVal(slot)).toLowerCase();
        if (hay.indexOf(q) < 0) ok = false;
      }
      row.style.display = ok ? '' : 'none';
      if (ok) shown++;
    }
    var cards = $('editor').querySelectorAll('.card');
    for (var c = 0; c < cards.length; c++) {
      var card = cards[c];
      var vis = 0;
      var fr = card.querySelectorAll('.field');
      for (var k = 0; k < fr.length; k++) if (fr[k].style.display !== 'none') vis++;
      card.style.display = vis ? '' : 'none';
      var gid = card.getAttribute('data-gid');
      var nav = document.querySelector('.nav-item[data-gid="' + gid + '"]');
      if (nav) nav.style.display = vis ? '' : 'none';
    }
    $('qcount').textContent = (q || state.onlyDirty) ? ('匹配 ' + shown + ' 处') : '';
  }

  /* ============================== 打开文档 ============================== */
  function openDoc(opts) {
    // opts: {doc, path, dir, sha, isGithub, localName}
    setStatus('正在解析文字结构…');
    var doc = opts.doc.replace(/^\uFEFF/, '');
    var parsed;
    try {
      parsed = CORE.parseCourseware(doc);
    } catch (e) {
      console.error(e);
      toast('解析失败：' + (e && e.message), 'err');
      setStatus('解析失败');
      return;
    }
    state.doc = doc;
    state.origDoc = doc;
    state.path = opts.path || '';
    state.dir = opts.dir || '';
    state.sha = opts.sha || '';
    state.isGithub = !!opts.isGithub;
    state.localName = opts.localName || '';
    state.parsed = parsed;
    state.edits = {};
    state.structN = 0; state.bakedN = 0;
    state.openBlocks = {};
    state.filter = ''; state.onlyDirty = false;
    $('q').value = ''; $('onlyDirty').checked = false;

    // 草稿恢复（文字改动，以及写入了块操作的整份文档）
    var key = draftKey();
    try {
      var rawDraft = localStorage.getItem(LS_DRAFT);
      if (rawDraft) {
        var d = JSON.parse(rawDraft);
        if (d && d.key === key) {
          var restoreDoc = (d.doc && d.doc !== state.doc) ? d.doc : '';
          var targetParsed = parsed;
          if (restoreDoc) {
            try { targetParsed = CORE.parseCourseware(restoreDoc); } catch (eR) { restoreDoc = ''; }
          }
          var valid = {};
          if (d.edits) targetParsed.slots.forEach(function (s) {
            if (Object.prototype.hasOwnProperty.call(d.edits, s.id)) valid[s.id] = d.edits[s.id];
          });
          var sn = restoreDoc ? Math.max(1, Number(d.structN) || 0) : 0;
          var bn = restoreDoc ? (Number(d.bakedN) || 0) : 0;
          var vn = Object.keys(valid).length + sn + bn;
          if (vn > 0 && window.confirm('检测到上次未提交的修改（' + vn + ' 处），是否恢复？')) {
            if (restoreDoc) {
              state.doc = restoreDoc; state.parsed = targetParsed;
              state.structN = sn; state.bakedN = bn;
            }
            state.edits = valid;
          } else if (vn > 0) {
            clearDraft();
          }
        }
      }
    } catch (e) { }

    renderAll();
    updateFileMeta();
    setStatus('已载入 · 共 ' + parsed.slots.length + ' 处可编辑文字' +
      (parsed.meta.blocks ? ' · ' + parsed.meta.blocks + ' 个内容块' : '') +
      (parsed.meta.stationCount ? ' · ' + parsed.meta.stationCount + ' 个页面/站' : ''));
    window.scrollTo(0, 0);
    $('chipCheck').style.display = 'none';
    if (state.isGithub) {
      state.cfg.lastPath = state.path; saveCfg();
    }
    if (dirtyCount()) scheduleValidate();
  }

  function updateFileMeta() {
    var p = state.parsed; if (!p) return;
    var name = state.isGithub ? state.path : state.localName;
    var dirLabel = state.isGithub ? (state.dir || '根目录') : '本地文件';
    var pages = state.isGithub ? pagesUrl() : '';
    var html = '<b>' + esc(name) + '</b><span class="sep">·</span>' + p.slots.length + ' 处文字' +
      (p.meta.blocks ? '<span class="sep">·</span>' + p.meta.blocks + ' 个内容块' : '') + '<span class="sep">·</span>' + fmtSize(state.doc.length) +
      (pages ? '<span class="sep">·</span><a href="' + escAttr(pages) + '" target="_blank" rel="noopener">线上页面 ↗</a>' : '');
    if (state.isGithub) $('fileMeta').innerHTML = html;
    else $('fileMetaLocal').innerHTML = html;
  }
  function pagesUrl() {
    if (!state.isGithub) return '';
    return 'https://' + state.cfg.owner.toLowerCase() + '.github.io/' + state.cfg.repo + '/' + (state.dir ? state.dir + '/' : '');
  }
  function pagesBase() {
    if (!state.isGithub) return '';
    return 'https://' + state.cfg.owner.toLowerCase() + '.github.io/' + state.cfg.repo + '/' + (state.dir ? state.dir + '/' : '');
  }

  /* ============================== 预览 / 下载 / 校验 / 撤销 ============================== */
  function doPreview() {
    if (!state.parsed) return;
    var doc = buildDoc();
    if (state.isGithub) {
      var base = pagesBase();
      if (base && !/<base\b/i.test(doc)) {
        doc = doc.replace(/<head(\s[^>]*)?>/i, function (m) { return m + '\n<base href="' + base + '">'; });
      }
    }
    var blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var w = window.open(url, '_blank');
    if (!w) toast('浏览器拦截了新标签页，请允许弹出窗口', 'err');
    else setStatus('已在新标签页打开改动后的课件（离线预览：若课件引用外部资源，请以 GitHub 模式预览）');
    setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
  }
  function doDownload() {
    if (!state.parsed) return;
    var doc = buildDoc();
    var name = state.isGithub ? (state.dir ? state.dir + '-' : '') + (state.path.split('/').pop() || 'index.html') : (state.localName || 'index.html');
    var blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    setStatus('已下载：' + name + '（' + dirtyCount() + ' 处改动已写入）');
  }
  function doUndoAll() {
    if (!dirtyCount()) return;
    var n = dirtyCount();
    var hasStruct = (state.structN + state.bakedN) > 0;
    if (!window.confirm('放弃全部 ' + n + ' 处修改' + (hasStruct ? '（包括已写入的新增 / 删除 / 复制 / 调序内容块）' : '') + '？')) return;
    state.doc = state.origDoc;
    try { state.parsed = CORE.parseCourseware(state.origDoc); } catch (e) { }
    state.edits = {};
    state.structN = 0; state.bakedN = 0;
    clearDraft();
    renderAll();
    $('chipCheck').style.display = 'none';
    toast('已撤销全部修改');
    setStatus('已恢复为原始内容');
  }

  /* ============================== GitHub ============================== */
  function loadCfg() {
    try {
      var raw = localStorage.getItem(LS_CFG);
      if (raw) {
        var c = JSON.parse(raw);
        ['owner', 'repo', 'branch', 'token', 'remember', 'lastPath', 'auth'].forEach(function (k) {
          if (c[k] !== undefined) state.cfg[k] = c[k];
        });
      }
    } catch (e) { }
    // 支持「免输入书签」：链接形如 …/#token=github_pat_xxx，读入后立即从地址栏抹掉
    var ht = importHashToken();
    if (ht) { state.cfg.token = ht; state.cfg.remember = true; state.cfg.auth = 'pat'; saveCfg(); }
    $('fRepo').value = state.cfg.owner + '/' + state.cfg.repo;
    $('fBranch').value = state.cfg.branch;
    $('fToken').value = state.cfg.token || '';
    $('fRemember').checked = !!state.cfg.remember;
    syncTokenLink();
    refreshLoginUI();
  }
  function saveCfg() {
    var c = {
      owner: state.cfg.owner, repo: state.cfg.repo, branch: state.cfg.branch,
      token: state.cfg.remember ? state.cfg.token : '', remember: !!state.cfg.remember,
      lastPath: state.cfg.lastPath || '', auth: state.cfg.auth || ''
    };
    try { localStorage.setItem(LS_CFG, JSON.stringify(c)); } catch (e) { }
  }
  function readForm() {
    var prevTok = state.cfg.token;
    var repo = ($('fRepo').value || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    var parts = repo.split('/');
    if (parts.length < 2 || !parts[0] || !parts[1]) { toast('仓库格式应为 用户名/仓库名，例如 Andrew-Pei/scitech-edu', 'err'); return false; }
    state.cfg.owner = parts[0]; state.cfg.repo = parts[1];
    state.cfg.branch = ($('fBranch').value || 'main').trim();
    state.cfg.token = ($('fToken').value || '').trim();
    if (state.cfg.token !== prevTok) state.cfg.auth = state.cfg.token ? 'pat' : '';
    state.cfg.remember = $('fRemember').checked;
    saveCfg();
    refreshLoginUI();
    syncTokenLink();
    return true;
  }

  /* ---------- 登录：记住 / 免输入书签 / 设备码一键登录 ---------- */
  function loadOauth() {
    try {
      var o = JSON.parse(localStorage.getItem(LS_OAUTH) || 'null');
      if (o && o.relay) { OAUTH.relay = String(o.relay).replace(/\/+$/, ''); OAUTH.clientId = String(o.clientId || '').trim(); }
    } catch (e) { }
  }
  function refreshLoginUI() {
    var has = !!state.cfg.token, on = !!OAUTH.relay;
    $('btnLogin').style.display = on ? '' : 'none';
    $('lnkOauth').style.display = on ? 'none' : '';
    $('btnForget').style.display = has ? '' : 'none';
    var w = $('whoami');
    if (has) {
      w.style.display = '';
      w.textContent = '● 已登录 · ' + (state.cfg.auth === 'oauth' ? 'GitHub 授权' : 'Token') + (state.cfg.remember ? '（已记住）' : '（未记住）');
    } else {
      w.style.display = 'none';
    }
  }
  /* 「创建 Token ↗」链接：按当前仓库所有者预填 GitHub 的细粒度 Token 创建页 */
  function syncTokenLink() {
    var owner = (($('fRepo').value || '').trim().split('/')[0] || state.cfg.owner || 'Andrew-Pei').replace(/[^A-Za-z0-9-]/g, '') || 'Andrew-Pei';
    $('lnkNewToken').href = 'https://github.com/settings/personal-access-tokens/new' +
      '?name=' + encodeURIComponent('courseware-editor') +
      '&description=' + encodeURIComponent('课件编辑器：编辑单文件 HTML 课件并提交到 GitHub') +
      '&target_name=' + encodeURIComponent(owner) + '&expires_in=90&contents=write';
  }
  function importHashToken() {
    var m = /[#&](?:token|t)=([^&]+)/.exec(location.hash || '');
    if (!m) return '';
    var tok = '';
    try { tok = decodeURIComponent(m[1]).trim(); } catch (e) { return ''; }
    if (!/^(github_pat_|ghp_|gho_|ghu_|ghs_)/.test(tok)) return '';
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
    return tok;
  }
  function forgetLogin() {
    state.cfg.token = ''; state.cfg.auth = '';
    $('fToken').value = '';
    saveCfg();
    state.connected = false;
    refreshLoginUI();
    toast('已退出登录，本浏览器不再保存凭据', 'ok');
    setStatus('已退出登录');
  }
  function makeBookmark() {
    if (!state.cfg.token) { toast('还没有登录：先粘贴 Token 或点「用 GitHub 登录」', 'err'); return; }
    if (!/^https?:$/.test(location.protocol)) { toast('免输入书签只在网页版（http/https 打开）里可用', 'err'); return; }
    var url = location.origin + location.pathname + '#token=' + encodeURIComponent(state.cfg.token);
    var inp = $('bmUrl'); inp.value = url; inp.focus(); inp.select();
    var okMsg = function () { toast('已复制免输入书签链接（等同于 Token，请勿外传）', 'ok'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(okMsg, function () { toast('已生成，请按 Ctrl+C 复制'); });
    else toast('已生成，请按 Ctrl+C 复制');
  }
  function openOauthSetup() {
    $('oaRelay').value = OAUTH.relay || '';
    $('oaClient').value = OAUTH.clientId || '';
    $('oaMsg').textContent = '';
    $('dlgOauth').showModal();
  }
  function saveOauthSetup(clear) {
    var relay = clear ? '' : ($('oaRelay').value || '').trim().replace(/\/+$/, '');
    var cid = clear ? '' : ($('oaClient').value || '').trim();
    if (relay && !/^https:\/\/\S+$/i.test(relay) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(relay)) {
      $('oaMsg').textContent = '中转地址需以 https:// 开头（本机调试可用 http://localhost:端口）'; return;
    }
    if (relay && !cid) { $('oaMsg').textContent = '请填写 OAuth App 的 Client ID'; return; }
    OAUTH.relay = relay; OAUTH.clientId = cid;
    try { localStorage.setItem(LS_OAUTH, JSON.stringify({ relay: relay, clientId: cid })); } catch (e) { }
    refreshLoginUI();
    $('dlgOauth').close();
    toast(relay ? '已启用「用 GitHub 登录」' : '已清除一键登录设置', 'ok');
  }

  /* 设备码登录（RFC 8628）：POST {relay}/device/code → 用户到 GitHub 输入 user_code → 轮询 {relay}/device/token */
  var login = { timer: null, gen: 0, deviceCode: '', interval: 5, expiresAt: 0, cancelled: false };
  function loginStop() {
    clearTimeout(login.timer); login.timer = null; login.gen++; login.cancelled = true;
  }
  function loginFail(msg) {
    clearTimeout(login.timer); login.timer = null; login.cancelled = true;
    $('lgMsg').textContent = msg;
    $('lgLeft').textContent = '登录未完成';
    $('lgCancel').textContent = '关闭';
    setStatus('登录未完成：' + msg);
  }
  async function startLogin() {
    if (!OAUTH.relay) { openOauthSetup(); return; }
    loginStop();
    var gen = login.gen;
    setStatus('正在向 GitHub 申请一次性登录代码…');
    var d = null;
    try {
      var res = await fetch(OAUTH.relay + '/device/code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ client_id: OAUTH.clientId, scope: 'public_repo' })
      });
      try { d = await res.json(); } catch (e) { d = null; }
      if (!res.ok || !d || d.error || !d.device_code) throw new Error((d && (d.error_description || d.error)) || ('HTTP ' + res.status));
    } catch (e) {
      setStatus('申请登录代码失败');
      window.alert('无法通过登录中转申请登录代码：' + e.message + '\n\n请检查：\n① 顶部「一键登录设置」里的中转地址和 Client ID 是否正确；\n② 中转的 ALLOWED_ORIGINS 是否包含 ' + location.origin + '；\n③ 中转是否已部署成功。\n\n也可以直接用 Token 方式登录。');
      return;
    }
    if (gen !== login.gen) return;
    login.deviceCode = d.device_code;
    login.interval = Math.max(5, Number(d.interval) || 5);
    login.expiresAt = Date.now() + (Number(d.expires_in) || 900) * 1000;
    login.cancelled = false;
    $('lgCode').textContent = d.user_code;
    $('lgOpen').href = d.verification_uri || 'https://github.com/login/device';
    $('lgMsg').textContent = '';
    $('lgCancel').textContent = '取消';
    $('lgLeft').textContent = '等待你在 GitHub 页面授权…（代码 ' + Math.round((Number(d.expires_in) || 900) / 60) + ' 分钟内有效）';
    if (!$('dlgLogin').open) $('dlgLogin').showModal();
    setStatus('等待 GitHub 授权：请在授权页输入代码 ' + d.user_code + ' …');
    login.timer = setTimeout(function () { pollLogin(gen); }, login.interval * 1000);
  }
  async function pollLogin(gen) {
    if (gen !== login.gen || login.cancelled) return;
    if (Date.now() > login.expiresAt) { loginFail('代码已过期，请重新点「用 GitHub 登录」'); return; }
    var d = null, netErr = false;
    try {
      var res = await fetch(OAUTH.relay + '/device/token', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ client_id: OAUTH.clientId, device_code: login.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
      });
      try { d = await res.json(); } catch (e) { d = null; }
    } catch (e) { netErr = true; }
    if (gen !== login.gen || login.cancelled) return;
    if (d && d.access_token) { loginDone(d.access_token); return; }
    var err = (d && d.error) || '';
    if (netErr) { $('lgMsg').textContent = '网络抖动，重试中…'; }
    else if (err === 'authorization_pending') { $('lgMsg').textContent = ''; }
    else if (err === 'slow_down') { login.interval = Math.min(60, login.interval + 5); }
    else if (err === 'expired_token') { loginFail('代码已过期，请重新点「用 GitHub 登录」'); return; }
    else if (err === 'access_denied') { loginFail('你在 GitHub 页面拒绝了授权'); return; }
    else if (err === 'device_flow_disabled') { loginFail('这个 OAuth App 没启用 Device Flow，请在 GitHub 应用设置里勾选 Enable Device Flow'); return; }
    else if (err === 'incorrect_client_credentials') { loginFail('Client ID 不正确，请检查「一键登录设置」'); return; }
    else if (err) { loginFail('登录失败：' + (d.error_description || err)); return; }
    login.timer = setTimeout(function () { pollLogin(gen); }, login.interval * 1000);
  }
  function loginDone(tok) {
    clearTimeout(login.timer); login.timer = null; login.cancelled = true; login.gen++;
    state.cfg.token = tok; state.cfg.remember = true; state.cfg.auth = 'oauth';
    $('fToken').value = tok; $('fRemember').checked = true;
    saveCfg();
    refreshLoginUI();
    if ($('dlgLogin').open) $('dlgLogin').close();
    toast('GitHub 登录成功', 'ok');
    connect(false);
  }
  async function copyLoginCode() {
    var code = $('lgCode').textContent || '';
    try { await navigator.clipboard.writeText(code); toast('已复制代码 ' + code, 'ok'); }
    catch (e) { toast('请手动选中并复制上面的代码', 'err'); }
  }

  function ghHeaders(extra) {
    var h = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (state.cfg.token) h['Authorization'] = 'Bearer ' + state.cfg.token;
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }
  function explainGh(status, msg) {
    var m = '';
    if (status === 401) m = 'Token 无效或已过期，请重新生成并粘贴。';
    else if (status === 403) m = '没有写权限：请确认 Token 的 Contents 权限为 Read and write、仓库已勾选，且没有触发限流。';
    else if (status === 404) m = '找不到仓库 / 分支 / 文件：请检查仓库名、分支名和 Token 的可见范围。';
    else if (status === 409) m = '文件刚在别处被更新过（版本冲突）。请重新载入该文件后再改。';
    else if (status === 422) m = '提交被拒绝：文件 sha 不匹配，可能刚被更新过，请重新载入。';
    else m = 'GitHub 返回 ' + status + '。';
    if (msg) m += '（' + msg + '）';
    return m;
  }
  async function ghJson(url, opts) {
    var res = await fetch(API + url, {
      method: (opts && opts.method) || 'GET',
      headers: ghHeaders(opts && opts.headers),
      body: opts && opts.body,
      cache: 'no-store'
    });
    var data = null;
    try { data = await res.json(); } catch (e) { }
    if (!res.ok) {
      var err = new Error((data && data.message) || ('HTTP ' + res.status));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  /* 是否运行在 WorkBuddy 内置预览面板里（预览服务带 CSP，connect-src 不含 api.github.com） */
  function inPreviewPanel() {
    return /^https?:$/.test(location.protocol) && /\/static-html\//.test(location.pathname);
  }
  function connectFailMessage(detail) {
    var lines = [];
    if (inPreviewPanel()) {
      lines.push('你现在是在「内置预览面板」里打开本页面的，面板的安全策略（CSP）禁止访问 api.github.com，所以连不上 GitHub。');
      lines.push('解决办法：请用 Chrome / Edge 直接打开本文件（双击 课件编辑器.html，或把它拖进浏览器窗口），再点「连接并列出课件」。');
      lines.push('在这里也可以先用「本地文件」模式改字并下载。');
    } else {
      lines.push('无法连接 api.github.com（' + (detail || '网络错误') + '）。请检查：');
      lines.push('① 是否用 Chrome / Edge 直接打开的本文件（而不是在内置预览面板或别的受限窗口里）；');
      lines.push('② 本机网络能否访问 api.github.com（部分网络需要代理，可先在浏览器打开 https://api.github.com/ 看能否显示 JSON）；');
      lines.push('③ 若只是临时改字，也可以切到「本地文件」模式，改完点「下载 HTML」。');
    }
    return lines.join('\n');
  }

  async function connect(auto) {
    if (!auto) { if (!readForm()) return; }
    var o = state.cfg.owner, r = state.cfg.repo, b = state.cfg.branch;
    if (!state.cfg.token) { if (!auto) toast('请先粘贴 Token，或点「' + (OAUTH.relay ? '用 GitHub 登录' : '创建 Token ↗') + '」', 'err'); return; }
    setStatus('正在连接 GitHub：' + o + '/' + r + ' @ ' + b + ' …');
    try {
      var tree = await ghJson('/repos/' + o + '/' + r + '/git/trees/' + encodeURIComponent(b) + '?recursive=1');
      var files = (tree.tree || []).filter(function (t) { return t.type === 'blob' && /\.html?$/i.test(t.path); });
      // 只要每个目录里的入口页与课时版，忽略 assets 下的 html（一般没有）
      state.files = files;
      state.connected = true;
      // 尝试取导航页里的中文名
      state.titles = {};
      try {
        var resIdx = await fetch(API + '/repos/' + o + '/' + r + '/contents/index.html?ref=' + encodeURIComponent(b), { headers: ghHeaders({ 'Accept': 'application/vnd.github.raw' }), cache: 'no-store' });
        if (resIdx.ok) {
          var idx = await resIdx.text();
          var re = /href="\.\/([^"/]+)\/?"[\s\S]{0,240}?class="name"[^>]*>([^<]+)</g, m;
          while ((m = re.exec(idx))) state.titles[m[1]] = m[2].trim();
        }
      } catch (e) { }
      fillFileSelect();
      setStatus('已连接 · 找到 ' + files.length + ' 个 HTML 文件');
      if (!auto) toast('连接成功，共 ' + files.length + ' 个页面', 'ok');
      // 自动载入上次的文件
      if (state.cfg.lastPath && files.some(function (f) { return f.path === state.cfg.lastPath; })) {
        $('fFile').value = state.cfg.lastPath;
        loadFromGithub(state.cfg.lastPath);
      } else if (!auto && files.length) {
        var pick = files.filter(function (f) { return /(^|\/)index\.html$/i.test(f.path) && f.path.indexOf('/') > 0; })[0] || files[0];
        $('fFile').value = pick.path;
        loadFromGithub(pick.path);
      }
    } catch (e) {
      state.connected = false;
      if (e.status) {
        var msg = explainGh(e.status, e.message);
        setStatus('连接失败：' + msg);
        toast('连接失败', 'err');
        if (!auto) window.alert(msg);
      } else {
        var msg2 = connectFailMessage(e.message);
        setStatus('连接失败：无法连接 GitHub');
        toast('无法连接 GitHub', 'err');
        if (!auto) window.alert(msg2);
      }
    }
  }

  function fillFileSelect() {
    var sel = $('fFile');
    sel.innerHTML = '';
    var opt0 = document.createElement('option');
    opt0.value = ''; opt0.textContent = '— 选择要编辑的课件（' + state.files.length + '）—';
    sel.appendChild(opt0);
    state.files
      .slice()
      .sort(function (a, b) { return a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path); })
      .forEach(function (f) {
        var o = document.createElement('option');
        var seg = f.path.split('/');
        var dir = seg.length > 1 ? seg[0] : '';
        var title = state.titles[dir] || '';
        var base = seg[seg.length - 1];
        var label = (dir ? dir + ' · ' : '') + (title ? title + ' — ' : '') + base + '  (' + fmtSize(f.size || 0) + ')';
        o.value = f.path; o.textContent = label;
        sel.appendChild(o);
      });
  }

  async function loadFromGithub(path) {
    var f = state.files.filter(function (x) { return x.path === path; })[0];
    if (!f) { toast('文件不在列表中', 'err'); return; }
    var o = state.cfg.owner, r = state.cfg.repo, b = state.cfg.branch;
    setStatus('正在读取 ' + path + ' …');
    try {
      var res = await fetch(API + '/repos/' + o + '/' + r + '/contents/' + encPath(path) + '?ref=' + encodeURIComponent(b), {
        headers: ghHeaders({ 'Accept': 'application/vnd.github.raw' }), cache: 'no-store'
      });
      if (!res.ok) { var d = null; try { d = await res.json(); } catch (e) { } throw Object.assign(new Error(d && d.message || ('HTTP ' + res.status)), { status: res.status }); }
      var text = await res.text();
      var dir = path.indexOf('/') > 0 ? path.slice(0, path.indexOf('/')) : '';
      openDoc({ doc: text, path: path, dir: dir, sha: f.sha, isGithub: true });
    } catch (e) {
      var msg = e.status ? explainGh(e.status, e.message) : ('读取失败：' + e.message);
      setStatus('读取失败：' + msg);
      toast('读取失败', 'err');
    }
  }

  /* ---------- 提交 ---------- */
  function openCommitDialog() {
    if (!state.parsed || !dirtyCount() || !state.isGithub) return;
    var n = dirtyCount(), ec = editCount(), scn = state.structN + state.bakedN;
    var defMsg = '更新课件内容：' + (state.dir || state.path) + '（' + n + ' 处）';
    $('cmTitle').textContent = '提交到 GitHub';
    $('cmBody').innerHTML =
      '<p>将把 <code>' + esc(state.path) + '</code> 的新版本直接提交到 <b>' + esc(state.cfg.branch) + '</b> 分支，共 <b>' + n + ' 处</b>改动' +
      (scn ? '（文字 ' + ec + ' 处 + 内容块操作 ' + scn + ' 处）' : '') + '。</p>' +
      '<p>提交后 GitHub Pages 会自动重新部署（通常 1 分钟内生效）。</p>' +
      '<label style="display:block;color:var(--muted);font-size:12.5px">提交说明（Commit message）' +
      '<input class="in commitmsg" id="cmMsg" value="' + escAttr(defMsg) + '" spellcheck="false"></label>' +
      '<div id="cmErr"></div>';
    $('cmFoot').style.display = '';
    $('cmGo').style.display = ''; $('cmGo').disabled = false; $('cmGo').textContent = '提交并部署';
    $('cmCancel').textContent = '取消';
    $('cmLeft').textContent = '目标：' + state.cfg.owner + '/' + state.cfg.repo + ' @ ' + state.cfg.branch;
    $('dlgCommit').showModal();
    setTimeout(function () { var el = $('cmMsg'); if (el) el.focus(); }, 50);
  }
  async function doCommit() {
    var msg = ($('cmMsg') && $('cmMsg').value || '').trim() || '更新课件内容';
    var html = buildDoc();
    var sc = CORE.syntaxCheck(html);
    if (!sc.ok) {
      $('cmErr').innerHTML = '<div class="errbox">改动后的脚本存在语法错误，已阻止提交：' + esc(sc.message || '') + '</div>';
      return;
    }
    var o = state.cfg.owner, r = state.cfg.repo, b = state.cfg.branch;
    $('cmGo').disabled = true; $('cmGo').textContent = '提交中…';
    $('cmErr').innerHTML = '';
    try {
      var content = b64(new TextEncoder().encode(html));
      var data = await ghJson('/repos/' + o + '/' + r + '/contents/' + encPath(state.path), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg, content: content, sha: state.sha, branch: b })
      });
      state.sha = (data && data.content && data.content.sha) || state.sha;
      state.doc = html;
      state.origDoc = html;
      // 提交后的文件即新基线：重新解析，保证偏移量与最新 sha 一致
      try { state.parsed = CORE.parseCourseware(html); } catch (eP) { }
      state.edits = {};
      state.structN = 0; state.bakedN = 0;
      clearDraft();
      renderAll();
      $('chipCheck').style.display = 'none';
      var commitUrl = data && data.commit && data.commit.html_url;
      var pages = pagesUrl();
      $('cmTitle').textContent = '提交成功';
      $('cmBody').innerHTML =
        '<div class="okbox"><b>✓ 已提交到 ' + esc(b) + ' 分支。</b>' +
        (commitUrl ? '<br>提交记录：<a href="' + escAttr(commitUrl) + '" target="_blank" rel="noopener">' + esc(commitUrl) + '</a>' : '') +
        (pages ? '<br>线上页面：<a href="' + escAttr(pages) + '" target="_blank" rel="noopener">' + esc(pages) + '</a><br><span style="color:var(--muted)">GitHub Pages 通常 1 分钟内自动更新，可直接刷新线上页面看效果。</span>' : '') +
        '</div>';
      $('cmFoot').style.display = '';
      $('cmGo').style.display = 'none';
      $('cmCancel').textContent = '关闭';
      $('cmLeft').textContent = '已同步最新 sha，可以继续修改';
      setStatus('已提交到 GitHub：' + state.path);
      toast('已提交，Pages 稍后自动更新', 'ok');
    } catch (e) {
      var m = e.status ? explainGh(e.status, e.message) : ('提交失败（网络中断或浏览器拦截）：' + e.message);
      $('cmErr').innerHTML = '<div class="errbox">' + esc(m) + '</div>';
      $('cmGo').disabled = false; $('cmGo').textContent = '重试提交';
      toast('提交失败', 'err');
    }
  }

  /* ============================== 本地文件 ============================== */
  function loadLocalFile(file) {
    if (!file) return;
    var fr = new FileReader();
    setStatus('正在读取本地文件 ' + file.name + ' …');
    fr.onload = function () {
      openDoc({ doc: String(fr.result), path: file.name, dir: '', sha: '', isGithub: false, localName: file.name });
    };
    fr.onerror = function () { toast('读取本地文件失败', 'err'); };
    fr.readAsText(file, 'utf-8');
  }

  /* ============================== 初始化 ============================== */
  function bind() {
    // 来源切换
    $('srcTabs').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-src]'); if (!b) return;
      state.src = b.getAttribute('data-src');
      Array.prototype.forEach.call($('srcTabs').children, function (x) { x.classList.toggle('on', x === b); });
      $('paneGh').style.display = state.src === 'gh' ? 'inline-flex' : 'none';
      $('paneLocal').style.display = state.src === 'local' ? 'inline-flex' : 'none';
    });
    $('btnConnect').addEventListener('click', function () { connect(false); });
    $('fFile').addEventListener('change', function () { if (this.value) loadFromGithub(this.value); });
    $('fLocal').addEventListener('change', function () { loadLocalFile(this.files && this.files[0]); });
    $('fToken').addEventListener('keydown', function (e) { if (e.key === 'Enter') connect(false); });
    $('fRepo').addEventListener('input', syncTokenLink);

    // 登录相关
    $('btnLogin').addEventListener('click', startLogin);
    $('btnForget').addEventListener('click', function () { if (window.confirm('退出登录，并清除本浏览器里保存的凭据？')) forgetLogin(); });
    $('lnkOauth').addEventListener('click', function (e) { e.preventDefault(); openOauthSetup(); });
    $('lgCopy').addEventListener('click', copyLoginCode);
    $('lgCancel').addEventListener('click', function () { loginStop(); $('dlgLogin').close(); setStatus('已取消登录'); });
    $('dlgLogin').addEventListener('cancel', function () { loginStop(); setStatus('已取消登录'); });
    $('oaSave').addEventListener('click', function () { saveOauthSetup(false); });
    $('oaRelay').addEventListener('input', function () { $('oaMsg').textContent = ''; });
    $('oaClient').addEventListener('input', function () { $('oaMsg').textContent = ''; });
    $('oaClear').addEventListener('click', function () { saveOauthSetup(true); });
    $('oaClose').addEventListener('click', function () { $('dlgOauth').close(); });
    $('btnBookmark').addEventListener('click', makeBookmark);

    // 顶栏按钮
    $('btnPreview').addEventListener('click', doPreview);
    $('btnDownload').addEventListener('click', doDownload);
    $('btnUndoAll').addEventListener('click', doUndoAll);
    $('btnCommit').addEventListener('click', openCommitDialog);
    $('btnValidate').addEventListener('click', function () {
      if (!dirtyCount()) { toast('当前没有修改'); return; }
      clearTimeout(validateTimer);
      var ok = runValidate();
      if (ok) toast('校验通过：改动后的脚本可以正常解析', 'ok'); else toast('校验未通过，请看顶栏提示', 'err');
    });
    $('cmGo').addEventListener('click', doCommit);
    $('cmCancel').addEventListener('click', function () { $('dlgCommit').close(); });
    // 新增一块对话框
    $('inGo').addEventListener('click', doInsert);
    $('inCancel').addEventListener('click', function () { $('dlgInsert').close(); });
    $('inClose').addEventListener('click', function () { $('dlgInsert').close(); });
    $('dlgInsert').addEventListener('close', function () { ins = null; });
    $('inBody').addEventListener('input', function (e) {
      if (e.target && e.target.tagName === 'TEXTAREA') autoGrow(e.target);
    });
    $('btnHelp').addEventListener('click', function () { $('dlgHelp').showModal(); });
    $('helpClose').addEventListener('click', function () { $('dlgHelp').close(); });

    // 搜索与过滤
    $('q').addEventListener('input', function () { state.filter = this.value.trim().toLowerCase(); applyFilter(); });
    $('onlyDirty').addEventListener('change', function () { state.onlyDirty = this.checked; applyFilter(); });

    // 侧栏目录点击（平滑滚动）
    $('nav').addEventListener('click', function (e) {
      var a = e.target.closest('a[data-gid]'); if (!a) return;
      e.preventDefault();
      var card = document.getElementById('card-' + a.getAttribute('data-gid'));
      if (!card) return;
      if (card.classList.contains('collapsed')) {
        card.classList.remove('collapsed');
        var fb = card.querySelector('.foldbtn'); if (fb) fb.textContent = '▾';
      }
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    window.addEventListener('beforeunload', function (e) {
      if (dirtyCount() > 0) { e.preventDefault(); e.returnValue = ''; }
    });

    bindEditor();
  }

  function init() {
    EMPTY_HTML = $('editor').innerHTML;
    loadOauth();
    bind();
    loadCfg();
    refreshChrome();
    if (inPreviewPanel()) {
      $('envNotice').style.display = '';
    }
    // 有记住的 Token 时自动连接（预览面板里不必白试）
    if (state.cfg.token && !inPreviewPanel()) {
      connect(true).catch(function () { });
    } else if (inPreviewPanel()) {
      setStatus('预览面板中无法连接 GitHub：请先在 Chrome / Edge 里直接打开本文件；或切到「本地文件」模式');
    } else {
      setStatus('请粘贴一次 Token 并连接（可点「创建 Token ↗」一键预填），或切到「本地文件」直接选 index.html');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
