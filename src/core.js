/*
 * 课件编辑器 · 核心（解析 / 回写 / 校验）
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
      // 卡片里的粗体 / 强调：当作小标题（div.part > b、label.opt > b）
      if (s.tag === 'b' || s.tag === 'strong') {
        for (var q = k - 1; q >= 0; q--) {
          var pc = stack[q].cls || '';
          if (pc.indexOf('part') >= 0) return '小标题';
          if (pc.indexOf('opt') >= 0) return '选项';
        }
      }
      if (cls.indexOf('eyebrow') >= 0) return '眉标';
      if (/(^|\s)big(\s|$)/.test(cls)) return '大字';
      if (/(^|\s)cn(\s|$)/.test(cls)) return '说明';
      if (/(^|\s)sub(\s|$)/.test(cls)) return '副标题';
      if (/(^|[\s_-])(tag|kicker)(\s|$)/.test(cls)) return '标签';
      if (/(^|\s)(nm|name|ttl|title)(\s|$)/.test(cls)) return '名称';
      if (/(^|\s)(cap|caption|figcap)(\s|$)/.test(cls)) return '说明';
      if (/(^|\s)(txt|tx|desc)(\s|$)/.test(cls)) return '正文';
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

  /* ============================== HTML 节点树与内容块 ============================== */

  // 这些标签视为行内格式 / 图形细节，不作为“块”（块 = 可整段新增 / 删除 / 复制 / 移动的单元）
  var INLINE_TAGS = {
    b: 1, em: 1, i: 1, strong: 1, span: 1, small: 1, sup: 1, sub: 1, br: 1, font: 1, code: 1,
    kbd: 1, samp: 1, mark: 1, u: 1, s: 1, del: 1, ins: 1, abbr: 1, cite: 1, q: 1, time: 1, wbr: 1,
    svg: 1, path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1, ellipse: 1, g: 1,
    text: 1, tspan: 1, defs: 1, use: 1, clippath: 1, lineargradient: 1, radialgradient: 1,
    stop: 1, pattern: 1, mask: 1, symbol: 1, filter: 1
  };

  var BLOCK_LABELS = {
    article: '卡片', section: '板块', figure: '图块', figcaption: '图注', p: '段落', div: '块',
    button: '按钮', input: '控件', select: '下拉框', textarea: '输入框', img: '图片', svg: '图形',
    h1: '标题', h2: '标题', h3: '标题', h4: '标题', h5: '标题', h6: '标题',
    ul: '列表', ol: '列表', li: '列表项', dl: '列表', table: '表格', thead: '表头', tbody: '表体',
    tr: '表格行', td: '单元格', th: '表头格', pre: '说明框', blockquote: '引用', label: '选项卡',
    a: '链接', header: '页眉', footer: '页脚', aside: '侧栏', hr: '分隔线', form: '表单',
    nav: '导航', canvas: '画布', video: '视频', audio: '音频', iframe: '嵌入页', details: '折叠块',
    summary: '折叠标题', option: '选项', optgroup: '选项组', main: '主区域'
  };

  /**
   * 把一段 HTML 文本解析成节点树。所有位置都是 src 内的下标（相对坐标，不含文本/注释/脚本节点）。
   * 元素节点：{tag, cls, id, attrs, start, openEnd, contentStart, contentEnd, end, closed, children, parent}
   * 文本节点：{text:true, start, end, value, parent}（仅非空白文本；value 已解码 HTML 实体）
   */
  function buildHtmlTree(src) {
    var events = scanFragment(src, 0, src.length);
    var root = { tag: '#root', cls: '', id: '', attrs: {}, children: [], start: 0, openEnd: 0, contentStart: 0, contentEnd: src.length, end: src.length, closed: true, parent: null };
    var stack = [root];
    for (var k = 0; k < events.length; k++) {
      var ev = events[k];
      var top = stack[stack.length - 1];
      if (ev.type === 'open') {
        var node = { tag: ev.name, cls: ev.attrs['class'] || '', id: ev.attrs['id'] || '', attrs: ev.attrs, start: ev.i, openEnd: ev.j, contentStart: ev.j, children: [], parent: top, closed: false };
        top.children.push(node);
        if (!VOID_TAGS[ev.name] && !ev.selfClose) stack.push(node);
        else { node.contentEnd = ev.j; node.end = ev.j; node.closed = true; node.leaf = true; }
      } else if (ev.type === 'close') {
        for (var s = stack.length - 1; s > 0; s--) {
          if (stack[s].tag === ev.name) {
            var n = stack[s];
            n.contentEnd = ev.i; n.end = ev.j; n.closed = true;
            stack.length = s;
            break;
          }
        }
      } else if (ev.type === 'text') {
        top.children.push({ text: true, start: ev.i, end: ev.j, value: ev.value, parent: top });
      }
    }
    return root;
  }

  function isBlockNode(node) { return !!(node && !node.text && node.tag && !INLINE_TAGS[node.tag]); }
  function blockChildren(node) {
    var out = [];
    for (var i = 0; i < node.children.length; i++) if (isBlockNode(node.children[i])) out.push(node.children[i]);
    return out;
  }
  function nodeDesc(node) { return node.tag + (node.cls ? '.' + node.cls.trim().split(/\s+/).join('.') : ''); }

  /** 取图片地址里的文件名（内嵌 data: 图片统一显示“内嵌图片”） */
  function mediaFileName(src) {
    src = String(src == null ? '' : src);
    if (!src) return '';
    if (/^data:/i.test(src)) return '内嵌图片';
    var m = /[^\\\/?#]+(?=[?#]|$)/.exec(src);
    return m ? m[0] : '';
  }
  /** 检查一个节点（含其后代）里是否含图片 / 画布 / 矢量图形，用于块的预览与徽标 */
  function inspectMedia(node) {
    var info = { imgCount: 0, imgAlt: '', imgFile: '', svgCount: 0, canvasCount: 0 };
    function takeImg(n) {
      info.imgCount++;
      if (info.imgCount === 1) {
        info.imgAlt = String((n.attrs && n.attrs.alt) || '').replace(/\s+/g, ' ').trim();
        info.imgFile = mediaFileName(n.attrs && n.attrs.src);
      }
    }
    (function walk(n) {
      if (n.tag === 'img') { takeImg(n); return; }
      if (n.tag === 'svg') { info.svgCount++; return; }
      if (n.tag === 'canvas') { info.canvasCount++; return; }
      for (var i = 0; i < n.children.length; i++) { var c = n.children[i]; if (!c.text) walk(c); }
    })(node);
    return info;
  }
  /** 把媒体信息压成一句可读的说明，例如「图片：创生之柱 · image19.png」 */
  function mediaLabel(media) {
    if (media.imgCount) {
      var a = media.imgAlt, f = media.imgFile;
      var s = '图片：' + (a || f || '（未命名）');
      if (a && f) s += ' · ' + f;
      if (media.imgCount > 1) s += '（共 ' + media.imgCount + ' 张）';
      return s;
    }
    if (media.canvasCount) return '动态画布（Canvas）';
    if (media.svgCount) return '图标 / 图形（SVG）';
    return '';
  }

  /** 区域的“主容器”：沿“唯一块子元素”链下钻，取最后一个仍有块子元素的节点；区域有多个顶层元素时以区域根为虚拟容器 */
  function primaryBlockContainer(rootNode) {
    var tops = [];
    for (var i = 0; i < rootNode.children.length; i++) if (!rootNode.children[i].text) tops.push(rootNode.children[i]);
    if (tops.length >= 2) return rootNode;
    if (tops.length !== 1) return null;
    var cur = tops[0], best = null;
    while (cur) {
      if (!cur.closed) return null;
      var bk = blockChildren(cur);
      if (bk.length >= 1) best = cur;
      if (bk.length === 1) cur = bk[0]; else break;
    }
    return best;
  }

  /** 某个块内部的“子容器”：穿过唯一块子元素链，找到第一个拥有 ≥2 个块子元素的节点 */
  function subBlockContainer(node) {
    var cur = node;
    while (true) {
      if (!cur || cur.text || !cur.closed) return null;
      var bk = blockChildren(cur);
      if (bk.length === 1) { cur = bk[0]; continue; }
      return bk.length >= 2 ? cur : null;
    }
  }

  /** 收集节点内部的全部非空文本段（带上下文标签），顺序与 scanFragment 的 text 事件一致 */
  function collectTexts(node, isVirtualRoot) {
    var out = [];
    (function walk(n, stack) {
      for (var i = 0; i < n.children.length; i++) {
        var c = n.children[i];
        if (c.text) {
          if (/\S/.test(c.value)) out.push({ value: c.value, label: ctxLabelOf(stack.slice()) });
        } else {
          stack.push({ tag: c.tag, cls: c.cls || '' });
          walk(c, stack);
          stack.pop();
        }
      }
    })(node, isVirtualRoot ? [] : [{ tag: node.tag, cls: node.cls || '' }]);
    return out;
  }

  /**
   * 按“模板块 + 新文字”生成块内容（解码后的 HTML 文本）。
   * texts 与模板块可见文本段一一对应：未改的段保留原始写法（含 HTML 实体），改过的按纯文本转义写入，空串删除该段。
   */
  function replaceHtmlTexts(dec, texts) {
    if (!texts || !texts.length) return dec;
    var events = scanFragment(dec, 0, dec.length);
    var out = '', last = 0, k = 0;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.type !== 'text') continue;
      var nv = k < texts.length ? texts[k] : undefined;
      k++;
      if (nv === undefined || nv === null) continue;
      nv = String(nv);
      if (nv === ev.value) continue;
      out += dec.slice(last, ev.i) + (nv === '' ? '' : escapeHtmlText(nv));
      last = ev.j;
    }
    out += dec.slice(last);
    return out;
  }

  // “新增一段”的空白模板（非 HTML 容器用 __para）
  var BLANK_DEFS = {
    '__p': { label: '空白段落 <p>', fields: ['正文'], html: function (t) { return '<p>' + escapeHtmlText(t[0] || '') + '</p>'; } },
    '__h3': { label: '空白小标题 <h3>', fields: ['标题'], html: function (t) { return '<h3>' + escapeHtmlText(t[0] || '') + '</h3>'; } },
    '__part': { label: '空白卡片 div.part', fields: ['小标题', '正文'], html: function (t) { return '<div class="part"><b>' + escapeHtmlText(t[0] || '') + '</b><span>' + escapeHtmlText(t[1] || '') + '</span></div>'; } },
    '__para': { label: '新段落', fields: ['段落文字（可用 <em> 强调、<b> 加粗）'], html: function (t) { return String(t[0] || ''); } }
  };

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

    /* ---------- 内容块容器（增 / 删 / 复制 / 调序） ---------- */
    var containers = [];
    var containerSeq = 0, blockSeq = 0;
    var htmlRegs = [];       // 需要做块分析的 HTML 字面量：{litIdx, group}
    var BLOCK_MAX_DEPTH = 3;

    function registerContainer(group, c) {
      c.id = 'c' + (containerSeq++);
      c.groupId = group.id;
      c.blocks = c.blocks || [];
      containers.push(c);
      if (!group.containers) group.containers = [];
      group.containers.push(c);
      return c;
    }
    function newBlockId() { return 'b' + (blockSeq++); }

    /** 由节点生成块记录；region: {js, base, text, bnd, quote, isTmpl, rawStartAt?, rawEndAt?} */
    function makeBlock(doc, node, region, cid) {
      var dec = region.text.slice(node.start, node.end);
      var rawStart, rawEnd;
      if (region.rawStartAt) {
        rawStart = region.rawStartAt(node.start);
        rawEnd = region.rawEndAt ? region.rawEndAt(node.end) : -1;
        if (rawStart < 0 || rawEnd < 0) {
          // 极端情况：块边界落在动态拼接片段上，退回到“整段 + 链”的安全范围
          rawStart = region.parts.length ? region.parts[0].tokStart : 0;
          rawEnd = rawStart;
        }
      } else {
        rawStart = region.js ? region.bnd[node.start] : region.base + node.start;
        rawEnd = region.js ? region.bnd[node.end] : region.base + node.end;
      }
      var rawTexts = collectTexts(node, node.tag === '#root');
      var texts = rawTexts.map(function (t) {
        return { value: String(t.value).split(HOLE).join('…'), label: t.label };
      });
      var preview = '';
      for (var t = 0; t < texts.length; t++) preview += (t ? ' ' : '') + texts[t].value;
      preview = preview.replace(/\s+/g, ' ').trim();
      var media = inspectMedia(node);
      var kindLabel = BLOCK_LABELS[node.tag] || node.tag;
      if (!preview) {
        var at = node.attrs || {};
        preview = String(at.alt || at['aria-label'] || at.value || at.placeholder || at.title || '').replace(/\s+/g, ' ').trim();
      }
      if (!preview) preview = mediaLabel(media);
      if (!preview && dec.indexOf(HOLE) >= 0) preview = '动态内容（由脚本生成）';
      // 不含文字的纯图片块（如 <figure class="fig"><img></figure> 或 <img> 本身）直接标成“图片”
      if (!texts.length && media.imgCount) kindLabel = '图片';
      else if (!texts.length && media.canvasCount && !media.svgCount) kindLabel = '画布';
      else if (!texts.length && media.svgCount) kindLabel = '图形';
      var locked = false;
      if (region.isAlignedStart) {
        locked = !(region.isAlignedStart(node.start) && region.isAlignedEnd && region.isAlignedEnd(node.end));
      }
      return {
        id: newBlockId(), cid: cid, tag: node.tag, cls: node.cls || '',
        kindLabel: kindLabel,
        desc: nodeDesc(node), preview: preview.slice(0, 90),
        texts: texts, rawStart: rawStart, rawEnd: rawEnd, dec: dec,
        hasHole: dec.indexOf(HOLE) >= 0,
        hasId: /\bid\s*=\s*["']/.test(dec),
        hasHook: /data-act\s*=|data-item\s*=|data-i\s*=|onclick\s*=|oninput\s*=/.test(dec),
        hasImg: media.imgCount > 0, imgAlt: media.imgAlt, imgFile: media.imgFile, hasSub: false,
        locked: locked,
        quote: region.quote || null, isTmpl: !!region.isTmpl
      };
    }

    /** 该节点是否有“真实内容”（去掉 ${…} 占位与标签后仍有文字，或含图片 / 画布 / 图形） */
    function nodeHasReal(node) {
      var ts = collectTexts(node, false), i;
      for (i = 0; i < ts.length; i++) if (/\S/.test(String(ts[i].value).split(HOLE).join(''))) return true;
      var m = inspectMedia(node);
      return !!(m.imgCount || m.canvasCount || m.svgCount);
    }

    /** 对一个 HTML 区域（静态 section 或 JS 字面量）提取容器树；region: {js, base, text, bnd, quote, isTmpl, title, chain?} */
    function addHtmlContainers(group, region) {
      var tree = buildHtmlTree(region.text);
      var primary = primaryBlockContainer(tree);
      if (!primary) {
        // 只有一个完整的顶层块（如单独一张卡片 / 一条提示）：用虚拟根把它包成 1 块（+ 拼接的链不做此回退）
        if (region.chain) return;
        if (/^\s*<\//.test(region.text)) return; // 以闭标签开头的片段是更大结构的一部分，不单独成容器
        var tops0 = [];
        for (var ti0 = 0; ti0 < tree.children.length; ti0++) if (!tree.children[ti0].text) tops0.push(tree.children[ti0]);
        if (tops0.length === 1 && tops0[0].closed && isBlockNode(tops0[0]) && nodeHasReal(tops0[0])) primary = tree;
        else return;
      }
      (function add(node, depth) {
        var nodes = blockChildren(node);
        if (!nodes.length) return;
        for (var q = 0; q < nodes.length; q++) {
          if (!nodes[q].closed) {
            // 有残缺块（拼接字符串等）：整个容器不收
            return;
          }
        }
        var isVirtual = (node === tree);
        var openPos = isVirtual ? 0 : node.contentStart;
        var openRaw;
        if (region.rawStartAt) openRaw = region.rawStartAt(openPos);
        else openRaw = region.js ? region.bnd[openPos] : region.base + openPos;
        if (!(openRaw >= 0)) openRaw = 0;
        var c = {
          kind: region.chain ? 'chain' : 'html', isArray: !!region.chain, sep: region.chain ? ' + ' : undefined,
          depth: depth, js: !!region.js, quote: region.quote || null, isTmpl: !!region.isTmpl,
          desc: isVirtual ? (region.title || '内容区') : nodeDesc(node),
          tag: isVirtual ? '#root' : node.tag, cls: isVirtual ? '' : (node.cls || ''),
          rawOpenEnd: openRaw, blocks: []
        };
        for (var i = 0; i < nodes.length; i++) {
          var b = makeBlock(doc, nodes[i], region, '');
          b.idx = i;
          c.blocks.push(b);
        }
        if (region.chain) {
          // 拼接容器：至少要有一块“可操作且真有内容”的块，否则只是动态拼接的壳，不收录（避免噪声）
          var usable = false;
          for (var u = 0; u < c.blocks.length; u++) {
            var ub = c.blocks[u];
            if (ub.locked) continue;
            if (ub.hasImg || /\S/.test(String(ub.dec).split(HOLE).join('').replace(/<[^>]*>/g, ''))) { usable = true; break; }
          }
          if (!usable) return;
        }
        registerContainer(group, c);
        if (region.chain) {
          // 拼接容器：记下整条 + 链表达式的结尾，供“在末尾新增一块”使用（即使最后一块夹在字面量中间）
          var lastPart = region.parts[region.parts.length - 1];
          c.rawExprEnd = lastPart && lastPart.tokEnd ? lastPart.tokEnd : 0;
        }
        for (var bi = 0; bi < c.blocks.length; bi++) c.blocks[bi].cid = c.id;
        if (depth >= BLOCK_MAX_DEPTH) return;
        for (var j = 0; j < nodes.length; j++) {
          var sub = subBlockContainer(nodes[j]);
          if (sub && sub !== node && (!region.chain || nodeHasReal(sub))) {
            // 这一块的内部结构会作为下一层容器单独列出，避免在父块上重复显示“图片”徽标
            c.blocks[j].hasSub = true;
            add(sub, depth + 1);
          }
        }
      })(primary, 0);
    }

    /** 数组型容器：brief 段落数组 / ctrls 字面量数组，每个元素是一块 */
    function addArrayContainer(group, kind, desc, litIdxs) {
      if (!litIdxs.length) return;
      if (!group._arrLit) group._arrLit = {};
      var firstTok = toks[litIdxs[0]];
      var firstDec = decodeLiteral(doc, firstTok);
      var c = registerContainer(group, {
        kind: kind, isArray: true, depth: 0, js: true, desc: desc,
        quote: firstDec.quote, isTmpl: firstTok.type === 'tmpl'
      });
      litIdxs.forEach(function (li, i) {
        group._arrLit[li] = 1;
        var tok = toks[li];
        var dec = decodeLiteral(doc, tok);
        var b = {
          id: newBlockId(), cid: c.id, idx: i, tag: kind === 'brief' ? 'p' : 'div', cls: '',
          kindLabel: kind === 'brief' ? '段落' : '控件块', desc: desc,
          preview: '', texts: [], rawStart: tok.start, rawEnd: tok.end, dec: dec.text,
          hasHole: dec.text.indexOf(HOLE) >= 0, hasId: false, hasHook: false,
          hasImg: false, imgAlt: '', imgFile: '', hasSub: false,
          quote: dec.quote, isTmpl: tok.type === 'tmpl'
        };
        if (kind === 'brief') {
          b.preview = dec.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
          b.texts = [{ value: dec.text, label: '段落（可用 <em> 强调、<b> 加粗）' }];
        } else {
          var arrTree = buildHtmlTree(dec.text);
          b.texts = collectTexts(arrTree, true);
          var pv = '';
          for (var t = 0; t < b.texts.length; t++) pv += (t ? ' ' : '') + b.texts[t].value;
          b.preview = pv.replace(/\s+/g, ' ').trim().slice(0, 90);
          var media = inspectMedia(arrTree);
          b.hasImg = media.imgCount > 0; b.imgAlt = media.imgAlt; b.imgFile = media.imgFile;
          if (!b.preview) b.preview = mediaLabel(media);
          if (!b.texts.length && media.imgCount) b.kindLabel = '图片';
          else if (!b.texts.length && media.canvasCount && !media.svgCount) b.kindLabel = '画布';
          b.hasId = /\bid\s*=\s*["']/.test(dec.text);
          b.hasHook = /data-act\s*=|data-item\s*=|data-i\s*=|onclick\s*=|oninput\s*=/.test(dec.text);
        }
        c.blocks.push(b);
      });
      return c;
    }

    /**
     * 静态 DOM 版面（按 section 提取块；没有 section 时退回 body）。
     * skipEmpty=true 用于 steps 课件：只收有文字槽位的静态页（封面 / 结束页），跳过由脚本动态填充的课件骨架页。
     */
    function addStaticBlockContainers(skipEmpty) {
      var tree = buildHtmlTree(doc);
      var sections = [];
      (function walk(n) {
        for (var i = 0; i < n.children.length; i++) {
          var c = n.children[i];
          if (c.text) continue;
          if (c.tag === 'section') sections.push(c); else walk(c);
        }
      })(tree);
      var secGroups = groups.filter(function (g) { return g.kind === 'section'; });
      if (sections.length && secGroups.length === sections.length) {
        for (var i = 0; i < sections.length; i++) {
          var s = sections[i];
          if (!s.closed) continue;
          if (skipEmpty && !secGroups[i].slots.length) continue;
          addHtmlContainers(secGroups[i], {
            js: false, base: s.start, text: doc.slice(s.start, s.end), quote: null, isTmpl: false, title: '页面'
          });
        }
        return;
      }
      if (skipEmpty) return;
      // 退回：整个 body 作为一个区域
      var body = null;
      (function find(n) {
        for (var i = 0; i < n.children.length && !body; i++) {
          var c = n.children[i];
          if (c.text) continue;
          if (c.tag === 'body') { body = c; return; }
          find(c);
        }
      })(tree);
      if (!body || !body.closed) return;
      var g = secGroups[0];
      if (!g) {
        g = addGroup({ kind: 'misc', title: '页面内容', slots: [] });
        for (var k = 0; k < groups.length; k++) { /* 保持顺序：把新组挪到 ui 组之前 */ }
      }
      addHtmlContainers(g, { js: false, base: body.start, text: doc.slice(body.start, body.end), quote: null, isTmpl: false, title: '页面内容' });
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
      addStaticBlockContainers();
      finishGroups();
      meta.total = slots.length;
      meta.containers = containers.length;
      return { engine: 'static', groups: groups, slots: slots, meta: meta, containers: containers };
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

    // 函数定义表（用于 ctrls:()=>helperHTML() / ctrls:helperHTML 这类间接文案与卡片数据）
    // 同时收录 `function name(){}` 与 `const name = (...) => ...` / `const name = x => ...`
    var funcs = {};
    (function () {
      function paramNames(openParen, closeParen) {
        var names = [], k = openParen + 1;
        while (k < closeParen) {
          if (toks[k].type === 'ident') names.push(toks[k].value);
          k++;
          while (k < closeParen) {
            var u = toks[k];
            if (u.type === 'punct' && (u.value === '(' || u.value === '[' || u.value === '{')) { if (mp[k] > k) { k = mp[k] + 1; continue; } break; }
            if (u.type === 'punct' && u.value === ',') break;
            k++;
          }
          k++;
        }
        return names;
      }
      for (var k = 0; k < toks.length; k++) {
        var t = toks[k];
        if (t.type === 'ident' && t.value === 'function') {
          var nt = toks[k + 1];
          if (nt && nt.type === 'ident' && toks[k + 2] && toks[k + 2].type === 'punct' && toks[k + 2].value === '(') {
            var pc = mp[k + 2];
            if (pc > 0 && toks[pc + 1] && toks[pc + 1].type === 'punct' && toks[pc + 1].value === '{') {
              var bc = mp[pc + 1];
              if (bc > 0) funcs[nt.value] = { bodyStart: pc + 1, bodyEnd: bc, block: true, params: paramNames(k + 2, pc) };
            }
          }
          continue;
        }
        if (t.type === 'ident' && (t.value === 'const' || t.value === 'let' || t.value === 'var') &&
            toks[k + 1] && toks[k + 1].type === 'ident' && toks[k + 2] && toks[k + 2].type === 'punct' && toks[k + 2].value === '=') {
          var name = toks[k + 1].value, p = k + 3, params = null;
          if (toks[p] && toks[p].type === 'punct' && toks[p].value === '(') {
            var pcl = mp[p];
            if (pcl > 0 && toks[pcl + 1] && toks[pcl + 1].type === 'punct' && toks[pcl + 1].value === '=>') {
              params = paramNames(p, pcl); p = pcl + 2;
            }
          } else if (toks[p] && toks[p].type === 'ident' && toks[p + 1] && toks[p + 1].type === 'punct' && toks[p + 1].value === '=>') {
            params = [toks[p].value]; p = p + 2;
          }
          if (!params || !toks[p]) continue;
          if (toks[p].type === 'punct' && toks[p].value === '{') {
            var bcl = mp[p];
            if (bcl > 0) funcs[name] = { bodyStart: p, bodyEnd: bcl, block: true, params: params };
          } else {
            // 表达式体：到顶层 ; 或 , 结束
            var e = p;
            while (e < toks.length) {
              var te = toks[e];
              if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) { var me = mp[e]; if (me < 0) break; e = me + 1; continue; }
              if (te.type === 'punct' && (te.value === ';' || te.value === ',')) break;
              e++;
            }
            if (e > p) funcs[name] = { bodyStart: p, bodyEnd: e - 1, block: false, params: params };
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

    /* ---------- 数据卡片数组（items / 选项 / 题目等“对象字面量数组” → 可调序的卡片块） ---------- */
    var depthAt = new Array(toks.length);
    (function () {
      var d = 0;
      for (var k = 0; k < toks.length; k++) {
        depthAt[k] = d;
        var t = toks[k];
        if (t.type === 'punct') {
          if (t.value === '(' || t.value === '[' || t.value === '{') d++;
          else if (t.value === ')' || t.value === ']' || t.value === '}') d--;
        }
      }
    })();
    var objByOpen = {};
    objs.forEach(function (o) { objByOpen[o.openIdx] = o; });
    var globalArrDefs = {}, globalObjDefs = {};
    (function () {
      for (var k = 0; k + 3 < toks.length; k++) {
        var t = toks[k];
        if (depthAt[k] !== 0) continue;
        if (t.type === 'ident' && (t.value === 'const' || t.value === 'let' || t.value === 'var') && toks[k + 1] && toks[k + 1].type === 'ident' &&
            toks[k + 2] && toks[k + 2].type === 'punct' && toks[k + 2].value === '=') {
          var nm = toks[k + 1].value, v = toks[k + 3];
          if (!v || v.type !== 'punct') continue;
          if (v.value === '[' && !globalArrDefs[nm]) globalArrDefs[nm] = k + 3;
          else if (v.value === '{' && mp[k + 3] > 0 && !globalObjDefs[nm]) globalObjDefs[nm] = k + 3;
        }
      }
    })();
    var CARD_RESERVED = { img: 1, icon: 1, image: 1, pic: 1, src: 1, href: 1, url: 1, id: 1, key: 1, act: 1, action: 1,
      cls: 1, 'class': 1, color: 1, colour: 1, mat: 1, material: 1, anchor: 1, sound: 1, audio: 1, tone: 1, type: 1, kind: 1, f: 1, k: 1, unit: 1, tag: 1 };
    var CARD_LABELS = { name: '名称', n: '名称', t: '标题', title: '标题', q: '题目', label: '标签', lbl: '标签', txt: '文字', text: '文字',
      cap: '说明', caption: '说明', s: '说明', desc: '说明', sub: '说明', hint: '提示', exp: '解析', ans: '答案', why: '说明' };
    var CARD_TITLE_KEYS = { name: 1, n: 1, t: 1, title: 1, q: 1, label: 1, lbl: 1, txt: 1, text: 1 };
    var CARD_SUB_KEYS = { cap: 1, caption: 1, s: 1, desc: 1, sub: 1, hint: 1, why: 1 };
    var CARD_PIC_KEYS = { img: 1, image: 1, pic: 1, src: 1 };
    function stripTags(s) { return String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); }
    function objOpenOf(tokIdx) {
      var o = objByOpen[tokIdx];
      return (o && o.closeIdx === mp[tokIdx]) ? o : null;
    }
    /** 数组字面量 [ ... ] 的顶层元素 token 区间（含端点） */
    function arrayRanges(openIdx) {
      var close = mp[openIdx];
      if (!(close > openIdx)) return null;
      var els = [], k = openIdx + 1;
      while (k < close) {
        var s = k, e = k;
        while (e < close) {
          var te = toks[e];
          if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) {
            if (mp[e] < 0) return null;
            e = mp[e] + 1; continue;
          }
          if (te.type === 'punct' && te.value === ',') break;
          e++;
        }
        if (e > s) els.push({ s: s, e: e - 1 });
        k = e + 1;
      }
      return { openIdx: openIdx, close: close, els: els };
    }
    /** 读一个对象字面量元素里的文字字段（字符串 / 字符串数组），并生成预览摘要 */
    function readCardObj(openIdx, o) {
      var closeIdx = mp[openIdx];
      var bs = toks[openIdx].start, be = toks[closeIdx].end;
      var fields = [];
      for (var pi = 0; pi < o.props.length; pi++) {
        var p = o.props[pi];
        if (p.method) continue;
        var a = p.startIdx, b = p.endIdx;
        if (a > b || a < 0 || b >= toks.length) continue;
        var v0 = toks[a], key = p.name;
        if (a === b && (v0.type === 'str' || v0.type === 'tmpl')) {
          var td = decodeLiteral(doc, v0);
          var isHole = td.text.indexOf(HOLE) >= 0;
          fields.push({
            key: key, label: CARD_LABELS[key] || key, kind: 'str', dyn: isHole,
            value: isHole ? td.text.split(HOLE).join('…') : td.text,
            quote: td.quote, isTmpl: v0.type === 'tmpl', tok: a, edit: !CARD_RESERVED[key],
            tStart: v0.start + 1 - bs, tEnd: v0.end - 1 - bs
          });
        } else if (v0.type === 'punct' && v0.value === '[' && mp[a] === b) {
          var ar = arrayRanges(a);
          if (!ar) continue;
          var items = [], ok = true;
          for (var q = 0; q < ar.els.length; q++) {
            var el = ar.els[q];
            if (el.s !== el.e || (toks[el.s].type !== 'str' && toks[el.s].type !== 'tmpl')) { ok = false; break; }
            var d2 = decodeLiteral(doc, toks[el.s]);
            if (d2.text.indexOf(HOLE) >= 0) { ok = false; break; }
            items.push({ value: d2.text, quote: d2.quote });
          }
          if (ok && items.length) {
            fields.push({
              key: key, label: (key === 'opts' || key === 'options') ? '选项（每行一个）' : (CARD_LABELS[key] || key) + '（每行一个）',
              kind: 'strarr', items: items, quote: items[0].quote, edit: true, aStart: v0.start - bs, aEnd: toks[b].end - bs
            });
          }
        }
      }
      var titleField = null, subField = null, picField = null, firstDisp = null;
      for (var fi = 0; fi < fields.length; fi++) {
        var f = fields[fi];
        if (f.kind !== 'str' || f.dyn || CARD_RESERVED[f.key]) continue;
        var txt = stripTags(f.value);
        if (!txt) continue;
        if (!firstDisp) firstDisp = f;
        if (!titleField && CARD_TITLE_KEYS[f.key]) titleField = f;
        if (!subField && CARD_SUB_KEYS[f.key] && f !== titleField) subField = f;
      }
      for (var fj = 0; fj < fields.length; fj++) {
        var pf = fields[fj];
        if (pf.kind === 'str' && !pf.dyn && CARD_PIC_KEYS[pf.key] && String(pf.value).trim()) { picField = pf; break; }
      }
      if (!titleField) titleField = firstDisp;
      var tText = titleField ? stripTags(titleField.value) : '';
      var sText = subField && subField !== titleField ? stripTags(subField.value) : '';
      var preview = (tText + (sText && sText !== tText ? ' · ' + sText : '')) || (firstDisp ? stripTags(firstDisp.value) : '');
      if (!preview && picField) preview = '图片：' + (picField.value || '');
      return { fields: fields, preview: preview.slice(0, 90), hasImg: !!picField, imgAlt: tText, imgFile: picField ? String(picField.value) : '', title: tText };
    }
    function parseCardArray(openIdx) {
      if (!toks[openIdx] || toks[openIdx].type !== 'punct' || toks[openIdx].value !== '[') return null;
      var ar = arrayRanges(openIdx);
      if (!ar || !ar.els.length) return null;
      var cards = [], anyText = false;
      for (var i = 0; i < ar.els.length; i++) {
        var el = ar.els[i];
        var t0 = toks[el.s];
        if (t0.type !== 'punct' || t0.value !== '{' || mp[el.s] !== el.e) return null;
        var o = objOpenOf(el.s);
        if (!o) return null;
        var cd = readCardObj(el.s, o);
        for (var f = 0; f < cd.fields.length; f++) {
          var fd = cd.fields[f];
          if (fd.kind === 'str' && !fd.dyn && !CARD_RESERVED[fd.key] && /\S/.test(fd.value)) { anyText = true; break; }
        }
        cards.push(cd);
      }
      if (!anyText) return null; // 纯配置对象数组（没有给人看的文字）不当成卡片
      return { els: ar.els, cards: cards, closeIdx: ar.close };
    }
    function addCardsContainer(group, arrIdx, name, descLabel) {
      if (!group || !toks[arrIdx]) return null;
      if (!group._cards) group._cards = {};
      if (group._cards[arrIdx]) return group._cards[arrIdx];
      var info = parseCardArray(arrIdx);
      if (!info) return null;
      var c = registerContainer(group, {
        kind: 'cards', isArray: true, sep: ', ', depth: 0, js: true, desc: descLabel || ('卡片组：' + name),
        dataName: name || '', quote: null, isTmpl: false, rawOpenEnd: toks[arrIdx].end
      });
      info.els.forEach(function (el, i) {
        var cd = info.cards[i];
        var bs = toks[el.s].start, be = toks[el.e].end;
        var b = {
          id: newBlockId(), cid: c.id, idx: i, tag: 'card', cls: '', card: true,
          kindLabel: cd.hasImg ? '图片卡片' : '卡片', desc: '数据卡片', preview: cd.preview, texts: [],
          rawStart: bs, rawEnd: be, dec: doc.slice(bs, be),
          hasHole: false, hasId: false, hasHook: false,
          hasImg: cd.hasImg, imgAlt: cd.imgAlt, imgFile: cd.imgFile, hasSub: false,
          quote: null, isTmpl: false, fields: cd.fields, cardTitle: cd.title
        };
        c.blocks.push(b);
        // 卡片里的文字字段登记为本站的文字槽（已被其它路径登记过的跳过），可以直接改字
        for (var fi = 0; fi < cd.fields.length; fi++) {
          var f = cd.fields[fi];
          if (f.kind !== 'str' || f.dyn || CARD_RESERVED[f.key]) continue;
          if (!/\S/.test(f.value) || covered[f.tok]) continue;
          if (!CJK_RE.test(f.value) && !/<[a-zA-Z]/.test(f.value)) continue;
          literalCovered(f.tok);
          var tk = toks[f.tok];
          addSlot(group, {
            kind: 'rich', js: true, quote: f.quote, label: '卡片 ' + (i + 1) + ' · ' + f.label, ctx: 'card',
            rawStart: tk.start + 1, rawEnd: tk.end - 1, value: f.value
          });
        }
      });
      group._cards[arrIdx] = c;
      return c;
    }
    /** 收集 [a,b] 内的局部数组变量与“参数索引对象属性”别名（const qs = QUIZ_DATA[unit]） */
    function buildCardEnv(bs, be, argVals) {
      var local = {}, alias = {};
      for (var k = bs; k <= be; k++) {
        var t = toks[k];
        if (t.type !== 'ident' || (t.value !== 'const' && t.value !== 'let' && t.value !== 'var')) continue;
        if (!(toks[k + 1] && toks[k + 1].type === 'ident' && toks[k + 2] && toks[k + 2].type === 'punct' && toks[k + 2].value === '=')) continue;
        var nm = toks[k + 1].value, v = toks[k + 3];
        if (!v) continue;
        if (v.type === 'punct' && v.value === '[') {
          if (!local[nm]) local[nm] = { name: nm, arrIdx: k + 3 };
        } else if (v.type === 'ident' && toks[k + 4] && toks[k + 4].type === 'punct' && toks[k + 4].value === '[' &&
                   toks[k + 5] && toks[k + 5].type === 'ident' && toks[k + 6] && toks[k + 6].type === 'punct' && toks[k + 6].value === ']') {
          var objName = v.value, pname = toks[k + 5].value;
          if (argVals && argVals[pname] !== undefined && globalObjDefs[objName] !== undefined) {
            var oo = objByOpen[globalObjDefs[objName]];
            if (oo) {
              for (var pi = 0; pi < oo.props.length; pi++) {
                var pp = oo.props[pi];
                if (pp.name === argVals[pname] && pp.startIdx <= pp.endIdx && toks[pp.startIdx].type === 'punct' && toks[pp.startIdx].value === '[') {
                  alias[nm] = { name: objName + '[' + argVals[pname] + ']', arrIdx: pp.startIdx };
                }
              }
            }
          }
        }
      }
      return { local: local, alias: alias };
    }
    function resolveCardRef(name, env) {
      if (env.local[name]) return env.local[name];
      if (env.alias[name]) return env.alias[name];
      if (globalArrDefs[name] !== undefined) return { name: name, arrIdx: globalArrDefs[name] };
      return null;
    }
    /** 在 [a,b] 内找对象数组的引用并生成卡片容器；allowAny=false 时只认 X.map / X.forEach 的接收者 */
    function scanCardsInRange(group, a, b, env, allowAny) {
      for (var k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type !== 'ident') continue;
        var prv = toks[k - 1];
        if (prv && prv.type === 'punct' && (prv.value === '.' || prv.value === '?')) continue;
        if (prv && prv.type === 'ident' && (prv.value === 'const' || prv.value === 'let' || prv.value === 'var')) continue;
        var isMap = toks[k + 1] && toks[k + 1].type === 'punct' && toks[k + 1].value === '.' &&
                    toks[k + 2] && toks[k + 2].type === 'ident' && (toks[k + 2].value === 'map' || toks[k + 2].value === 'forEach') &&
                    toks[k + 3] && toks[k + 3].type === 'punct' && toks[k + 3].value === '(';
        if (!isMap && !allowAny) continue;
        var ref = resolveCardRef(t.value, env);
        if (!ref) continue;
        addCardsContainer(group, ref.arrIdx, ref.name, '卡片组：' + ref.name);
      }
    }
    /** 找出 [a,b] 里对脚本内辅助函数的调用与裸引用（ctrls:classifyHTML / ctrls:()=>quizHTML('L1')） */
    function findHelperCalls(a, b) {
      var out = [];
      for (var k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type !== 'ident' || !funcs[t.value]) continue;
        var prv = toks[k - 1], nxt = toks[k + 1];
        if (prv && prv.type === 'punct' && (prv.value === '.' || prv.value === '?')) continue;
        if (prv && prv.type === 'ident' && prv.value === 'function') continue;
        if (nxt && nxt.type === 'punct' && nxt.value === '(') {
          var cl = mp[k + 1];
          if (!(cl > k + 1)) continue;
          var args = [], s = k + 2;
          while (s < cl) {
            var e = s;
            while (e < cl) {
              var te = toks[e];
              if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) {
                if (mp[e] < 0) { e = cl; break; }
                e = mp[e] + 1; continue;
              }
              if (te.type === 'punct' && te.value === ',') break;
              e++;
            }
            if (e > s) args.push({ s: s, e: e - 1 });
            s = e + 1;
          }
          out.push({ name: t.value, idx: k, args: args });
        } else {
          out.push({ name: t.value, idx: k, args: null });
        }
      }
      return out;
    }
    /** 递归：沿着辅助函数调用 / 引用，找里头用到的卡片数据数组 */
    function collectHelperCards(group, name, callSite, seen, depth) {
      if (depth > 4) return;
      var f = funcs[name];
      if (!f) return;
      var argVals = {};
      if (callSite && callSite.args && f.params) {
        for (var ai = 0; ai < f.params.length && ai < callSite.args.length; ai++) {
          var ar = callSite.args[ai];
          if (ar.s === ar.e && (toks[ar.s].type === 'str' || toks[ar.s].type === 'tmpl')) {
            var ad = decodeLiteral(doc, toks[ar.s]);
            if (ad.text.indexOf(HOLE) < 0) argVals[f.params[ai]] = ad.text;
          }
        }
      }
      var env = buildCardEnv(f.bodyStart, f.bodyEnd, argVals);
      scanCardsInRange(group, f.bodyStart, f.bodyEnd, env, true);
      var inner = findHelperCalls(f.bodyStart, f.bodyEnd);
      for (var i = 0; i < inner.length; i++) {
        var cs = inner[i];
        if (cs.name === name || seen[cs.name]) continue;
        seen[cs.name] = 1;
        collectHelperCards(group, cs.name, cs, seen, depth + 1);
      }
    }

    /* ---------- 多段字符串 `+` 拼接成的 HTML（单字面量抓不到结构的控件区）---------- */
    /**
     * 把 `'<div>'+'<button>..</button>'+...` 这样的 + 链拼成一个虚拟 HTML 文本。
     * 字面量片段给出“字符 → 源码位置”的映射；动态表达式（.map(...) 等）用一个 HOLE 占位。
     * 返回的 region 带 rawStartAt/rawEndAt：只有块边界正好落在字面量片段首尾的块才可安全整体移动。
     */
    function buildChainRegion(a, b) {
      while (a < b && toks[a].type === 'punct' && toks[a].value === '(' && mp[a] === b) { a++; b--; }
      if (a > b) return null;
      var parts = [], text = '', srcBnd = [], any = false, quote = null;
      var s = a;
      while (s <= b) {
        var e = s;
        while (e <= b) {
          var te = toks[e];
          if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) {
            var mc = mp[e];
            if (mc < 0 || mc > b) return null;
            e = mc + 1; continue;
          }
          if (te.type === 'punct' && te.value === '+') break;
          if (te.type === 'punct' && (te.value === '?' || te.value === ':' || te.value === '||' || te.value === '&&' || te.value === '=' || te.value === ',' || te.value === ';')) return null;
          e++;
        }
        var sEnd = e - 1;
        if (sEnd < s) return null;
        if (s === sEnd && (toks[s].type === 'str' || toks[s].type === 'tmpl')) {
          var tok = toks[s];
          var dec = decodeLiteral(doc, tok);
          var cs0 = text.length, cm = [];
          for (var ci = 0; ci < dec.text.length; ci++) { text += dec.text[ci]; srcBnd.push(dec.bnd[ci]); cm.push(dec.bnd[ci]); }
          parts.push({ literal: true, tokIdx: s, tokStart: tok.start, tokEnd: tok.end, charStart: cs0, charEnd: text.length, bnd: dec.bnd, decText: dec.text });
          if (quote === null) quote = dec.quote;
          any = true;
        } else {
          var cs1 = text.length;
          text += HOLE; srcBnd.push(-1);
          parts.push({ literal: false, tokIdx: -1, charStart: cs1, charEnd: text.length, tokStart: toks[s].start, tokEnd: toks[sEnd].end });
        }
        s = e + 1;
      }
      if (!any) return null;
      srcBnd.push(-1);
      function partAt(pos, forEnd) {
        var ip = forEnd ? pos - 1 : pos;
        if (ip < 0 || ip >= text.length) return null;
        for (var i = 0; i < parts.length; i++) if (ip >= parts[i].charStart && ip < parts[i].charEnd) return parts[i];
        return null;
      }
      var region = {
        chain: true, js: true, text: text, quote: quote, isTmpl: false, parts: parts,
        hasHtml: /<[a-zA-Z\/]/.test(text), title: '控件区',
        rawStartAt: function (pos) {
          var p = partAt(pos, false);
          if (!p) return -1;
          if (!p.literal) return -1;
          if (pos === p.charStart) return p.tokStart;
          return p.bnd[pos - p.charStart] >= 0 ? p.bnd[pos - p.charStart] : -1;
        },
        rawEndAt: function (pos) {
          if (pos <= 0) return -1;
          var p = partAt(pos, true);
          if (!p) return -1;
          if (!p.literal) return -1;
          if (pos === p.charEnd) return p.tokEnd;
          var l = pos - p.charStart;
          return p.bnd[l] >= 0 ? p.bnd[l] : -1;
        },
        isAlignedStart: function (pos) { var p = partAt(pos, false); return !!(p && p.literal && pos === p.charStart); },
        isAlignedEnd: function (pos) { var p = partAt(pos, true); return !!(p && p.literal && pos === p.charEnd); }
      };
      return region;
    }
    function addChainRegion(group, s, e) {
      var region = buildChainRegion(s, e);
      if (!region || !region.hasHtml) return false;
      region.parts.forEach(function (p) {
        if (p.literal && !covered[p.tokIdx]) addHtmlLiteralSlots(group, p.tokIdx, '', '控件文字', true);
      });
      var before = containers.length;
      addHtmlContainers(group, region);
      if (containers.length > before) return true;
      // 没能形成有用的拼接容器：退回到逐字面量处理（其中完整成块的 HTML 字面量仍会单独成容器）
      region.parts.forEach(function (p) {
        if (p.literal && p.decText && /<[a-zA-Z]/.test(p.decText)) htmlRegs.push({ litIdx: p.tokIdx, group: group });
      });
      return false;
    }
    /** 从 ctrls 表达式（或其数组元素）里找 + 拼接的 HTML 段 */
    function addCtrlsChains(group, a, b) {
      var k;
      while (a <= b && toks[a].type === 'punct' && toks[a].value === '(' && mp[a] === b) { a++; b--; }
      for (k = a; k <= b; k++) {
        var t = toks[k];
        if (t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) {
          var mc = mp[k];
          if (t.value === '[' && k === a && mc === b) break; // 数组整体统一处理
          if (mc > k) { k = mc; continue; }
        }
        if (t.type === 'punct' && t.value === '=>') { a = k + 1; break; }
        if (t.type === 'punct' && (t.value === ';' || t.value === '{')) return; // 语句块体：跳过
      }
      while (a <= b && toks[a].type === 'punct' && toks[a].value === '(' && mp[a] === b) { a++; b--; }
      if (a > b) return;
      if (toks[a].type === 'punct' && toks[a].value === '[' && mp[a] === b) {
        var ar = arrayRanges(a);
        if (!ar) return;
        ar.els.forEach(function (el) {
          if (el.s === el.e && (toks[el.s].type === 'str' || toks[el.s].type === 'tmpl')) return;
          if (el.s === el.e) return;
          addChainRegion(group, el.s, el.e);
        });
        return;
      }
      if (a === b) return; // 单个字面量沿用原有路径
      if (toks[a].type === 'str' || toks[a].type === 'tmpl') {
        if (a === b) return;
      }
      addChainRegion(group, a, b);
    }
    /** 函数体里顶层 return 的表达式区间（箭头表达式体直接返回整个表达式） */
    function helperReturnRanges(f) {
      if (!f.block) return [[f.bodyStart, f.bodyEnd]];
      var out = [], k = f.bodyStart + 1, end = f.bodyEnd;
      while (k < end) {
        var t = toks[k];
        if (t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) {
          var mc = mp[k];
          if (mc > k && mc < end) { k = mc + 1; continue; }
        }
        if (t.type === 'ident' && t.value === 'return') {
          var s = k + 1, e = s;
          while (e < end) {
            var te = toks[e];
            if (te.type === 'punct' && (te.value === '(' || te.value === '[' || te.value === '{')) {
              if (mp[e] < 0) break;
              e = mp[e] + 1; continue;
            }
            if (te.type === 'punct' && (te.value === ';' || te.value === '}')) break;
            e++;
          }
          if (e > s) out.push([s, e - 1]);
          k = e + 1; continue;
        }
        k++;
      }
      return out;
    }
    /** 在一个普通字符串/模板字面量上生成文字槽（ctrls / 辅助函数用：按 HTML 文本节点切） */
    function addHtmlLiteralSlots(group, litIdx, prefix, defaultLabel, noReg) {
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
      if (!noReg) htmlRegs.push({ litIdx: litIdx, group: group });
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

    /** 找出 token 区间内被调用 / 引用的、在本脚本内有定义的辅助函数 */
    function findCalls(a, b) {
      var out = [];
      var cs = findHelperCalls(a, b);
      for (var i = 0; i < cs.length; i++) {
        var nm = cs[i].name;
        if (BUILTIN_CALLS[nm]) continue;
        if (out.indexOf(nm) < 0) out.push(nm);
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
        var allLits = true;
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
          else allLits = false;
          k2 = e + 1;
        }
        return { lits: lits, isArray: true, allLits: allLits };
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

      // 卡片数据：站对象自带的 items / 选项等对象数组（如真实应用的 items）
      o.props.forEach(function (p) {
        if (p.method || p.name === 'brief' || p.name === 'ctrls' || p.name === 'ans') return;
        if (p.startIdx <= p.endIdx && toks[p.startIdx].type === 'punct' && toks[p.startIdx].value === '[' && mp[p.startIdx] === p.endIdx) {
          addCardsContainer(g, p.startIdx, p.name, '卡片组：' + p.name);
        }
      });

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
          // 数组形态的引导语（逐段渲染）：每段可新增 / 删除 / 复制 / 调序
          if (bs.isArray && bs.allLits) addArrayContainer(g, 'brief', '引导语段落', bs.lits);
        }
      }
      // 交互区 ctrls
      if (pmap.ctrls) {
        var cs = valueShape(pmap.ctrls);
        var ctrlsStart = pmap.ctrls.startIdx, ctrlsEnd = pmap.ctrls.endIdx;
        // ① 数据卡片：ctrls 表达式直接引用的对象数组 + 辅助函数（含 .map 回调）里用到的对象数组
        var inlineEnv = buildCardEnv(ctrlsStart, ctrlsEnd, null);
        scanCardsInRange(g, ctrlsStart, ctrlsEnd, inlineEnv, true);
        var callSites = findHelperCalls(ctrlsStart, ctrlsEnd);
        var seenH = {}, seenChain = {};
        callSites.forEach(function (site) {
          var keyH = site.name;
          if (site.args && site.args.length) keyH += '(' + site.args.map(function (a) { return toks[a.s].value; }).join(',') + ')';
          if (!seenH[keyH]) { seenH[keyH] = 1; collectHelperCards(g, site.name, site, {}, 1); }
          // 辅助函数 return 的 + 拼接 HTML → 拼接块容器
          var f0 = funcs[site.name];
          if (f0 && !seenChain[site.name]) {
            seenChain[site.name] = 1;
            helperReturnRanges(f0).forEach(function (rg) {
              if (rg[0] === rg[1]) return; // 单个字面量走原有容器路径
              addChainRegion(g, rg[0], rg[1]);
            });
          }
        });
        if (cs && cs.lits.length) {
          cs.lits.forEach(function (li) { addHtmlLiteralSlots(g, li, '', '控件文字'); });
          // 数组形态的控件区（每个元素一个 HTML 片段）：每块可新增 / 删除 / 复制 / 调序
          if (cs.isArray && cs.allLits) addArrayContainer(g, 'ctrlsarr', '控件块', cs.lits);
        }
        // ② ctrls 本身就是 + 拼接的字面量（或数组里的 + 拼接元素）→ 拼接块容器
        addCtrlsChains(g, ctrlsStart, ctrlsEnd);
        // ③ 间接文案：ctrls 里调用的辅助函数（其余文字槽）
        if (callSites.length) {
          var seen = {};
          callSites.forEach(function (site) {
            if (seen[site.name]) return;
            seen[site.name] = 1;
            var f2 = funcs[site.name];
            if (f2) collectHtmlFromRange(g, f2.bodyStart, f2.bodyEnd, seen, 1);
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

    /* ---------- 内容块容器：静态课件按 section；交互课件按 ctrls / 辅助函数的 HTML 字面量 ---------- */
    if (!stationObjs.length) {
      addStaticBlockContainers();
    } else {
      var seenReg = {};
      htmlRegs.forEach(function (rg) {
        if (seenReg[rg.litIdx]) return;
        seenReg[rg.litIdx] = 1;
        // 已被数组型容器（brief / ctrls 数组）整体收录的字面量，不再单独成容器
        if (rg.group && rg.group._arrLit && rg.group._arrLit[rg.litIdx]) return;
        var tok = toks[rg.litIdx];
        if (!tok) return;
        var dec;
        try { dec = decodeLiteral(doc, tok); } catch (e) { return; }
        if (!/<[a-zA-Z]/.test(dec.text)) return;
        addHtmlContainers(rg.group, { js: true, bnd: dec.bnd, text: dec.text, quote: dec.quote, isTmpl: tok.type === 'tmpl', title: '控件区' });
      });
      // 交互课件里的静态版面（封面 / 结束页等，有文字槽位的那些）：图片与标题 / 说明同样可以调序
      addStaticBlockContainers(true);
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
    var blockTotal = 0;
    containers.forEach(function (c) { blockTotal += c.blocks.length; });
    meta.containers = containers.length;
    meta.blocks = blockTotal;
    return { engine: meta.engine, groups: groups, slots: slots, meta: meta, containers: containers };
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
  function editChanges(slots, edits) {
    var changes = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!Object.prototype.hasOwnProperty.call(edits, s.id)) continue;
      var nv = edits[s.id];
      if (nv === undefined || nv === null) continue;
      if (String(nv) === s.value) continue;
      changes.push({ start: s.rawStart, end: s.rawEnd, text: encodeSlot(s, nv) });
    }
    return changes;
  }

  /** 应用一组互不重叠的替换（{start, end, text}；start===end 表示插入），其余字节原样保留 */
  function applyChanges(doc, changes) {
    changes = changes.slice().sort(function (a, b) { return b.start - a.start || b.end - a.end; });
    var out = doc;
    for (var k = 0; k < changes.length; k++) {
      var c = changes[k];
      out = out.slice(0, c.start) + c.text + out.slice(c.end);
    }
    return out;
  }

  function applyEdits(doc, slots, edits) {
    return applyChanges(doc, editChanges(slots, edits));
  }

  /* ============================== 内容块操作（增 / 删 / 复制 / 调序） ============================== */

  function containerById(parsed, cid) {
    var cs = (parsed && parsed.containers) || [];
    for (var i = 0; i < cs.length; i++) if (cs[i].id === cid) return cs[i];
    return null;
  }
  function blockById(parsed, bid) {
    var cs = (parsed && parsed.containers) || [];
    for (var i = 0; i < cs.length; i++) {
      var bs = cs[i].blocks;
      for (var k = 0; k < bs.length; k++) if (bs[k].id === bid) return bs[k];
    }
    return null;
  }

  /**
   * 计算一次结构操作对应的源码替换（作用在 parsed 所对应的 doc 上）。
   * op: {type:'move', blockId, dir:-1|1} | {type:'remove', blockId} | {type:'duplicate', blockId}
   *   | {type:'insert', cid, afterId?, raw}
   * 返回 {changes:[{start,end,text}], label}；无法执行时抛 Error。
   */
  function planBlockOp(doc, parsed, op) {
    var b = op.blockId ? blockById(parsed, op.blockId) : null;
    var c = op.cid ? containerById(parsed, op.cid) : (b ? containerById(parsed, b.cid) : null);
    if (!c) throw new Error('找不到要操作的内容块（请刷新页面后重试）');
    var list = c.blocks;
    var isArr = !!c.isArray;
    var sepText = c.sep || ', ';
    var idx = b ? list.indexOf(b) : -1;
    function raw(blk) { return doc.slice(blk.rawStart, blk.rawEnd); }
    function noLocked(blk) {
      if (blk && blk.locked) throw new Error('这一块含动态拼接的片段，不能整体移动 / 复制 / 删除');
    }
    function interBefore(i) {
      var prevEnd = i > 0 ? list[i - 1].rawEnd : c.rawOpenEnd;
      return doc.slice(prevEnd, list[i].rawStart);
    }
    function wsSep(i) {
      var t = interBefore(i);
      return /^\s*$/.test(t) ? t : '';
    }

    if (op.type === 'move') {
      var dir = op.dir === -1 ? -1 : 1;
      var j = idx + dir;
      if (idx < 0) throw new Error('找不到要移动的块');
      if (j < 0 || j >= list.length) throw new Error(dir < 0 ? '已经在最前面了' : '已经在最后面了');
      noLocked(b);
      noLocked(list[j]);
      var a = Math.min(idx, j), b2 = a + 1;
      var A = list[a], B = list[b2];
      var inter = doc.slice(A.rawEnd, B.rawStart);
      return { changes: [{ start: A.rawStart, end: B.rawEnd, text: raw(B) + inter + raw(A) }], label: dir < 0 ? '上移' : '下移' };
    }
    if (op.type === 'remove') {
      if (idx < 0) throw new Error('找不到要删除的块');
      noLocked(b);
      var ch;
      if (isArr) {
        if (list.length === 1) ch = { start: list[0].rawStart, end: list[0].rawEnd, text: '' };
        else if (idx < list.length - 1) ch = { start: list[idx].rawStart, end: list[idx + 1].rawStart, text: '' };
        else ch = { start: list[idx - 1].rawEnd, end: list[idx].rawEnd, text: '' };
      } else {
        var ib = interBefore(idx);
        if (idx > 0) {
          ch = /^\s*$/.test(ib) ? { start: list[idx - 1].rawEnd, end: list[idx].rawEnd, text: '' }
            : { start: list[idx].rawStart, end: list[idx].rawEnd, text: '' };
        } else {
          ch = /^\s*$/.test(ib) ? { start: c.rawOpenEnd, end: list[0].rawEnd, text: '' }
            : { start: list[0].rawStart, end: list[0].rawEnd, text: '' };
        }
      }
      return { changes: [ch], label: '删除' };
    }
    if (op.type === 'duplicate') {
      if (idx < 0) throw new Error('找不到要复制的块');
      noLocked(b);
      var sep = isArr ? sepText : wsSep(idx);
      return { changes: [{ start: b.rawEnd, end: b.rawEnd, text: sep + raw(b) }], label: '复制' };
    }
    if (op.type === 'insert') {
      if (typeof op.raw !== 'string' || !op.raw) throw new Error('没有可插入的内容');
      var after = op.afterId ? blockById(parsed, op.afterId) : null;
      var pos, sepI;
      if (after) {
        if (after.cid !== c.id) throw new Error('插入位置不在这个容器里');
        noLocked(after);
        pos = after.rawEnd; sepI = list.indexOf(after);
      } else if (c.kind === 'chain' && c.rawExprEnd > 0) {
        // 拼接容器：追加到整条 + 链末尾（最后一块可能夹在字面量中间，不能插在它内部）
        return { changes: [{ start: c.rawExprEnd, end: c.rawExprEnd, text: (c.sep || ' + ') + op.raw }], label: '新增' };
      } else {
        var lastB = list[list.length - 1];
        noLocked(lastB);
        pos = lastB.rawEnd; sepI = list.length - 1;
      }
      var sep2 = isArr ? sepText : wsSep(sepI);
      return { changes: [{ start: pos, end: pos, text: sep2 + op.raw }], label: '新增' };
    }
    throw new Error('不支持的操作：' + op.type);
  }

  /**
   * 生成“新增一段”要插入的源码片段（已按容器类型完成 JS 转义 / HTML 转义）。
   * tplId: 空 / '__p' / '__h3' / '__part' / '__para'（空白模板），或某个现有块的 id（仿照它，按 texts 替换其中的文字段）
   * 注意：数组型容器（brief / ctrls 数组）里的每一块是“一个完整 JS 字面量”，需要带上引号 / 反引号；
   *       而 HTML 容器（哪怕位于模板字符串内部）插入的是 HTML 片段，只转义、不再包引号。
   */
  function buildInsertRaw(parsed, cid, tplId, texts) {
    texts = texts || [];
    var c = containerById(parsed, cid);
    if (!c) throw new Error('找不到要插入的容器');
    // 数据卡片容器：每个块是一个对象字面量 {…}；仿照现有卡片或在第一张卡片的字段骨架上新建
    if (c.kind === 'cards') {
      var ctpl = (tplId && tplId !== '__card') ? blockById(parsed, tplId) : c.blocks[0];
      if (!ctpl) throw new Error('没有可仿照的卡片');
      if (ctpl.cid !== cid) throw new Error('模板不属于这个容器');
      var dec0 = ctpl.dec, reps = [], ti = 0, fl = ctpl.fields || [];
      for (var fi = 0; fi < fl.length; fi++) {
        var f = fl[fi];
        if (!f.edit || f.dyn) continue;
        var nv = ti < texts.length ? texts[ti] : undefined; ti++;
        if (f.kind === 'str') {
          var sv = nv === undefined ? f.value : String(nv == null ? '' : nv);
          if (sv === f.value) continue;
          reps.push({ s: f.tStart, e: f.tEnd, t: escapeForJs(sv, f.quote) });
        } else if (f.kind === 'strarr') {
          var cur = f.items.map(function (x) { return x.value; }).join('\n');
          var s2 = nv === undefined ? cur : String(nv == null ? '' : nv);
          if (s2 === cur) continue;
          var q2 = f.quote || "'";
          var arr = s2.split(/\r?\n/).map(function (x) { return q2 + escapeForJs(x, q2) + q2; });
          reps.push({ s: f.aStart, e: f.aEnd, t: '[' + arr.join(',') + ']' });
        }
      }
      reps.sort(function (a, b) { return b.s - a.s; });
      for (var ri = 0; ri < reps.length; ri++) {
        var rp = reps[ri];
        dec0 = dec0.slice(0, rp.s) + rp.t + dec0.slice(rp.e);
      }
      return dec0;
    }
    var quote = c.quote || '"';
    function wrap(s) { return quote === '`' ? '`' + s + '`' : quote + s + quote; }
    if (c.kind === 'brief') {
      var t0 = escapeForJs(String(texts[0] == null ? '' : texts[0]), quote);
      return wrap(t0);
    }
    var dec;
    if (tplId && BLANK_DEFS[tplId]) dec = BLANK_DEFS[tplId].html(texts);
    else {
      var tpl = tplId ? blockById(parsed, tplId) : null;
      if (!tpl) throw new Error('找不到样式模板');
      if (tpl.cid !== cid) throw new Error('模板不属于这个容器');
      dec = replaceHtmlTexts(tpl.dec, texts);
    }
    // 模板里无法静态还原的 ${…} 占位不能变成 NUL 字符写进源码
    dec = dec.split(HOLE).join('');
    if (!c.js) return dec;
    var esc = escapeForJs(dec, quote);
    return c.isArray ? wrap(esc) : esc;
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
    syntaxCheck: syntaxCheck,
    editChanges: editChanges,
    applyChanges: applyChanges,
    containerById: containerById,
    blockById: blockById,
    planBlockOp: planBlockOp,
    buildInsertRaw: buildInsertRaw,
    BLANK_DEFS: BLANK_DEFS
  };
});
