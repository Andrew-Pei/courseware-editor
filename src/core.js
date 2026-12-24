/*
 * 课件文字编辑器 · 核心（解析 / 回写 / 校验）
 * 浏览器与 Node 通用：window.CWCore 或 module.exports
 *
 * 设计原则：只替换被修改的文字片段，其余字节原样保留（不整文件重排、不 eval 课件脚本）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CWCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  var HOLE = '\u0000';
  var VOID_TAGS = {
    br: 1, img: 1, input: 1, meta: 1, link: 1, hr: 1, source: 1, area: 1, base: 1,
    col: 1, embed: 1, param: 1, track: 1, wbr: 1
  };
  var REGEX_KEYWORDS = {
    return: 1, typeof: 1, instanceof: 1, in: 1, of: 1, new: 1, delete: 1, void: 1,
    throw: 1, case: 1, do: 1, else: 1, yield: 1, await: 1
  };
  var ENTITY_MAP = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
    times: '\u00d7', divide: '\u00f7', middot: '\u00b7', rarr: '\u2192', larr: '\u2190',
    uarr: '\u2191', darr: '\u2193', harr: '\u2194', hellip: '\u2026', mdash: '\u2014',
    ndash: '\u2013', ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019',
    copy: '\u00a9', reg: '\u00ae', deg: '\u00b0', sup2: '\u00b2', sup3: '\u00b3',
    frac12: '\u00bd', plusmn: '\u00b1', ne: '\u2260', le: '\u2264', ge: '\u2265',
    asymp: '\u2248', infin: '\u221e', radic: '\u221a', alpha: '\u03b1', beta: '\u03b2',
    gamma: '\u03b3', delta: '\u03b4', Delta: '\u0394', pi: '\u03c0', sigma: '\u03c3',
    omega: '\u03c9', Omega: '\u03a9', mu: '\u03bc', check: '\u2713', cross: '\u2717'
  };

  /* ============================== 基础工具 ============================== */

  function isWs(c) {
    return c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff;
  }
  function isIdStartCode(c) {
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
  }
  function isIdPartCode(c) {
    return isIdStartCode(c) || (c >= 48 && c <= 57);
  }
  function isDigitCode(c) { return c >= 48 && c <= 57; }

  var RE_NUM = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/y;

  /* ============================== JS 词法扫描 ============================== */

  /**
   * 轻量 JS 词法器：只求“边界正确”，不构建 AST。
   * token: {type, start, end, value}   type: ident | num | str | tmpl | regex | punct | comment
   * start/end 为 src 内的偏移（外加 offset）。
   */
  function tokenize(src, offset) {
    offset = offset || 0;
    var toks = [];
    var i = 0, n = src.length, prev = 'op';
    while (i < n) {
      var c = src.charCodeAt(i);
      if (isWs(c)) { i++; continue; }
      // 注释
      if (c === 47) { // '/'
        var c1 = src.charCodeAt(i + 1);
        if (c1 === 47) {
          var nl = src.indexOf('\n', i + 2); if (nl < 0) nl = n;
          i = nl; continue;
        }
        if (c1 === 42) {
          var ce = src.indexOf('*/', i + 2); if (ce < 0) ce = n; else ce += 2;
          i = ce; continue;
        }
        if (prev === 'op') {
          // 尝试正则字面量
          var j = i + 1, inClass = false, closed = false, ok = true;
          while (j < n) {
            var rc = src.charCodeAt(j);
            if (rc === 92) { j += 2; continue; }
            if (rc === 10) { ok = false; break; }
            if (rc === 91) inClass = true;
            else if (rc === 93) inClass = false;
            else if (rc === 47 && !inClass) { j++; closed = true; break; }
            j++;
          }
          if (ok && closed) {
            // 吃掉 flags
            while (j < n && isIdPartCode(src.charCodeAt(j))) j++;
            toks.push({ type: 'regex', start: offset + i, end: offset + j });
            prev = 'value'; i = j; continue;
          }
        }
        toks.push({ type: 'punct', start: offset + i, end: offset + i + 1, value: '/' });
        prev = 'op'; i++; continue;
      }
      // 字符串
      if (c === 39 || c === 34) {
        var q = c, k = i + 1;
        while (k < n) {
          var sc = src.charCodeAt(k);
          if (sc === 92) { k += 2; continue; }
          if (sc === q) { k++; break; }
          if (sc === 10) break; // 未闭合（容错）
          k++;
        }
        toks.push({ type: 'str', start: offset + i, end: offset + k });
        prev = 'value'; i = k; continue;
      }
      // 模板字符串（整体作为一个 token，${} 内部跳过）
      if (c === 96) {
        var t = i + 1;
        while (t < n) {
          var tc = src.charCodeAt(t);
          if (tc === 92) { t += 2; continue; }
          if (tc === 36 && src.charCodeAt(t + 1) === 123) {
            t += 2; var d = 1;
            while (t < n && d > 0) {
              var hc = src.charCodeAt(t);
              if (hc === 39 || hc === 34 || hc === 96) {
                var hq = hc; t++;
                while (t < n) {
                  var pc = src.charCodeAt(t);
                  if (pc === 92) { t += 2; continue; }
                  if (pc === hq) { t++; break; }
                  t++;
                }
                continue;
              }
              if (hc === 123) d++;
              else if (hc === 125) d--;
              t++;
            }
            continue;
          }
          if (tc === 96) { t++; break; }
          t++;
        }
        toks.push({ type: 'tmpl', start: offset + i, end: offset + t });
        prev = 'value'; i = t; continue;
      }
      // 标识符
      if (isIdStartCode(c)) {
        var w = i + 1;
        while (w < n && isIdPartCode(src.charCodeAt(w))) w++;
        var word = src.slice(i, w);
        toks.push({ type: 'ident', start: offset + i, end: offset + w, value: word });
        prev = REGEX_KEYWORDS[word] ? 'op' : 'value';
        i = w; continue;
      }
      // 数字
      if (isDigitCode(c) || (c === 46 && isDigitCode(src.charCodeAt(i + 1)))) {
        RE_NUM.lastIndex = i;
        var m = RE_NUM.exec(src);
        var len = (m && m[0].length) ? m[0].length : 1;
        toks.push({ type: 'num', start: offset + i, end: offset + i + len });
        prev = 'value'; i += len; continue;
      }
      // 箭头 =>
      if (c === 61 && src.charCodeAt(i + 1) === 62) {
        toks.push({ type: 'punct', start: offset + i, end: offset + i + 2, value: '=>' });
        prev = 'op'; i += 2; continue;
      }
      toks.push({ type: 'punct', start: offset + i, end: offset + i + 1, value: src[i] });
      prev = (c === 41 || c === 93) ? 'value' : 'op';
      i++;
    }
    return toks;
  }

  /** 括号配对：返回 Int32Array，open→close、close→open */
  function matchPairs(toks) {
    var mp = new Int32Array(toks.length).fill(-1);
    var stack = [];
    for (var k = 0; k < toks.length; k++) {
      var t = toks[k];
      if (t.type !== 'punct') continue;
      var v = t.value;
      if (v === '(' || v === '[' || v === '{') stack.push(k);
      else if (v === ')' || v === ']' || v === '}') {
        var open = stack.pop();
        if (open !== undefined) { mp[open] = k; mp[k] = open; }
      }
    }
    return mp;
  }

  /* ============================== JS 字符串字面量解码 ============================== */

  /**
   * 把 str/tmpl token 的解码内容还原出来，并给出“解码位置 → 源码绝对位置”的边界映射。
   * 模板字面量里的 ${...} 以一个占位符 \u0000 表示（不可编辑）。
   * 返回 {text, bnd, quote, isTmpl}；bnd.length === text.length + 1
   */
  function decodeLiteral(src, tok) {
    var isTmpl = tok.type === 'tmpl';
    var q = src[tok.start];
    var cs = tok.start + 1, ce = tok.end - 1;
    if (ce < cs) ce = cs;
    var out = '', bnd = [cs], p = cs;
    while (p < ce) {
      var c = src[p];
      if (c === '\\') {
        var nx = src[p + 1];
        if (nx === undefined) { out += '\\'; p += 1; bnd.push(p); continue; }
        if (nx === 'n') { out += '\n'; p += 2; }
        else if (nx === 't') { out += '\t'; p += 2; }
        else if (nx === 'r') { out += '\r'; p += 2; }
        else if (nx === 'b') { out += '\b'; p += 2; }
        else if (nx === 'f') { out += '\f'; p += 2; }
        else if (nx === 'v') { out += '\v'; p += 2; }
        else if (nx === '0') { out += '\0'; p += 2; }
        else if (nx === 'x') {
          var hx = parseInt(src.substr(p + 2, 2), 16);
          out += isNaN(hx) ? 'x' : String.fromCharCode(hx); p += 4;
        }
        else if (nx === 'u') {
          if (src[p + 2] === '{') {
            var endB = src.indexOf('}', p + 3);
            if (endB < 0) endB = p + 3;
            var cp = parseInt(src.slice(p + 3, endB), 16);
            out += isNaN(cp) ? '' : String.fromCodePoint(cp);
            p = endB + 1;
          } else {
            var hu = parseInt(src.substr(p + 2, 4), 16);
            out += isNaN(hu) ? 'u' : String.fromCharCode(hu); p += 6;
          }
        }
        else if (nx === '\n') { p += 2; continue; }
        else if (nx === '\r') { p += (src[p + 2] === '\n' ? 3 : 2); continue; }
        else { out += nx; p += 2; }
        bnd.push(p);
        continue;
      }
      if (isTmpl && c === '$' && src[p + 1] === '{') {
        var d = 1, j = p + 2;
        while (j < ce && d > 0) {
          var cc = src[j];
          if (cc === '\'' || cc === '"' || cc === '`') {
            var qq = cc; j++;
            while (j < ce) {
              if (src[j] === '\\') j += 2;
              else if (src[j] === qq) { j++; break; }
              else j++;
            }
            continue;
          }
          if (cc === '{') d++;
          else if (cc === '}') d--;
          j++;
        }
        out += HOLE; bnd.push(j); p = j;
        continue;
      }
      out += c; p++; bnd.push(p);
    }
    return { text: out, bnd: bnd, quote: q, isTmpl: isTmpl };
  }

  /* ============================== 编码 ============================== */

  function escapeHtmlText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function escapeAttr(s) {
    return escapeHtmlText(s).replace(/"/g, '&quot;');
  }
  function escapeForJs(s, quote) {
    s = String(s);
    if (quote === '`') {
      s = s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
      // 模板里换行本来合法，但统一转义更稳
      s = s.replace(/\r/g, '\\r');
    } else {
      s = s.replace(/\\/g, '\\\\');
      s = s.replace(quote === '"' ? /"/g : /'/g, '\\' + quote);
      s = s.replace(/\n/g, '\\n').replace(/\r/g, '\\r');
    }
    s = s.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    // 防止老师输入脚本结束标签（"<" + "/script"）提前闭合页面的 script 标签
    s = s.replace(/<\/script/gi, '\\x3C/script');
    return s;
  }

  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, function (all, body) {
      if (body[0] === '#') {
        var cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (isNaN(cp)) return all;
        try { return String.fromCodePoint(cp); } catch (e) { return all; }
      }
      return ENTITY_MAP.hasOwnProperty(body) ? ENTITY_MAP[body] : all;
    });
  }

  /* ============================== HTML 片段扫描 ============================== */

  function parseTagAt(src, i) {
    // src[i] === '<'
    var n = src.length, j = i + 1;
    if (src.substr(i, 4) === '<!--') {
      var ce = src.indexOf('-->', i + 4); if (ce < 0) ce = n - 3;
      return { type: 'comment', i: i, j: ce + 3 };
    }
    if (src[j] === '!' || src[j] === '?') {
      var ge = src.indexOf('>', j); if (ge < 0) ge = n - 1;
      return { type: 'other', i: i, j: ge + 1 };
    }
    var closing = false;
    if (src[j] === '/') { closing = true; j++; }
    var ns = j;
    while (j < n && /[a-zA-Z0-9:_-]/.test(src[j])) j++;
    if (j === ns) return null; // 不是标签
    var name = src.slice(ns, j).toLowerCase();
    var attrs = {};
    var attrList = [];
    var selfClose = false;
    while (j < n) {
      while (j < n && isWs(src.charCodeAt(j))) j++;
      if (j >= n) break;
      var ch = src[j];
      if (ch === '>') { j++; break; }
      if (ch === '/' && src[j + 1] === '>') { selfClose = true; j += 2; break; }
      var as = j;
      while (j < n && !isWs(src.charCodeAt(j)) && src[j] !== '=' && src[j] !== '>' && src[j] !== '/') j++;
      var aname = src.slice(as, j).toLowerCase();
      if (j === as) { j++; continue; }
      while (j < n && isWs(src.charCodeAt(j))) j++;
      var aval = '', vs = -1, ve = -1;
      if (src[j] === '=') {
        j++;
        while (j < n && isWs(src.charCodeAt(j))) j++;
        if (src[j] === '"' || src[j] === "'") {
          var q = src[j]; j++; vs = j;
          var qe = src.indexOf(q, j);
          if (qe < 0) qe = n;
          aval = src.slice(vs, qe); ve = qe; j = qe + 1;
        } else {
          vs = j;
          while (j < n && !isWs(src.charCodeAt(j)) && src[j] !== '>') j++;
          ve = j; aval = src.slice(vs, ve);
        }
      }
      if (aname) {
        attrs[aname] = aval;
        attrList.push({ name: aname, value: aval, vStart: vs, vEnd: ve });
      }
    }
    return { type: closing ? 'close' : 'open', name: name, attrs: attrs, attrList: attrList, selfClose: selfClose, i: i, j: j };
  }

  /**
   * 扫描 src[from, to) 里的 HTML 事件序列。
   * 跳过 script/style 内部（整段跳过）。
   * text 事件在遇到 \u0000（模板占位）时切开，不含占位符。
   */
  function scanFragment(src, from, to) {
    var events = [];
    var i = from;
    while (i < to) {
      if (src[i] === '<') {
        var tag = parseTagAt(src, i);
        if (tag) {
          if (tag.j > to) { tag.j = to; }
          if (tag.type === 'open' && (tag.name === 'script' || tag.name === 'style') && !tag.selfClose) {
            // 整段跳过
            var re = new RegExp('</' + tag.name + '\\s*>', 'i');
            var rest = src.slice(tag.j, to);
            var mm = re.exec(rest);
            i = mm ? tag.j + mm.index + mm[0].length : to;
            continue;
          }
          if (tag.type === 'comment' || tag.type === 'other') { i = tag.j; continue; }
          events.push(tag);
          i = tag.j;
          continue;
        }
      }
      // 文本
      var ts = i;
      while (i < to && src[i] !== '<' && src[i] !== HOLE) i++;
      if (i > ts) {
        var run = src.slice(ts, i);
        if (/\S/.test(run)) events.push({ type: 'text', i: ts, j: i, raw: run, value: decodeEntities(run) });
      } else if (src[i] === HOLE) {
        i++;
      } else {
        i++; // 落单的 '<'（不是合法标签）
      }
    }
    return events;
  }

  /** 由祖先栈推导一个短标签，用于界面上的上下文提示 */
  function ctxLabelOf(stack) {
    var inline = { b: 1, em: 1, i: 1, strong: 1, span: 1, small: 1, sup: 1, sub: 1, font: 1 };
    for (var k = stack.length - 1; k >= 0; k--) {
      var s = stack[k];
      var cls = (s.cls || '');
      if (s.tag === 'button') return '按钮';
      if (s.tag === 'label') return '选项';
      if (s.tag === 'option') return '选项';
      if (s.tag === 'td' || s.tag === 'th') return '表格';
      if (s.tag === 'pre') return '说明框';
      if (s.tag === 'optgroup') return '选项组';
      if (s.tag === 'h1' || s.tag === 'h2' || s.tag === 'h3' || s.tag === 'h4') return '标题';
      if (s.tag === 'title') return '页面标题';
      if (cls.indexOf('eyebrow') >= 0) return '眉标';
      if (/(^|\s)big(\s|$)/.test(cls)) return '大字';
      if (/(^|\s)cn(\s|$)/.test(cls)) return '说明';
      if (/(^|\s)sub(\s|$)/.test(cls)) return '副标题';
      if (cls.indexOf('cover-hint') >= 0 || /(^|\s)hud(\s|$)/.test(cls)) return '界面';
      if (cls.indexOf('opt') >= 0) return '选项';
      if (cls.indexOf('part') >= 0) return '卡片';
      if (cls.indexOf('sline') >= 0 || cls.indexOf('sval') >= 0 || cls.indexOf('shead') >= 0) return '滑块标签';
      if (cls.indexOf('lab-note') >= 0) return '提示框';
      if (cls.indexOf('factor') >= 0) return '选项';
      if (cls.indexOf('qz') >= 0) return '练习题';
      if (cls.indexOf('toc') >= 0) return '目录';
      if (s.tag === 'p') return '正文';
      if (!inline[s.tag]) return s.tag;
    }
    return '文字';
  }

  /* ============================== 主解析 ============================== */

  function parseCourseware(doc) {
    var groups = [];
    var slots = [];
    var groupSeq = 0;
    var slotSeq = 0;
    function addGroup(g) {
      g.id = 'g' + (groupSeq++);
      if (!g.slots) g.slots = [];
      groups.push(g);
      return g;
    }
    function addSlot(g, slot) {
      slot.id = 's' + (slotSeq++);
      slot.groupId = g.id;
      g.slots.push(slot);
      slots.push(slot);
      return slot;
    }

    /* ---------- A. 静态 DOM 文字（全文扫描，跳过 script/style） ---------- */
    var divDepth = 0;
    (function extractStatic() {
      var events = scanFragment(doc, 0, doc.length);
      var stack = [];
      var curSection = null;
      var uiGroup = null, headGroup = null, miscGroup = null;
      var sectionStack = [];
      var uiIds = { overlay: 1, blackout: 1 };
      var uiCls = { 'ov-head': 1, 'ov-foot': 1, ctrls: 1, pnav: 1, pager: 1, progress: 1, toc: 1, 'cover-hint': 1, hud: 1 };
      function inUI() {
        for (var k = 0; k < stack.length; k++) {
          var s = stack[k];
          if (s.id && uiIds[s.id]) return true;
          if (s.cls) {
            var parts = s.cls.split(/\s+/);
            for (var p = 0; p < parts.length; p++) if (uiCls[parts[p]]) return true;
          }
        }
        return false;
      }
      for (var k = 0; k < events.length; k++) {
        var ev = events[k];
        if (ev.type === 'open') {
          var info = { tag: ev.name, cls: ev.attrs['class'] || '', id: ev.attrs['id'] || '' };
          if (ev.name === 'section') {
            var gname = ev.attrs['data-nav'] || '';
            var isCover = /(^|\s)cover(\s|$)/.test(info.cls);
            var g = addGroup({
              kind: 'section',
              title: gname || (isCover ? '封面' : (/end/.test(info.cls) ? '结束页' : '幻灯片 ' + (sectionStack.length + 1))),
              slots: []
            });
            // data-nav 本身就是目录里显示的文字
            if (ev.attrs['data-nav'] !== undefined) {
              for (var a = 0; a < ev.attrList.length; a++) {
                var at = ev.attrList[a];
                if (at.name === 'data-nav' && at.vStart >= 0) {
                  addSlot(g, {
                    kind: 'attr', js: false, quote: null, label: '目录名称', ctx: 'data-nav',
                    rawStart: at.vStart, rawEnd: at.vEnd, value: decodeEntities(at.value)
                  });
                }
              }
            }
            sectionStack.push(g);
            curSection = g;
          }
          if (ev.name === 'title') {
            if (!headGroup) headGroup = addGroup({ kind: 'head', title: '页面标题（浏览器标签）', slots: [] });
          }
          if (!VOID_TAGS[ev.name] && !ev.selfClose) stack.push(info);
          continue;
        }
        if (ev.type === 'close') {
          // 弹出到匹配的标签
          for (var s = stack.length - 1; s >= 0; s--) {
            if (stack[s].tag === ev.name) { stack.length = s; break; }
          }
          if (ev.name === 'section') {
            sectionStack.pop();
            curSection = sectionStack.length ? sectionStack[sectionStack.length - 1] : null;
          }
          continue;
        }
        if (ev.type === 'text') {
          var val = ev.value;
          if (!/\S/.test(val)) continue;
          var ancestor = stack[stack.length - 1];
          var tag = ancestor ? ancestor.tag : 'text';
          var cls = ancestor ? ancestor.cls : '';
          var ctx = ctxLabelOf(stack);
          var target;
          if (inUI()) {
            if (!uiGroup) uiGroup = addGroup({ kind: 'ui', title: '界面固定文字（一般不用改）', slots: [], collapsed: true });
            target = uiGroup; ctx = '界面';
          } else if (headGroup && stack.some(function (s) { return s.tag === 'title'; })) {
            target = headGroup; ctx = '页面标题';
          } else if (curSection) {
            target = curSection;
          } else {
            if (!miscGroup) miscGroup = addGroup({ kind: 'misc', title: '其他页面文字', slots: [] });
            target = miscGroup;
          }
          addSlot(target, {
            kind: 'htmltext', js: false, quote: null, label: ctx, ctx: ctx,
            rawStart: ev.i, rawEnd: ev.j, value: val.slice(), extra: { tag: tag, cls: cls }
          });
        }
      }
    })();

    /* ---------- B. 主脚本（含 steps/ctrls 的内联 <script>） ---------- */
    var scripts = [];
    var reScript = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, mm;
    while ((mm = reScript.exec(doc))) {
      if (/\bsrc\s*=/i.test(mm[1])) continue;
      var bodyStart = mm.index + mm[0].indexOf('>') + 1;
      scripts.push({ bodyStart: bodyStart, bodyEnd: bodyStart + mm[2].length, body: mm[2] });
    }
    // 有的课件把 three.js 内联在最前面：优先选含课件数据（ctrls / steps）的那个脚本
    var appScripts = scripts.filter(function (s) { return /\bctrls\s*[:\[]/.test(s.body) || /\bsteps\s*=\s*\[/.test(s.body); });
    var pool = appScripts.length ? appScripts : scripts;
    pool.sort(function (a, b) { return b.body.length - a.body.length; });
    var main = pool[0];
    var meta = { engine: 'static', stationCount: 0, slots: slots.length };
    if (!main || main.body.length < 50) {
      finishGroups();
      meta.total = slots.length;
      return { engine: 'static', groups: groups, slots: slots, meta: meta };
    }

    var scriptText = doc.slice(main.bodyStart, main.bodyEnd);
    var toks = tokenize(scriptText, main.bodyStart);
    var mp = matchPairs(toks);
    var srcMap = doc.slice(main.bodyStart, main.bodyEnd);
    // 便捷：绝对位置 → 该处文本
    function absVal(tok) { return doc.slice(tok.start, tok.end); }

    // 用于“其他文案”的上下文：最近的 function/const 定义
    var defPos = [];
    (function () {
      var re = /\bfunction\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g, m;
      while ((m = re.exec(scriptText))) {
        defPos.push({ pos: main.bodyStart + m.index, name: m[1] || m[2] });
      }
    })();
    function ctxOf(absPos) {
      var lo = 0, hi = defPos.length - 1, ans = null;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (defPos[mid].pos <= absPos) { ans = defPos[mid]; lo = mid + 1; } else hi = mid - 1;
      }
      return ans ? ans.name : '脚本';
    }

    /* ---------- 收集对象字面量及其直接属性 ---------- */
    var objs = [];
    (function collectObjects() {
      var stack = [];
      for (var k = 0; k < toks.length; k++) {
        var t = toks[k];
        if (t.type === 'punct') {
          if (t.value === '{') {
            var o = { openIdx: k, closeIdx: -1, props: [] };
            objs.push(o); stack.push(o); continue;
          }
          if (t.value === '}') {
            var oo = stack.pop();
            if (oo) oo.closeIdx = k;
            continue;
          }
          if (t.value === ':' && stack.length) {
            var prev = toks[k - 1], prev2 = toks[k - 2];
            if (prev && prev2 && (prev.type === 'ident' || prev.type === 'str') &&
                prev2.type === 'punct' && (prev2.value === '{' || prev2.value === ',') &&
                (prev2.value !== '{' || stack[stack.length - 1].openIdx === k - 2)) {
              var nm = prev.type === 'str' ? prev.value : prev.value;
              stack[stack.length - 1].props.push({ name: nm, keyIdx: k - 1, startIdx: k + 1, method: false });
            }
            continue;
          }
          continue;
        }
        if (t.type === 'ident' && stack.length) {
          // 对象方法简写：reset(){} / draw(){}（前一 token 是 '{' 或 ','，且 ) 后紧跟 {）
          var nxt = toks[k + 1], p2 = toks[k - 2];
          if (nxt && nxt.type === 'punct' && nxt.value === '(' && p2 && p2.type === 'punct' && (p2.value === '{' || p2.value === ',') && (p2.value !== '{' || stack[stack.length - 1].openIdx === k - 2)) {
            var pc0 = mp[k + 1];
            if (pc0 > 0 && toks[pc0 + 1] && toks[pc0 + 1].type === 'punct' && toks[pc0 + 1].value === '{') {
              stack[stack.length - 1].props.push({ name: t.value, keyIdx: k, startIdx: k, method: true });
            }
          }
        }
      }
      objs.forEach(function (o) {
        var ps = o.props;
        for (var i = 0; i < ps.length; i++) {
          var endIdx;
          if (i + 1 < ps.length) endIdx = ps[i + 1].keyIdx - 2;
          else endIdx = o.closeIdx - 1;
          if (endIdx >= 0 && toks[endIdx] && toks[endIdx].type === 'punct' && toks[endIdx].value === ',') endIdx--;
          ps[i].endIdx = endIdx;
        }
      });
    })();

    // 函数定义表（用于 ctrls:()=>helperHTML() 这类间接文案）
    var funcs = {};
    (function () {
      for (var k = 0; k < toks.length; k++) {
        if (toks[k].type === 'ident' && toks[k].value === 'function') {
          var nt = toks[k + 1];
          if (nt && nt.type === 'ident') {
            // 找参数后的 {
            var p = k + 2;
            if (toks[p] && toks[p].type === 'punct' && toks[p].value === '(') {
              var pc = mp[p];
              if (pc > 0 && toks[pc + 1] && toks[pc + 1].type === 'punct' && toks[pc + 1].value === '{') {
                var bc = mp[pc + 1];
                if (bc > 0) funcs[nt.value] = { bodyStart: pc + 1, bodyEnd: bc };
              }
            }
          }
        }
      }
    })();

    var BUILTIN_CALLS = {
      if: 1, for: 1, while: 1, switch: 1, return: 1, function: 1, catch: 1, Math: 1, String: 1,
      Number: 1, Array: 1, JSON: 1, Object: 1, document: 1, Date: 1, parseInt: 1, parseFloat: 1,
      Boolean: 1, isNaN: 1, RegExp: 1, Set: 1, Map: 1, window: 1, console: 1, requestAnimationFrame: 1
    };

    var covered = {}; // 已被结构化收录的字面量 token 下标

    /* ---------- 字面量 → 文本槽 ---------- */
    function literalCovered(litIdx) { covered[litIdx] = 1; }

    /** 在一个普通字符串/模板字面量上生成文字槽（ctrls / 辅助函数用：按 HTML 文本节点切） */
    function addHtmlLiteralSlots(group, litIdx, prefix, defaultLabel) {
      var tok = toks[litIdx];
      if (!tok || (tok.type !== 'str' && tok.type !== 'tmpl')) return;
      literalCovered(litIdx);
      var dec = decodeLiteral(doc, tok);
      if (tok.type === 'str' && !/[<]/.test(dec.text)) {
        // 纯文本字面量（如三元分支里的标签文字）：只收真正像“给人看的文字”的
        if (!/\S/.test(dec.text)) return;
        if (!CJK_RE.test(dec.text)) return;
        addSlot(group, {
          kind: 'htmltext', js: true, quote: dec.quote, label: defaultLabel || '文字', ctx: defaultLabel || '文字',
          rawStart: dec.bnd[0], rawEnd: dec.bnd[dec.text.length], value: decodeEntities(dec.text)
        });
        return;
      }
      var events = scanFragment(dec.text, 0, dec.text.length);
      var stack = [];
      for (var k = 0; k < events.length; k++) {
        var ev = events[k];
        if (ev.type === 'open') {
          if (!VOID_TAGS[ev.name] && !ev.selfClose) stack.push({ tag: ev.name, cls: ev.attrs['class'] || '' });
        } else if (ev.type === 'close') {
          for (var s = stack.length - 1; s >= 0; s--) if (stack[s].tag === ev.name) { stack.length = s; break; }
        } else {
          if (!CJK_RE.test(ev.value) && !/[A-Za-z0-9]{2,}/.test(ev.value)) continue;
          var ctx = ctxLabelOf(stack);
          addSlot(group, {
            kind: 'htmltext', js: true, quote: dec.quote, label: ctx, ctx: ctx,
            rawStart: dec.bnd[ev.i], rawEnd: dec.bnd[ev.j], value: ev.value,
            extra: { tag: stack.length ? stack[stack.length - 1].tag : '', cls: stack.length ? stack[stack.length - 1].cls : '' }
          });
        }
      }
    }

    /** 找出 token 区间内被调用的、在本脚本内有定义的辅助函数 */
    function findCalls(a, b) {
      var out = [];
      for (var k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type !== 'ident' || BUILTIN_CALLS[t.value]) continue;
        if (!funcs[t.value]) continue;
        var nxt = toks[k + 1];
        if (!nxt || nxt.type !== 'punct' || nxt.value !== '(') continue;
        var prv = toks[k - 1];
        if (prv && prv.type === 'punct' && (prv.value === '.' || prv.value === '?')) continue;
        if (out.indexOf(t.value) < 0) out.push(t.value);
      }
      return out;
    }

    function collectHtmlFromRange(group, a, b, seen, depth) {
      if (depth > 4) return;
      for (var k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type === 'str' || t.type === 'tmpl') {
          if (covered[k]) continue;
          var raw = doc.slice(t.start, t.end);
          if (!CJK_RE.test(raw) && raw.indexOf('<') < 0) { covered[k] = 1; continue; }
          if (t.type === 'tmpl') {
            var dec = decodeLiteral(doc, t);
            if (dec.text.indexOf(HOLE) >= 0 && dec.text.replace(/\u0000/g, '').trim() === '') { literalCovered(k); continue; }
          }
          addHtmlLiteralSlots(group, k, '', '辅助函数文字');
        }
      }
      var calls = findCalls(a, b);
      calls.forEach(function (name) {
        if (seen[name]) return;
        seen[name] = 1;
        var f = funcs[name];
        collectHtmlFromRange(group, f.bodyStart, f.bodyEnd, seen, depth + 1);
      });
    }

    /** 解析属性值（t / brief / ans / k 等）：返回 {lits:[idx], isArray} */
    function valueShape(p) {
      var a = p.startIdx, b = p.endIdx;
      if (a > b) return null;
      // 剥掉箭头函数 `()=>` / `x=>`
      var arrow = -1;
      for (var k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type === 'punct' && t.value === '=>') {
          // 只能是顶层箭头（params 在前、表达式在后）
          arrow = k; break;
        }
        if (t.type === 'punct' && (t.value === ';' || t.value === '{')) break;
      }
      if (arrow >= 0) a = arrow + 1;
      // 去括号
      while (a <= b && toks[a].type === 'punct' && toks[a].value === '(' && mp[a] === b) { a++; b--; }
      if (a > b) return null;
      if (toks[a].type === 'str' || toks[a].type === 'tmpl') {
        if (a === b) return { lits: [a], isArray: false };
        return null;
      }
      if (toks[a].type === 'punct' && toks[a].value === '[' && mp[a] === b) {
        var lits = [];
        var k2 = a + 1;
        while (k2 < b) {
          var e = k2, d = 0;
          while (e < b) {
            var te = toks[e];
            if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) d++;
            else if (te.type === 'punct' && (te.value === ')' || te.value === ']' || te.value === '}')) d--;
            else if (d === 0 && te.type === 'punct' && te.value === ',') break;
            e++;
          }
          if (e - k2 === 1 && (toks[k2].type === 'str' || toks[k2].type === 'tmpl')) lits.push(k2);
          k2 = e + 1;
        }
        return { lits: lits, isArray: true };
      }
      return { lits: [], isArray: false };
    }

    /* ---------- 站级对象 ---------- */
    var stationObjs = objs.filter(function (o) {
      if (o.closeIdx < 0) return false;
      var names = {};
      o.props.forEach(function (p) { names[p.name] = p; });
      return names.t && (names.brief || names.ctrls);
    });

    var navGroup = null;
    var stationGroups = [];
    var ordinal = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮'];

    stationObjs.forEach(function (o, si) {
      var pmap = {};
      o.props.forEach(function (p) { pmap[p.name] = p; });
      var kText = '', tText = '';
      if (pmap.k) {
        var kShape = valueShape(pmap.k);
        if (kShape && kShape.lits.length === 1) {
          var kDec = decodeLiteral(doc, toks[kShape.lits[0]]);
          if (kDec.text.indexOf(HOLE) < 0) kText = kDec.text;
        }
      }
      if (pmap.t) {
        var tShape = valueShape(pmap.t);
        if (tShape && tShape.lits.length === 1) {
          var tDec = decodeLiteral(doc, toks[tShape.lits[0]]);
          if (tDec.text.indexOf(HOLE) < 0) tText = tDec.text;
        }
      }
      var subTitle = kText ? kText.replace(/^第\s*\d+\s*站\s*·?\s*/, '') : tText;
      var g = addGroup({
        kind: 'station',
        title: '第 ' + (si + 1) + ' 站' + (subTitle ? ' · ' + subTitle : ''),
        stationIndex: si,
        slots: []
      });
      stationGroups.push(g);

      // 目录标签 k
      if (pmap.k) {
        var ks = valueShape(pmap.k);
        if (ks && ks.lits.length === 1) {
          var kt = toks[ks.lits[0]];
          var kd = decodeLiteral(doc, kt);
          if (kd.text.indexOf(HOLE) < 0) {
            literalCovered(ks.lits[0]);
            addSlot(g, {
              kind: 'text', js: true, quote: kd.quote, label: '目录标签', ctx: 'k',
              rawStart: kd.bnd[0], rawEnd: kd.bnd[kd.text.length], value: kd.text,
              hint: '显示在目录里；如含“第 N 站”，请保持格式'
            });
          }
        }
      }
      // 标题 t
      if (pmap.t) {
        var ts = valueShape(pmap.t);
        if (ts && ts.lits.length === 1) {
          var tt = toks[ts.lits[0]];
          var td = decodeLiteral(doc, tt);
          if (td.text.indexOf(HOLE) < 0) {
            literalCovered(ts.lits[0]);
            addSlot(g, {
              kind: 'text', js: true, quote: td.quote, label: '标题', ctx: 't',
              rawStart: td.bnd[0], rawEnd: td.bnd[td.text.length], value: td.text, big: true
            });
          }
        }
      }
      // 引导语 brief
      if (pmap.brief) {
        var bs = valueShape(pmap.brief);
        if (bs && bs.lits.length) {
          bs.lits.forEach(function (li, bi) {
            var bt = toks[li];
            var bd = decodeLiteral(doc, bt);
            literalCovered(li);
            var lbl = bs.lits.length > 1 ? '引导语 ' + (ordinal[bi] || (bi + 1)) : '引导语';
            addSlot(g, {
              kind: 'rich', js: true, quote: bd.quote, label: lbl, ctx: 'brief',
              rawStart: bd.bnd[0], rawEnd: bd.bnd[bd.text.length], value: bd.text
            });
          });
        }
      }
      // 交互区 ctrls
      if (pmap.ctrls) {
        var cs = valueShape(pmap.ctrls);
        var ctrlsStart = pmap.ctrls.startIdx, ctrlsEnd = pmap.ctrls.endIdx;
        if (cs && cs.lits.length) {
          cs.lits.forEach(function (li) { addHtmlLiteralSlots(g, li, '', '控件文字'); });
        }
        // 间接文案：ctrls 里调用的辅助函数
        var calls = findCalls(pmap.ctrls.startIdx, pmap.ctrls.endIdx);
        if (calls.length) {
          var seen = {};
          calls.forEach(function (name) {
            if (seen[name]) return;
            seen[name] = 1;
            var f = funcs[name];
            collectHtmlFromRange(g, f.bodyStart, f.bodyEnd, seen, 1);
          });
        }
        g.hasCtrls = true;
      }
      // 答案 ans
      if (pmap.ans) {
        var as = valueShape(pmap.ans);
        if (as && as.lits.length === 1) {
          var at = toks[as.lits[0]];
          var ad = decodeLiteral(doc, at);
          literalCovered(as.lits[0]);
          var ansTxt = ad.text;
          if (ansTxt.indexOf(HOLE) >= 0) return;
          addSlot(g, {
            kind: 'rich', js: true, quote: ad.quote, label: '答案揭示', ctx: 'ans',
            rawStart: ad.bnd[0], rawEnd: ad.bnd[ansTxt.length], value: ansTxt
          });
        }
      }
    });

    /* ---------- 目录名称 navs=[...] ---------- */
    (function () {
      for (var k = 0; k + 3 < toks.length; k++) {
        var t = toks[k];
        if (t.type === 'ident' && t.value === 'navs' && toks[k + 1].type === 'punct' && toks[k + 1].value === '=' &&
            toks[k + 2].type === 'punct' && toks[k + 2].value === '[') {
          var cl = mp[k + 2];
          if (cl < 0) break;
          var ng = addGroup({ kind: 'nav', title: '目录名称（封面 / 结束页）', slots: [], collapsed: false });
          var e = k + 3;
          while (e < cl) {
            var seg = e, d = 0;
            while (seg < cl) {
              var ts2 = toks[seg];
              if (ts2.type === 'punct' && (ts2.value === '(' || ts2.value === '[' || ts2.value === '{')) d++;
              else if (ts2.type === 'punct' && (ts2.value === ')' || ts2.value === ']' || ts2.value === '}')) d--;
              else if (d === 0 && ts2.type === 'punct' && ts2.value === ',') break;
              seg++;
            }
            if (seg - e === 1 && (toks[e].type === 'str' || toks[e].type === 'tmpl')) {
              var litIdx = e, lt = toks[litIdx];
              var ld = decodeLiteral(doc, lt);
              if (ld.text.indexOf(HOLE) < 0) {
                literalCovered(litIdx);
                addSlot(ng, {
                  kind: 'text', js: true, quote: ld.quote, label: '目录名称', ctx: 'navs',
                  rawStart: ld.bnd[0], rawEnd: ld.bnd[ld.text.length], value: ld.text
                });
              }
            }
            e = seg + 1;
          }
          break;
        }
      }
    })();

    /* ---------- 其他脚本文案（兜底，保证没有文字被漏掉） ---------- */
    var otherGroup = null;
    for (var ti = 0; ti < toks.length; ti++) {
      var tk = toks[ti];
      if (tk.type !== 'str' && tk.type !== 'tmpl') continue;
      if (covered[ti]) continue;
      var d2;
      try { d2 = decodeLiteral(doc, tk); } catch (e) { continue; }
      if (!CJK_RE.test(d2.text)) continue;
      if (d2.text.indexOf(HOLE) >= 0) continue; // 含 ${} 插值的动态片段不拆
      if (!otherGroup) {
        otherGroup = addGroup({
          kind: 'other', title: '其他脚本文案（提示语、练习题、反馈）',
          collapsed: true,
          note: '这些文字散落在脚本各处的函数与数据里，按出现顺序列出，可按上方搜索框过滤。'
        });
      }
      covered[ti] = 1;
      var isHtml = /<[a-zA-Z/][^>]*>/.test(d2.text);
      addSlot(otherGroup, {
        kind: isHtml ? 'raw' : 'text', js: true, quote: d2.quote,
        label: ctxOf(tk.start), ctx: ctxOf(tk.start),
        rawStart: d2.bnd[0], rawEnd: d2.bnd[d2.text.length], value: d2.text,
        multiline: isHtml || d2.text.length > 40
      });
    }

    function finishGroups() {
      // 排序：静态组 → 目录 → 站 → 其他；ui 组永远最后
      var order = { head: 0, section: 1, nav: 2, station: 3, misc: 4, other: 5, ui: 9 };
      groups.sort(function (a, b) {
        var d = (order[a.kind] || 5) - (order[b.kind] || 5);
        return d;
      });
    }
    finishGroups();
    meta.engine = stationObjs.length ? 'steps' : 'static';
    meta.stationCount = stationObjs.length;
    meta.total = slots.length;
    return { engine: meta.engine, groups: groups, slots: slots, meta: meta };
  }

  /* ============================== 回写 ============================== */

  function encodeSlot(slot, value) {
    value = String(value == null ? '' : value);
    if (slot.js) {
      if (slot.kind === 'htmltext') return escapeForJs(escapeHtmlText(value), slot.quote);
      // text / rich / raw：value 已是“HTML 或纯文本”，只需按 JS 字符串转义
      return escapeForJs(value, slot.quote);
    }
    if (slot.kind === 'attr') return escapeAttr(value);
    return escapeHtmlText(value);
  }

  /**
   * edits: { slotId: newValue }
   * 返回新的整份 HTML（未修改的槽位一字节不动）
   */
  function applyEdits(doc, slots, edits) {
    var changes = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!Object.prototype.hasOwnProperty.call(edits, s.id)) continue;
      var nv = edits[s.id];
      if (nv === undefined || nv === null) continue;
      if (String(nv) === s.value) continue;
      changes.push({ s: s, raw: encodeSlot(s, nv) });
    }
    changes.sort(function (a, b) { return b.s.rawStart - a.s.rawStart; });
    var out = doc;
    for (var k = 0; k < changes.length; k++) {
      var c = changes[k];
      out = out.slice(0, c.s.rawStart) + c.raw + out.slice(c.s.rawEnd);
    }
    return out;
  }

  /* ============================== 校验 ============================== */

  /** 抽出所有内联脚本，做语法编译检查（只编译不执行） */
  function syntaxCheck(doc) {
    var re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, m;
    var n = 0;
    while ((m = re.exec(doc))) {
      if (/\bsrc\s*=/i.test(m[1])) continue;
      var body = m[2];
      if (!body.trim()) continue;
      n++;
      try {
        // 用一个不会与课件顶层变量冲突的函数体编译
        new Function(body);
      } catch (e) {
        return { ok: false, message: String(e && e.message || e), script: n };
      }
    }
    return { ok: true, scripts: n };
  }

  return {
    tokenize: tokenize,
    matchPairs: matchPairs,
    decodeLiteral: decodeLiteral,
    decodeEntities: decodeEntities,
    escapeHtmlText: escapeHtmlText,
    escapeForJs: escapeForJs,
    scanFragment: scanFragment,
    parseCourseware: parseCourseware,
    applyEdits: applyEdits,
    encodeSlot: encodeSlot,
    syntaxCheck: syntaxCheck
  };
});
