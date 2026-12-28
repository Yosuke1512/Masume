(() => {
  'use strict';

  /* ================= 基本設定とアドレス ================= */
  const COLS = 26, ROWS = 100, HEADER_W = 48, DEFAULT_W = 96, MIN_W = 40, MAX_W = 640;
  const STORE_KEY = 'masume:v2', LEGACY_STORE_KEY = 'masume:v1';
  const MAX_SHEET_NAME = 31;
  const FILLS = new Set(['gray', 'green', 'yellow', 'red', 'blue']);
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const $ = s => document.querySelector(s);

  function colName(c) {
    let s = '';
    for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }
  function colIndex(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
  const key = (r, c) => colName(c) + (r + 1);
  function parseKey(k) { const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(k); return m ? { r: +m[2] - 1, c: colIndex(m[1]) } : null; }
  const inBounds = (r, c) => r >= 0 && r < ROWS && c >= 0 && c < COLS;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
  // 全角英数記号を半角に（IME で入力した「＝ＳＵＭ（Ａ１）」なども数式として扱う）
  const toHalf = s => s.replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');

  function normalizeFormula(raw) {
    const body = raw.slice(1).replace(/[“”＂]/g, '"');
    return '=' + body.split(/("(?:[^"]|"")*")/).map((seg, i) => (i % 2 ? seg : toHalf(seg).replace(/、/g, ','))).join('');
  }

  // 「A3:D9」「b4」のような番地・範囲の文字列を読む（全角や $ 付きでもよい）
  function parseRangeRef(text) {
    const m = /^\s*\$?([A-Z]{1,3})\$?(\d+)\s*(?::\s*\$?([A-Z]{1,3})\$?(\d+)\s*)?$/.exec(toHalf(String(text)).toUpperCase());
    if (!m) return null;
    const p = { r: +m[2] - 1, c: colIndex(m[1]) }, q = m[3] ? { r: +m[4] - 1, c: colIndex(m[3]) } : p;
    if (!inBounds(p.r, p.c) || !inBounds(q.r, q.c)) return null;
    return { r0: Math.min(p.r, q.r), r1: Math.max(p.r, q.r), c0: Math.min(p.c, q.c), c1: Math.max(p.c, q.c) };
  }
  const rangeText = g => (g.r0 === g.r1 && g.c0 === g.c1 ? key(g.r0, g.c0) : `${key(g.r0, g.c0)}:${key(g.r1, g.c1)}`);

  // シート名の比較は全角・半角と大文字・小文字を区別しない（数式は全角が半角に直されるため）
  const normName = s => toHalf(String(s)).trim().toLowerCase();
  // 引用符なしで書けるシート名に使えない文字。これを含む名前は 'シート 2'!A1 のように囲む
  const SHEET_NAME_SPECIAL = /[\s!'"()+\-*/^&=<>,:%$#]/;
  const formatSheetRef = name => (SHEET_NAME_SPECIAL.test(name) ? `'${name.replace(/'/g, "''")}'` : name);

  /* ================= 値と書式 ================= */
  class FErr { constructor(code) { this.code = code; } }
  const E = { DIV: '#DIV/0!', REF: '#REF!', NAME: '#NAME?', VAL: '#VALUE!', CIRC: '#CIRC!', PARSE: '#ERROR!', NUM: '#NUM!' };
  const mkErr = code => new FErr(code);
  const isErr = v => v instanceof FErr;
  const isRange = v => v !== null && typeof v === 'object' && v.range === true;
  const isFormula = v => typeof v === 'string' && v.length > 1 && v[0] === '=';

  function parseNumber(input) {
    let t = toHalf(String(input)).trim().replace(/￥/g, '¥');
    let pct = false, neg = false;
    if (t.endsWith('%')) { pct = true; t = t.slice(0, -1).trim(); }
    if (t[0] === '-' || t[0] === '+') { neg = t[0] === '-'; t = t.slice(1); }
    if (t[0] === '¥' || t[0] === '$') t = t.slice(1);
    if (!/\d/.test(t) || !/^(\d{1,3}(,\d{3})+|\d*)(\.\d+)?(e[-+]?\d+)?$/i.test(t)) return null;
    let n = parseFloat(t.replace(/,/g, ''));
    if (neg) n = -n;
    if (pct) n /= 100;
    return Number.isFinite(n) ? n : null;
  }
  function literal(raw) {
    const n = parseNumber(raw);
    if (n !== null) return n;
    const u = raw.trim().toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return raw;
  }

  const nfCache = new Map();
  function grouped(v, dec) {
    let f = nfCache.get(dec);
    if (!f) { f = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: dec, maximumFractionDigits: dec }); nfCache.set(dec, f); }
    return f.format(v);
  }
  function generalNum(v) {
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e12 || a < 1e-6) return v.toExponential(4).replace(/\.?0+e/, 'e');
    return String(Number(v.toPrecision(11)));
  }
  function decimalsOf(v) { const m = /\.(\d+)/.exec(generalNum(v)); return m ? m[1].length : 0; }
  function formatNumber(v, s) {
    const dec = s.dec;
    switch (s.nf) {
      case 'number': return grouped(v, dec ?? 0);
      case 'currency': return (v < 0 ? '-' : '') + '¥' + grouped(Math.abs(v), dec ?? 0);
      case 'percent': return grouped(v * 100, dec ?? 1) + '%';
      default: return dec != null ? v.toFixed(dec) : generalNum(v);
    }
  }
  function formatValue(v, s) {
    if (v === null) return { text: '', kind: 'empty' };
    if (isErr(v)) return { text: v.code, kind: 'err' };
    if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', kind: 'bool' };
    if (typeof v === 'number') return { text: formatNumber(v, s), kind: 'num' };
    return { text: String(v), kind: 'str' };
  }

  function toStr(v) {
    if (v === null || v === undefined) return '';
    if (isErr(v)) return v.code;
    if (typeof v === 'number') return generalNum(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  }
  function toNum(v) {
    if (isErr(v)) return v;
    if (v === null || v === '') return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = parseNumber(v);
    return n === null ? mkErr(E.VAL) : n;
  }
  function truthy(v) {
    if (isErr(v)) return v;
    if (v === null) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    const u = String(v).toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return mkErr(E.VAL);
  }

  /* ================= 数式パーサ ================= */
  function tokenize(src) {
    const toks = [];
    let i = 0, m;
    while (i < src.length) {
      const rest = src.slice(i);
      if (/^\s/.test(rest)) { i++; continue; }
      // シート名付きの参照: まとめ!B4、'シート 2'!A1
      if ((m = /^(?:'((?:[^']|'')+)'|([^\s!'"()+\-*/^&=<>,:%$#]+))!(\$?[A-Za-z]{1,3}\$?\d+)(?![A-Za-z0-9_.(!])/.exec(rest))) {
        toks.push({ t: 'ref', v: m[3].toUpperCase(), sheet: m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2] });
        i += m[0].length;
        continue;
      }
      if (rest[0] === '"') {
        let j = 1, s = '';
        for (;;) {
          if (j >= rest.length) throw mkErr(E.PARSE);
          if (rest[j] === '"') { if (rest[j + 1] === '"') { s += '"'; j += 2; continue; } break; }
          s += rest[j++];
        }
        toks.push({ t: 'str', v: s }); i += j + 1; continue;
      }
      if (rest.startsWith('#REF!')) { toks.push({ t: 'err', v: E.REF }); i += 5; continue; }
      if ((m = /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(rest))) { toks.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue; }
      if ((m = /^\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_.(!])/.exec(rest))) { toks.push({ t: 'ref', v: m[0].toUpperCase() }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest))) { toks.push({ t: 'id', v: m[0].toUpperCase() }); i += m[0].length; continue; }
      if ((m = /^(<=|>=|<>|[-+*/^&=<>(),:%])/.exec(rest))) { toks.push({ t: 'op', v: m[0] }); i += m[0].length; continue; }
      throw mkErr(E.PARSE);
    }
    return toks;
  }

  function parse(src) {
    const toks = tokenize(src);
    let p = 0;
    const CMP = ['=', '<>', '<', '>', '<=', '>='];
    const isOp = v => p < toks.length && toks[p].t === 'op' && toks[p].v === v;
    const expect = v => { if (!isOp(v)) throw mkErr(E.PARSE); p++; };
    function comparison() {
      let l = concat();
      while (p < toks.length && toks[p].t === 'op' && CMP.includes(toks[p].v)) { const op = toks[p++].v; l = { k: 'bin', op, l, r: concat() }; }
      return l;
    }
    function concat() { let l = additive(); while (isOp('&')) { p++; l = { k: 'bin', op: '&', l, r: additive() }; } return l; }
    function additive() { let l = term(); while (isOp('+') || isOp('-')) { const op = toks[p++].v; l = { k: 'bin', op, l, r: term() }; } return l; }
    function term() { let l = power(); while (isOp('*') || isOp('/')) { const op = toks[p++].v; l = { k: 'bin', op, l, r: power() }; } return l; }
    function power() { let l = prefix(); while (isOp('^')) { p++; l = { k: 'bin', op: '^', l, r: prefix() }; } return l; }
    function prefix() {
      if (isOp('-')) { p++; return { k: 'neg', e: prefix() }; }
      if (isOp('+')) { p++; return prefix(); }
      return postfix();
    }
    function postfix() { let e = primary(); while (isOp('%')) { p++; e = { k: 'pct', e }; } return e; }
    function primary() {
      const t = toks[p++];
      if (!t) throw mkErr(E.PARSE);
      if (t.t === 'num' || t.t === 'str') return { k: t.t, v: t.v };
      if (t.t === 'err') return { k: 'err', v: t.v };
      if (t.t === 'ref') {
        if (isOp(':')) {
          p++;
          const t2 = toks[p++];
          if (!t2 || t2.t !== 'ref') throw mkErr(E.PARSE);
          // まとめ!A1:B3 の右側はシート名を省略する。付ける場合は左と同じシートに限る
          if (t2.sheet !== undefined && (t.sheet === undefined || normName(t2.sheet) !== normName(t.sheet))) throw mkErr(E.PARSE);
          return { k: 'range', a: t.v, b: t2.v, sheet: t.sheet };
        }
        return { k: 'ref', v: t.v, sheet: t.sheet };
      }
      if (t.t === 'id') {
        if (isOp('(')) {
          p++;
          const args = [];
          if (!isOp(')')) { args.push(comparison()); while (isOp(',')) { p++; args.push(comparison()); } }
          expect(')');
          return { k: 'fn', name: t.v, args };
        }
        if (t.v === 'TRUE' || t.v === 'FALSE') return { k: 'bool', v: t.v === 'TRUE' };
        throw mkErr(E.NAME);
      }
      if (t.t === 'op' && t.v === '(') { const e = comparison(); expect(')'); return e; }
      throw mkErr(E.PARSE);
    }
    const ast = comparison();
    if (p < toks.length) throw mkErr(E.PARSE);
    return ast;
  }

  /* ================= 評価 ================= */
  let memo = new Map();
  const visiting = new Set();
  const astCache = new Map();

  function getAst(formula) {
    let a = astCache.get(formula);
    if (a === undefined) {
      try { a = parse(formula.slice(1)); }
      catch (e) { a = { k: 'err', v: e instanceof FErr ? e.code : E.PARSE }; }
      if (astCache.size > 5000) astCache.clear();
      astCache.set(formula, a);
    }
    return a;
  }

  // いま計算している数式が属するシート。シート名のない参照はこのシートを指す
  let evalSheet = null;
  const cellValue = k => cellValueIn(activeSheet(), k);

  function cellValueIn(sheet, k) {
    const mk = sheet.id + '!' + k;
    if (memo.has(mk)) return memo.get(mk);
    const cell = sheet.cells[k];
    let val;
    if (!cell || cell.v === '') val = null;
    else if (isFormula(cell.v)) {
      if (visiting.has(mk)) return mkErr(E.CIRC);
      visiting.add(mk);
      const outer = evalSheet;
      evalSheet = sheet;
      try {
        val = evalNode(getAst(cell.v));
        if (isRange(val)) val = val.vals.length === 1 ? val.vals[0] : mkErr(E.VAL);
        if (val === null) val = 0;
        if (typeof val === 'number' && !Number.isFinite(val)) val = mkErr(E.NUM);
      } catch (e) {
        val = e instanceof FErr ? e : mkErr(E.PARSE);
      } finally {
        visiting.delete(mk);
        evalSheet = outer;
      }
    } else val = literal(cell.v);
    memo.set(mk, val);
    return val;
  }

  // 存在しないシート名を指す参照は #REF! になる（シートを削除したときなど）
  const sheetFor = name => (name === undefined ? evalSheet || activeSheet() : findSheet(name));
  function refVal(ref, sheetName) {
    const sheet = sheetFor(sheetName), p = parseKey(ref);
    if (!sheet || !p || !inBounds(p.r, p.c)) return mkErr(E.REF);
    return cellValueIn(sheet, key(p.r, p.c));
  }
  function rangeVal(a, b, sheetName) {
    const sheet = sheetFor(sheetName), p = parseKey(a), q = parseKey(b);
    if (!sheet || !p || !q || !inBounds(p.r, p.c) || !inBounds(q.r, q.c)) return mkErr(E.REF);
    const r0 = Math.min(p.r, q.r), r1 = Math.max(p.r, q.r), c0 = Math.min(p.c, q.c), c1 = Math.max(p.c, q.c);
    const vals = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) vals.push(cellValueIn(sheet, key(r, c)));
    return { range: true, vals, h: r1 - r0 + 1, w: c1 - c0 + 1 };
  }

  function evalNode(n) {
    switch (n.k) {
      case 'num': case 'str': case 'bool': return n.v;
      case 'err': return mkErr(n.v);
      case 'ref': return refVal(n.v, n.sheet);
      case 'range': return rangeVal(n.a, n.b, n.sheet);
      case 'neg': { const x = toNum(scalar(n.e)); return isErr(x) ? x : -x; }
      case 'pct': { const x = toNum(scalar(n.e)); return isErr(x) ? x : x / 100; }
      case 'bin': return binop(n.op, scalar(n.l), scalar(n.r));
      case 'fn': { const f = FN[n.name]; return f ? f(n.args) : mkErr(E.NAME); }
    }
    return mkErr(E.PARSE);
  }
  function scalar(node) {
    const v = evalNode(node);
    if (isRange(v)) return v.vals.length === 1 ? v.vals[0] : mkErr(E.VAL);
    return v;
  }
  const nz = v => (v === null ? 0 : v);

  function compare(op, a, b) {
    if (a === null) a = typeof b === 'string' ? '' : 0;
    if (b === null) b = typeof a === 'string' ? '' : 0;
    const rank = v => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
    let c;
    if (rank(a) !== rank(b)) c = rank(a) - rank(b);
    else if (typeof a === 'string') { const x = a.toLowerCase(), y = b.toLowerCase(); c = x < y ? -1 : x > y ? 1 : 0; }
    else { const x = +a, y = +b; c = x < y ? -1 : x > y ? 1 : 0; }
    switch (op) {
      case '=': return c === 0;
      case '<>': return c !== 0;
      case '<': return c < 0;
      case '>': return c > 0;
      case '<=': return c <= 0;
      default: return c >= 0;
    }
  }
  function binop(op, a, b) {
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (op === '&') return toStr(a) + toStr(b);
    if (['=', '<>', '<', '>', '<=', '>='].includes(op)) return compare(op, a, b);
    const x = toNum(a), y = toNum(b);
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return y === 0 ? mkErr(E.DIV) : x / y;
      case '^': { const r = Math.pow(x, y); return Number.isFinite(r) ? r : mkErr(E.NUM); }
    }
    return mkErr(E.PARSE);
  }

  /* ================= 関数 ================= */
  function argVals(args) {
    const out = [];
    for (const a of args) {
      const v = evalNode(a);
      if (isRange(v)) for (const x of v.vals) out.push({ v: x, direct: false });
      else out.push({ v, direct: a.k !== 'ref' });
    }
    return out;
  }
  function numbers(args) {
    const out = [];
    for (const { v, direct } of argVals(args)) {
      if (isErr(v)) return v;
      if (typeof v === 'number') out.push(v);
      else if (direct && v !== null) { const n = toNum(v); if (isErr(n)) return n; out.push(n); }
    }
    return out;
  }
  const withNums = f => args => { const n = numbers(args); return isErr(n) ? n : f(n); };
  const sum = n => n.reduce((s, x) => s + x, 0);
  function fn1(args, f) {
    if (args.length !== 1) return mkErr(E.VAL);
    const x = toNum(scalar(args[0]));
    return isErr(x) ? x : f(x);
  }
  function fn2(args, f) {
    if (args.length !== 2) return mkErr(E.VAL);
    const x = toNum(scalar(args[0])), y = toNum(scalar(args[1]));
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    return f(x, y);
  }
  function strFn(args, f) {
    if (args.length !== 1) return mkErr(E.VAL);
    const v = scalar(args[0]);
    return isErr(v) ? v : f(toStr(v));
  }
  function logic(args, f) {
    const vs = [];
    for (const { v, direct } of argVals(args)) {
      if (isErr(v)) return v;
      if (v === null || (typeof v === 'string' && !direct)) continue;
      const b = truthy(v);
      if (isErr(b)) return b;
      vs.push(b);
    }
    return vs.length ? f(vs) : mkErr(E.VAL);
  }
  function roundTo(x, d) {
    const f = Math.pow(10, d), y = Math.abs(x) * f;
    return (Math.sign(x) * Math.round(y + 1e-9 * Math.max(1, y))) / f;
  }
  function safe(f) { try { return f(); } catch (e) { if (e instanceof FErr) return e; throw e; } }
  const asRange = v => (isErr(v) ? v : isRange(v) ? v : { range: true, vals: [v], h: 1, w: 1 });

  function matcher(crit) {
    let op = '=', rhs = crit;
    if (typeof crit === 'string') {
      const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(crit);
      op = m[1] || '=';
      const n = parseNumber(m[2]);
      rhs = n !== null ? n : m[2];
    }
    return v => {
      if (isErr(v)) return false;
      if (typeof rhs === 'number') return typeof v === 'number' ? compare(op, v, rhs) : op === '<>';
      if (typeof rhs === 'boolean') return typeof v === 'boolean' ? compare(op, v, rhs) : op === '<>';
      if (op === '=' || op === '<>') {
        const hit = toStr(v).toLowerCase() === String(rhs).toLowerCase();
        return op === '=' ? hit : !hit;
      }
      return typeof v === 'string' && compare(op, v, rhs);
    };
  }
  function condAgg(args, mode) {
    if (args.length < 2 || args.length > (mode === 'sum' ? 3 : 2)) return mkErr(E.VAL);
    const rng = asRange(evalNode(args[0]));
    if (isErr(rng)) return rng;
    const crit = scalar(args[1]);
    if (isErr(crit)) return crit;
    const sumR = args[2] ? asRange(evalNode(args[2])) : rng;
    if (isErr(sumR)) return sumR;
    const test = matcher(crit);
    let total = 0, count = 0;
    rng.vals.forEach((v, i) => {
      if (!test(v)) return;
      count++;
      const rr = Math.floor(i / rng.w), cc = i % rng.w;
      const s = rr < sumR.h && cc < sumR.w ? sumR.vals[rr * sumR.w + cc] : null;
      if (typeof s === 'number') total += s;
    });
    return mode === 'sum' ? total : count;
  }

  const FN = {
    SUM: withNums(sum),
    AVERAGE: withNums(n => (n.length ? sum(n) / n.length : mkErr(E.DIV))),
    MIN: withNums(n => (n.length ? Math.min(...n) : 0)),
    MAX: withNums(n => (n.length ? Math.max(...n) : 0)),
    PRODUCT: withNums(n => (n.length ? n.reduce((s, x) => s * x, 1) : 0)),
    MEDIAN: withNums(n => {
      if (!n.length) return mkErr(E.NUM);
      const s = [...n].sort((a, b) => a - b), m = s.length >> 1;
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }),
    COUNT: args => argVals(args).filter(({ v }) => typeof v === 'number').length,
    COUNTA: args => argVals(args).filter(({ v }) => v !== null && v !== '').length,
    SUMIF: args => condAgg(args, 'sum'),
    COUNTIF: args => condAgg(args, 'count'),
    ROUND: args => {
      if (args.length < 1 || args.length > 2) return mkErr(E.VAL);
      const x = toNum(scalar(args[0])), d = args[1] ? toNum(scalar(args[1])) : 0;
      if (isErr(x)) return x;
      if (isErr(d)) return d;
      return roundTo(x, Math.trunc(d));
    },
    INT: args => fn1(args, Math.floor),
    ABS: args => fn1(args, Math.abs),
    SQRT: args => fn1(args, x => (x < 0 ? mkErr(E.NUM) : Math.sqrt(x))),
    MOD: args => fn2(args, (x, y) => (y === 0 ? mkErr(E.DIV) : x - y * Math.floor(x / y))),
    POWER: args => fn2(args, (x, y) => { const r = Math.pow(x, y); return Number.isFinite(r) ? r : mkErr(E.NUM); }),
    IF: args => {
      if (args.length < 2 || args.length > 3) return mkErr(E.VAL);
      const c = truthy(scalar(args[0]));
      if (isErr(c)) return c;
      return c ? nz(scalar(args[1])) : args[2] ? nz(scalar(args[2])) : false;
    },
    IFERROR: args => {
      if (args.length !== 2) return mkErr(E.VAL);
      const v = safe(() => scalar(args[0]));
      return isErr(v) ? nz(scalar(args[1])) : nz(v);
    },
    AND: args => logic(args, vs => vs.every(Boolean)),
    OR: args => logic(args, vs => vs.some(Boolean)),
    NOT: args => {
      if (args.length !== 1) return mkErr(E.VAL);
      const c = truthy(scalar(args[0]));
      return isErr(c) ? c : !c;
    },
    CONCAT: args => {
      let s = '';
      for (const { v } of argVals(args)) { if (isErr(v)) return v; s += toStr(v); }
      return s;
    },
    LEN: args => strFn(args, s => s.length),
    UPPER: args => strFn(args, s => s.toUpperCase()),
    LOWER: args => strFn(args, s => s.toLowerCase()),
    TRIM: args => strFn(args, s => s.trim().replace(/\s+/g, ' ')),
  };
  FN.CONCATENATE = FN.CONCAT;

  // コピー＆ペースト用：相対参照をずらす（$ の付いた部分は固定）
  function shiftFormula(raw, dr, dc) {
    if (!isFormula(raw) || (dr === 0 && dc === 0)) return raw;
    // 文字列と '引用符付きのシート名' はそのまま残す。番地は演算子・括弧・! などの直後にあるものだけを対象にする
    return raw.replace(/("(?:[^"]|"")*")|('(?:[^']|'')*')|(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?=$|[\s+\-*/^&=<>,:%)])/g, (m, str, quoted, d1, col, d2, row, offset, whole) => {
      if (str || quoted) return m;
      const prev = whole[offset - 1];
      if (prev && !/[\s+\-*/^&=<>,:%(!]/.test(prev)) return m;
      let c = colIndex(col.toUpperCase()), r = +row - 1;
      if (!d1) c += dc;
      if (!d2) r += dr;
      if (!inBounds(r, c)) return '#REF!';
      return d1 + colName(c) + d2 + (r + 1);
    });
  }

  // シート名を変えたとき、そのシートを指す数式の参照を新しい名前に書き換える
  function renameSheetRefs(raw, oldName, newName) {
    if (!isFormula(raw)) return raw;
    const target = normName(oldName), repl = formatSheetRef(newName) + '!';
    return raw.replace(/("(?:[^"]|"")*")|'((?:[^']|'')+)'!|([^\s!'"()+\-*/^&=<>,:%$#]+)!/g, (m, str, quoted, plain) => {
      if (str) return m;
      const name = quoted !== undefined ? quoted.replace(/''/g, "'") : plain;
      return normName(name) === target ? repl : m;
    });
  }

  /* ================= 状態 ================= */
  // ブック = 複数のシート。各シートは { id, name, cells, colW, charts, checks } を持ち、表示中のシートの選択とスクロール位置も覚えておく
  const state = { title: '', sheets: [], active: 0, sample: false };
  const activeSheet = () => state.sheets[state.active];
  // 既存の処理は state.cells / state.colW で表示中のシートを扱う
  Object.defineProperty(state, 'cells', { get: () => activeSheet().cells });
  Object.defineProperty(state, 'colW', { get: () => activeSheet().colW });
  const findSheet = name => { const n = normName(name); return state.sheets.find(s => normName(s.name) === n); };
  const newId = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const newSheetId = () => newId('s'), newChartId = () => newId('c'), newCheckId = () => newId('k');
  const makeSheet = (name, cells = {}, colW = Array(COLS).fill(DEFAULT_W), charts = [], checks = []) => ({ id: newSheetId(), name, cells, colW, charts, checks });
  function uniqueSheetName(base) {
    const taken = name => state.sheets.some(s => normName(s.name) === normName(name));
    if (base && !taken(base)) return base;
    const stem = (base || 'シート').slice(0, MAX_SHEET_NAME - 4);
    for (let n = base ? 2 : 1; ; n++) {
      const name = base ? `${stem} (${n})` : `${stem}${n}`;
      if (!taken(name)) return name;
    }
  }
  function sheetNameError(name, except) {
    if (!name) return 'シート名を入力してください';
    if (name.length > MAX_SHEET_NAME) return `シート名は ${MAX_SHEET_NAME} 文字以内にしてください`;
    if (/['!\[\]*?/\\:]/.test(name)) return 'シート名に次の記号は使えません: \' ! [ ] * ? / \\ :';
    if (state.sheets.some(s => s !== except && normName(s.name) === normName(name))) return `「${name}」という名前のシートはすでにあります`;
    return '';
  }

  let sel = { ar: 0, ac: 0, fr: 0, fc: 0 };
  let editing = false, editMode = 'enter', editR = 0, editC = 0, editBaseW = 0;
  let fxActive = false, fxOriginal = '';
  let clip = null, pointRef = null, drag = null, lastPointerTouch = false;
  const undoStack = [], redoStack = [];

  const range = () => ({
    r0: Math.min(sel.ar, sel.fr), r1: Math.max(sel.ar, sel.fr),
    c0: Math.min(sel.ac, sel.fc), c1: Math.max(sel.ac, sel.fc),
  });
  const activeStyle = () => (state.cells[key(sel.ar, sel.ac)] || {}).s || {};

  function sampleState() {
    const cells = {};
    const put = (k, v, s) => { cells[k] = s ? { v: String(v), s: { ...s } } : { v: String(v) }; };
    const yen = { nf: 'currency' };
    const head = { b: true, fill: 'green' };
    put('A1', '2026年 第1四半期の家計', { b: true });
    put('A2', '※ サンプルデータ（金額は架空の例です）', { i: true });
    ['項目', '1月', '2月', '3月', '合計', '月平均', '構成比'].forEach((t, i) => put(colName(i) + 3, t, i ? { ...head, al: 'right' } : head));
    const items = [
      ['家賃', 85000, 85000, 85000],
      ['食費', 42300, 38900, 45120],
      ['光熱費', 14800, 16250, 12900],
      ['通信費', 7480, 7480, 7980],
      ['交通費', 9600, 11200, 8400],
      ['娯楽', 31000, 9500, 22600],
    ];
    items.forEach(([name, ...months], i) => {
      const r = 4 + i;
      put('A' + r, name);
      months.forEach((v, j) => put(colName(1 + j) + r, v, yen));
      put('E' + r, `=SUM(B${r}:D${r})`, yen);
      put('F' + r, `=AVERAGE(B${r}:D${r})`, yen);
      put('G' + r, `=E${r}/E$10`, { nf: 'percent', dec: 1 });
    });
    put('A10', '支出合計', { b: true, fill: 'gray' });
    ['B', 'C', 'D', 'E', 'F'].forEach(c => put(c + 10, `=SUM(${c}4:${c}9)`, { b: true, fill: 'gray', nf: 'currency' }));
    put('G10', '=SUM(G4:G9)', { b: true, fill: 'gray', nf: 'percent', dec: 1 });
    put('A12', '収入');
    [280000, 280000, 295000].forEach((v, j) => put(colName(1 + j) + 12, v, yen));
    put('E12', '=SUM(B12:D12)', yen);
    put('A13', '収支', { b: true });
    ['B', 'C', 'D', 'E'].forEach(c => put(c + 13, `=${c}12-${c}10`, { b: true, nf: 'currency' }));
    put('A14', '貯蓄率');
    ['B', 'C', 'D', 'E'].forEach(c => put(c + 14, `=${c}13/${c}12`, { nf: 'percent', dec: 1 }));
    put('A15', '判定');
    ['B', 'C', 'D', 'E'].forEach(c => put(c + 15, `=IF(${c}14>=$B$17,"達成","要見直し")`, { al: 'right' }));
    put('A17', '目標貯蓄率');
    put('B17', 0.35, { nf: 'percent', dec: 0 });
    // 罫線: 見出しの下に細線、支出合計の上に細線・下に二重線
    for (let c = 0; c < 7; c++) {
      cells[colName(c) + 3].s.bb = 'thin';
      cells[colName(c) + 10].s.bt = 'thin';
      cells[colName(c) + 10].s.bb = 'double';
    }
    const colW = Array(COLS).fill(DEFAULT_W);
    colW[0] = 132; colW[4] = 112; colW[6] = 84;
    const ledger = makeSheet('家計簿', cells, colW);
    ledger.sel = { ar: 3, ac: 4, fr: 3, fc: 4 };
    // 表の右（G列の右隣）に、費目ごとの月別支出の縦棒グラフを置く
    ledger.charts = [{ id: newChartId(), type: 'column', range: 'A3:D9', by: 'col', title: '費目ごとの支出（1〜3月）', x: 784, y: 84, w: 440, h: 280 }];
    // 検算ルール: 縦横の合計の一致、構成比の合計、数式が値で上書きされていないか、金額の範囲
    ledger.checks = [
      { id: newCheckId(), range: 'E10', op: '=', expr: 'SUM(B10:D10)', note: '支出合計が縦と横で一致' },
      { id: newCheckId(), range: 'G10', op: '=', expr: '1', note: '構成比の合計が100%' },
      { id: newCheckId(), range: 'E4:F10', op: 'formula', expr: '', note: '合計と月平均は数式のまま' },
      { id: newCheckId(), range: 'B4:D9', op: '>=', expr: '0', note: '支出の金額は0以上' },
    ];

    // 2枚目は 家計簿!E12 のように、1枚目を参照する数式でまとめる
    const sum = {};
    const put2 = (k, v, s) => { sum[k] = s ? { v: String(v), s: { ...s } } : { v: String(v) }; };
    put2('A1', '第1四半期のまとめ', { b: true });
    put2('A2', '※「家計簿」シートの数字から計算しています', { i: true });
    put2('A3', '項目', head);
    put2('B3', '値', { ...head, al: 'right' });
    put2('A4', '収入の合計');
    put2('B4', '=家計簿!E12', yen);
    put2('A5', '支出の合計');
    put2('B5', '=家計簿!E10', yen);
    put2('A6', '収支', { b: true });
    put2('B6', '=B4-B5', { b: true, nf: 'currency' });
    put2('A7', '貯蓄率');
    put2('B7', '=B6/B4', { nf: 'percent', dec: 1 });
    put2('A8', 'いちばん大きい支出');
    put2('B8', '=MAX(家計簿!E4:E9)', yen);
    put2('A9', '目標を達成した月');
    put2('B9', '=COUNTIF(家計簿!B15:D15,"達成")&"か月"', { al: 'right' });
    const sumW = Array(COLS).fill(DEFAULT_W);
    sumW[0] = 160; sumW[1] = 120;
    const summary = makeSheet('まとめ', sum, sumW);

    return { title: '家計簿 2026 Q1', sheets: [ledger, summary], active: 0, sample: true };
  }

  /* ================= DOM ================= */
  const table = $('#grid'), gridWrap = $('#grid-wrap'), gridInner = $('#grid-inner');
  const editor = $('#cell-editor'), fx = $('#fx'), nameBox = $('#namebox'), titleInput = $('#doc-title');
  const selRangeEl = $('#sel-range'), selActiveEl = $('#sel-active'), selCopyEl = $('#sel-copy'), selPointEl = $('#sel-point');
  const btnUndo = $('#btn-undo'), btnRedo = $('#btn-redo'), btnBold = $('#btn-bold'), btnItalic = $('#btn-italic');
  const alignBtns = [...document.querySelectorAll('[data-align]')];
  const fmtSelect = $('#fmt'), fillBar = $('#fill-bar'), sampleChip = $('#sample-chip');
  const statsEl = $('#stats'), stSum = $('#st-sum'), stAvg = $('#st-avg'), stCount = $('#st-count');
  const saveStatus = $('#save-status'), saveText = $('#save-text');
  let tdEls = [], colEls = [], colHeads = [], rowHeads = [];

  function buildGrid() {
    let html = `<colgroup><col style="width:${HEADER_W}px">`;
    for (let c = 0; c < COLS; c++) html += `<col style="width:${state.colW[c]}px">`;
    html += '</colgroup><thead><tr><th class="corner" title="すべて選択"></th>';
    for (let c = 0; c < COLS; c++) html += `<th data-col="${c}" scope="col">${colName(c)}<span class="col-resizer" data-col="${c}"></span></th>`;
    html += '</tr></thead><tbody>';
    for (let r = 0; r < ROWS; r++) {
      html += `<tr><th data-row="${r}" scope="row">${r + 1}</th>`;
      for (let c = 0; c < COLS; c++) html += `<td data-r="${r}" data-c="${c}"></td>`;
      html += '</tr>';
    }
    table.innerHTML = html + '</tbody>';
    colEls = [...table.querySelectorAll('col')].slice(1);
    colHeads = [...table.tHead.rows[0].cells].slice(1);
    const body = table.tBodies[0];
    tdEls = []; rowHeads = [];
    for (let r = 0; r < ROWS; r++) {
      const row = body.rows[r];
      rowHeads.push(row.cells[0]);
      tdEls.push([...row.cells].slice(1));
    }
    setTableWidth();
  }
  function setTableWidth() { table.style.width = HEADER_W + state.colW.reduce((s, w) => s + w, 0) + 'px'; }

  /* ================= 描画 ================= */
  let shown = new Set();
  function renderCells() {
    memo = new Map();
    visiting.clear();
    const next = new Set();
    for (const k of new Set([...shown, ...Object.keys(state.cells)])) {
      const p = parseKey(k);
      if (!p || !inBounds(p.r, p.c)) continue;
      const td = tdEls[p.r][p.c], cell = state.cells[k];
      if (!cell) { td.textContent = ''; td.className = ''; td.style.background = ''; continue; }
      const s = cell.s || {};
      const { text, kind } = formatValue(cellValue(k), s);
      td.textContent = text;
      let cls = kind === 'empty' ? '' : kind;
      if (s.b) cls += ' b';
      if (s.i) cls += ' i';
      if (s.al) cls += ' al-' + s.al;
      if (kind === 'str' && (!s.al || s.al === 'left')) {
        const right = state.cells[key(p.r, p.c + 1)];
        if (p.c + 1 < COLS && (!right || right.v === '')) cls += ' spill';
      }
      td.className = cls.trim();
      td.style.background = FILLS.has(s.fill) ? `var(--fill-${s.fill})` : '';
      next.add(k);
    }
    shown = next;
    renderBorders();
    renderCharts();
    renderChecks();
  }

  // 罫線: 各セルの s.bt / s.bb / s.bl / s.br に線の種類を持つ。隣り合うセルの間の線は、重いほうを表示する
  // 線は目盛り線（セルの右・下の境界線）の色と種類を差し替えて描き、太線・二重線はその内側に影を重ねる（大きさは変わらない）
  const BORDER_STYLES = ['thin', 'dashed', 'thick', 'double'];
  const SIDE_MIRROR = { bt: [-1, 0, 'bb'], bb: [1, 0, 'bt'], bl: [0, -1, 'br'], br: [0, 1, 'bl'] };
  let bordered = new Set();
  function renderBorders() {
    // 線を描くセルごとに { r: 右, b: 下, t: 上（1行目だけ）, l: 左（A列だけ） } を集める
    const edges = new Map();
    const put = (r, c, side, style) => {
      const k = key(r, c);
      let e = edges.get(k);
      if (!e) edges.set(k, (e = {}));
      if (!e[side] || BORDER_STYLES.indexOf(style) > BORDER_STYLES.indexOf(e[side])) e[side] = style;
    };
    for (const [k, cell] of Object.entries(state.cells)) {
      const s = cell.s, p = parseKey(k);
      if (!s || !p || !inBounds(p.r, p.c)) continue;
      if (BORDER_STYLES.includes(s.bt)) { if (p.r > 0) put(p.r - 1, p.c, 'b', s.bt); else put(p.r, p.c, 't', s.bt); }
      if (BORDER_STYLES.includes(s.bb)) put(p.r, p.c, 'b', s.bb);
      if (BORDER_STYLES.includes(s.bl)) { if (p.c > 0) put(p.r, p.c - 1, 'r', s.bl); else put(p.r, p.c, 'l', s.bl); }
      if (BORDER_STYLES.includes(s.br)) put(p.r, p.c, 'r', s.br);
    }
    for (const k of bordered) {
      if (edges.has(k)) continue;
      const p = parseKey(k), td = tdEls[p.r][p.c];
      td.style.borderRight = td.style.borderBottom = td.style.boxShadow = '';
    }
    const ink = 'var(--rule)';
    for (const [k, e] of edges) {
      const p = parseKey(k), td = tdEls[p.r][p.c], fill = ((state.cells[k] || {}).s || {}).fill;
      const bg = FILLS.has(fill) ? `var(--fill-${fill})` : 'var(--surface)';
      const line = st => (st ? `1px ${st === 'dashed' ? 'dashed' : 'solid'} ${ink}` : '');
      // (x, y) は線からセルの内側へ向かう向き。太線は1本、二重線は「すき間 + 線」を内側に足す
      const inner = (st, x, y, from) => {
        const at = n => `inset ${x * n}px ${y * n}px 0 0`;
        if (st === 'thick') return [`${at(from + 1)} ${ink}`];
        if (st === 'double') return [`${at(from + 1)} ${bg}`, `${at(from + 2)} ${ink}`];
        return [];
      };
      // 1行目の上・A列の左は境界線がないので、線そのものも影で描く（破線は細線で代用）
      const outer = (st, x, y) => (st ? [`inset ${x}px ${y}px 0 0 ${ink}`, ...inner(st, x, y, 1)] : []);
      td.style.borderRight = line(e.r);
      td.style.borderBottom = line(e.b);
      td.style.boxShadow = [...inner(e.r, -1, 0, 0), ...inner(e.b, 0, -1, 0), ...outer(e.t, 0, 1), ...outer(e.l, 1, 0)].join(', ');
    }
    bordered = new Set(edges.keys());
  }

  function placeBox(el, r0, c0, r1, c1) {
    const a = tdEls[r0][c0], b = tdEls[r1][c1];
    el.style.left = a.offsetLeft - 1 + 'px';
    el.style.top = a.offsetTop - 1 + 'px';
    el.style.width = b.offsetLeft + b.offsetWidth - a.offsetLeft + 1 + 'px';
    el.style.height = b.offsetTop + b.offsetHeight - a.offsetTop + 1 + 'px';
  }

  let hlCols = [], hlRows = [];
  function renderSelection() {
    const { r0, r1, c0, c1 } = range();
    const multi = r0 !== r1 || c0 !== c1;
    selRangeEl.hidden = !multi;
    if (multi) placeBox(selRangeEl, r0, c0, r1, c1);
    placeBox(selActiveEl, sel.ar, sel.ac, sel.ar, sel.ac);

    hlCols.forEach(c => colHeads[c].classList.remove('hl'));
    hlRows.forEach(r => rowHeads[r].classList.remove('hl'));
    hlCols = []; hlRows = [];
    for (let c = c0; c <= c1; c++) { colHeads[c].classList.add('hl'); hlCols.push(c); }
    for (let r = r0; r <= r1; r++) { rowHeads[r].classList.add('hl'); hlRows.push(r); }

    if (document.activeElement !== nameBox) nameBox.value = multi ? `${key(r0, c0)}:${key(r1, c1)}` : key(sel.ar, sel.ac);
    if (!fxActive) {
      const v = editing ? editor.value : (state.cells[key(sel.ar, sel.ac)] || {}).v || '';
      fx.value = v;
      fx.classList.toggle('formula', /^[=＝]/.test(v));
    }

    const s = activeStyle();
    btnBold.setAttribute('aria-pressed', String(!!s.b));
    btnItalic.setAttribute('aria-pressed', String(!!s.i));
    alignBtns.forEach(b => b.setAttribute('aria-pressed', String(s.al === b.dataset.align)));
    fmtSelect.value = s.nf || 'general';
    fillBar.style.background = FILLS.has(s.fill) ? `var(--fill-${s.fill})` : 'transparent';

    const showClip = !!clip && clip.sheet === activeSheet();
    selCopyEl.hidden = !showClip;
    if (showClip) placeBox(selCopyEl, clip.r0, clip.c0, Math.min(ROWS - 1, clip.r0 + clip.h - 1), Math.min(COLS - 1, clip.c0 + clip.w - 1));
    placeEditor();
    editor.setAttribute('aria-label', `セル ${key(sel.ar, sel.ac)}`);
    renderStats();
  }

  const statFmt = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 });
  function renderStats() {
    const { r0, r1, c0, c1 } = range();
    let total = 0, nums = 0, filled = 0;
    if (r0 !== r1 || c0 !== c1) {
      for (const k in state.cells) {
        const p = parseKey(k);
        if (!p || p.r < r0 || p.r > r1 || p.c < c0 || p.c > c1) continue;
        const v = cellValue(k);
        if (v === null || v === '') continue;
        filled++;
        if (typeof v === 'number') { total += v; nums++; }
      }
    }
    statsEl.hidden = filled === 0;
    if (!filled) return;
    stSum.textContent = nums ? statFmt.format(total) : '—';
    stAvg.textContent = nums ? statFmt.format(total / nums) : '—';
    stCount.textContent = String(filled);
  }

  function renderChrome() {
    btnUndo.disabled = !undoStack.length;
    btnRedo.disabled = !redoStack.length;
    sampleChip.hidden = !state.sample;
  }

  function ensureVisible(r, c) {
    const td = tdEls[r][c], headH = colHeads[0].offsetHeight;
    const x = td.offsetLeft, y = td.offsetTop, w = td.offsetWidth, h = td.offsetHeight;
    const W = gridWrap.clientWidth, H = gridWrap.clientHeight;
    if (x - HEADER_W < gridWrap.scrollLeft) gridWrap.scrollLeft = x - HEADER_W;
    else if (x + w > gridWrap.scrollLeft + W) gridWrap.scrollLeft = x + w - W;
    if (y - headH < gridWrap.scrollTop) gridWrap.scrollTop = y - headH;
    else if (y + h > gridWrap.scrollTop + H) gridWrap.scrollTop = y + h - H;
  }

  /* ================= 変更と履歴 ================= */
  function normalizeCell(c) {
    if (!c) return undefined;
    const s = {};
    for (const [k, v] of Object.entries(c.s || {})) if (v !== undefined && v !== null && v !== false && v !== '') s[k] = v;
    const v = c.v ?? '';
    const hasStyle = Object.keys(s).length > 0;
    if (v === '' && !hasStyle) return undefined;
    return hasStyle ? { v, s } : { v };
  }

  function makeValueCell(raw, style) {
    let v = String(raw ?? '');
    const s = { ...(style || {}) };
    if (/^[=＝]./.test(v)) v = normalizeFormula(v);
    else if (!s.nf) {
      // 「50%」「¥1,200」「12,000」のような入力には表示形式を自動で付ける
      const t = toHalf(v).trim().replace(/￥/g, '¥');
      if (parseNumber(t) !== null) {
        if (t.endsWith('%')) { s.nf = 'percent'; s.dec = (t.slice(0, -1).split('.')[1] || '').replace(/\D/g, '').length; }
        else if (/^[-+]?[¥$]/.test(t)) s.nf = 'currency';
        else if (/\d,\d{3}/.test(t)) s.nf = 'number';
      }
    }
    return { v, s };
  }

  // changes: [{ k, after, sheet? }]。sheet を省くと表示中のシートが対象
  // meta.title / meta.sheets（シートの並び・名前・表示中のシートの前後）/ meta.charts（あるシートのグラフ一覧の前後）/
  // meta.checks（[{ sheet, before, after }]: シートごとの検算ルールの前後）も1つの履歴としてまとめて記録する
  function applyChanges(changes, meta) {
    const recs = [];
    for (const { k, after, sheet: target } of changes) {
      const sheet = target || activeSheet();
      const before = sheet.cells[k];
      const next = normalizeCell(after);
      if (JSON.stringify(before) === JSON.stringify(next)) continue;
      recs.push({ sheet, k, before: clone(before), after: clone(next) });
      if (next) sheet.cells[k] = next; else delete sheet.cells[k];
    }
    if (meta && meta.title) setTitle(meta.title.after);
    if (!recs.length && !meta) { renderSelection(); return false; }
    undoStack.push({ recs, meta });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    // セルを書き換えて検算ルールが新たに満たされなくなったら知らせる（元に戻す・やり直すでは知らせない）
    if (recs.length) checkNotice = true;
    afterChange();
    return true;
  }
  function afterChange() {
    state.sample = false;
    noteEdit();
    syncColumns();
    renderCells();
    renderSelection();
    renderTabs();
    renderChrome();
    scheduleSave();
  }
  function selectRecs(recs) {
    if (!recs.length) return;
    let r0 = ROWS, c0 = COLS, r1 = -1, c1 = -1;
    for (const { k } of recs) {
      const p = parseKey(k);
      r0 = Math.min(r0, p.r); r1 = Math.max(r1, p.r); c0 = Math.min(c0, p.c); c1 = Math.max(c1, p.c);
    }
    sel = { ar: r0, ac: c0, fr: r1, fc: c1 };
  }

  /* ---------- シートごとの表示状態 ---------- */
  const sheetsSnapshot = () => ({ list: state.sheets.map(s => ({ s, name: s.name })), active: state.active });
  function restoreSheets(snap) {
    state.sheets = snap.list.map(({ s, name }) => { s.name = name; return s; });
    state.active = clamp(snap.active, 0, state.sheets.length - 1);
  }
  // シートを切り替える前に、そのシートの選択範囲とスクロール位置を覚えておく
  function stashView(sheet) {
    sheet.sel = { ...sel };
    sheet.scroll = [gridWrap.scrollLeft, gridWrap.scrollTop];
  }
  function restoreView() {
    const sheet = activeSheet();
    sel = sheet.sel ? { ...sheet.sel } : { ar: 0, ac: 0, fr: 0, fc: 0 };
    const [x, y] = sheet.scroll || [0, 0];
    gridWrap.scrollTo(x, y);
  }
  function syncColumns() {
    colEls.forEach((col, c) => { col.style.width = state.colW[c] + 'px'; });
    setTableWidth();
  }

  function moveInHistory(entry, dir) {
    const prev = activeSheet();
    const recs = dir < 0 ? [...entry.recs].reverse() : entry.recs;
    for (const rec of recs) {
      const value = dir < 0 ? rec.before : rec.after;
      if (value) rec.sheet.cells[rec.k] = clone(value); else delete rec.sheet.cells[rec.k];
    }
    const meta = entry.meta || {};
    if (meta.title) setTitle(dir < 0 ? meta.title.before : meta.title.after);
    if (meta.charts) meta.charts.sheet.charts = clone(dir < 0 ? meta.charts.before : meta.charts.after);
    if (meta.checks) for (const c of meta.checks) c.sheet.checks = clone(dir < 0 ? c.before : c.after);
    // 別のシートのセル・グラフ・検算ルールを戻すときは、そのシートを表示して変化が見えるようにする
    const target = entry.recs.length ? entry.recs[0].sheet : meta.charts ? meta.charts.sheet : meta.checks && meta.checks[0].sheet;
    if (meta.sheets) restoreSheets(dir < 0 ? meta.sheets.before : meta.sheets.after);
    else if (target && state.sheets.includes(target)) state.active = state.sheets.indexOf(target);
    if (activeSheet() !== prev) { stashView(prev); restoreView(); }
    if (!meta.sheets) selectRecs(entry.recs.filter(r => r.sheet === activeSheet()));
    afterChange();
    if (meta.charts && !entry.recs.length) {
      // グラフだけの変更なら、戻したグラフを選んで見える位置までスクロールする
      const [from, to] = dir < 0 ? [meta.charts.after, meta.charts.before] : [meta.charts.before, meta.charts.after];
      const ch = chartById(changedId(from, to));
      if (ch) { ensureChartVisible(ch); selectChart(ch.id); }
      return;
    }
    if (meta.checks && !entry.recs.length && !meta.sheets) {
      // 検算ルールだけの変更なら、戻したルールの対象を選ぶ
      const c = meta.checks[0], [from, to] = dir < 0 ? [c.after, c.before] : [c.before, c.after];
      const ck = c.sheet.checks.find(x => x.id === changedId(from, to)), g = ck && parseRangeRef(ck.range);
      if (g && c.sheet === activeSheet()) { sel = { ar: g.r0, ac: g.c0, fr: g.r1, fc: g.c1 }; renderSelection(); }
    }
    ensureVisible(sel.ar, sel.ac);
  }
  function undo() {
    const entry = undoStack.pop();
    if (!entry) return;
    redoStack.push(entry);
    moveInHistory(entry, -1);
  }
  function redo() {
    const entry = redoStack.pop();
    if (!entry) return;
    undoStack.push(entry);
    moveInHistory(entry, 1);
  }
  function setTitle(t) { state.title = t; titleInput.value = t; }

  function forRange(fn) {
    const { r0, r1, c0, c1 } = range();
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r, c, key(r, c));
  }
  function applyStyle(mutate) {
    const changes = [];
    forRange((r, c, k) => {
      const cur = state.cells[k];
      const s = { ...((cur && cur.s) || {}) };
      mutate(s);
      changes.push({ k, after: { v: cur ? cur.v : '', s } });
    });
    applyChanges(changes);
  }
  // pos: all / inner / horizontal / vertical / outer / top / bottom / left / right / none
  function applyBorders(pos, style) {
    const { r0, r1, c0, c1 } = range();
    const ups = new Map();
    const set = (r, c, side, v) => { if (inBounds(r, c)) { const k = key(r, c); ups.set(k, { ...ups.get(k), [side]: v }); } };
    // 範囲の外周の線を変えるときは、外側の隣のセルが持つ向かい合う線を消して、新しい線が見えるようにする
    const edge = (r, c, side, v) => {
      set(r, c, side, v);
      const [dr, dc, opp] = SIDE_MIRROR[side], nr = r + dr, nc = c + dc;
      if (nr < r0 || nr > r1 || nc < c0 || nc > c1) set(nr, nc, opp, undefined);
    };
    const inner = pos === 'inner', all = pos === 'all', outer = pos === 'outer';
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const want = {
        bt: all || ((outer || pos === 'top') && r === r0) || ((inner || pos === 'horizontal') && r > r0),
        bb: all || ((outer || pos === 'bottom') && r === r1) || ((inner || pos === 'horizontal') && r < r1),
        bl: all || ((outer || pos === 'left') && c === c0) || ((inner || pos === 'vertical') && c > c0),
        br: all || ((outer || pos === 'right') && c === c1) || ((inner || pos === 'vertical') && c < c1),
      };
      for (const side of Object.keys(want)) {
        if (pos === 'none') edge(r, c, side, undefined);
        else if (want[side]) edge(r, c, side, style);
      }
    }
    const changes = [];
    for (const [k, up] of ups) {
      const cur = state.cells[k];
      changes.push({ k, after: { v: cur ? cur.v : '', s: { ...((cur && cur.s) || {}), ...up } } });
    }
    applyChanges(changes);
  }
  function toggleStyle(prop) { const on = !activeStyle()[prop]; applyStyle(s => { s[prop] = on || undefined; }); }
  function setAlign(al) { const next = activeStyle().al === al ? undefined : al; applyStyle(s => { s.al = next; }); }
  function bumpDecimals(delta) {
    const s = activeStyle(), v = cellValue(key(sel.ar, sel.ac));
    const base = s.dec ?? (s.nf === 'percent' ? 1 : s.nf ? 0 : typeof v === 'number' ? decimalsOf(v) : 0);
    const dec = clamp(base + delta, 0, 10);
    applyStyle(st => { st.dec = dec; });
  }
  function clearRange() {
    const { r0, r1, c0, c1 } = range();
    const changes = [];
    for (const k in state.cells) {
      const p = parseKey(k);
      if (p.r >= r0 && p.r <= r1 && p.c >= c0 && p.c <= c1 && state.cells[k].v !== '') changes.push({ k, after: { v: '', s: state.cells[k].s } });
    }
    applyChanges(changes);
  }
  function fillDown() {
    const { r0, r1, c0, c1 } = range();
    let src = r0, start = r0 + 1;
    if (r0 === r1) { if (r0 === 0) return; src = r0 - 1; start = r0; }
    const changes = [];
    for (let c = c0; c <= c1; c++) {
      const sc = state.cells[key(src, c)];
      for (let r = start; r <= r1; r++) changes.push({ k: key(r, c), after: sc ? { v: shiftFormula(sc.v, r - src, 0), s: clone(sc.s) } : undefined });
    }
    applyChanges(changes);
  }

  /* ================= コピー＆ペースト ================= */
  function copySelection(cut) {
    const { r0, r1, c0, c1 } = range();
    const cells = [], lines = [];
    for (let r = r0; r <= r1; r++) {
      const crow = [], line = [];
      for (let c = c0; c <= c1; c++) {
        const k = key(r, c), cell = state.cells[k];
        crow.push(clone(cell));
        line.push(cell && cell.v !== '' ? formatValue(cellValue(k), cell.s || {}).text : '');
      }
      cells.push(crow);
      lines.push(line.join('\t'));
    }
    const text = lines.join('\n');
    clip = { sheet: activeSheet(), r0, c0, h: r1 - r0 + 1, w: c1 - c0 + 1, cells, text, cut };
    return text;
  }
  function pasteText(raw) {
    const text = raw.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const { r0, r1, c0, c1 } = range();
    const changes = [];
    let h, w;
    if (clip && text === clip.text) {
      const single = clip.h === 1 && clip.w === 1;
      h = single ? r1 - r0 + 1 : clip.h;
      w = single ? c1 - c0 + 1 : clip.w;
      if (clip.cut) for (let i = 0; i < clip.h; i++) for (let j = 0; j < clip.w; j++) changes.push({ sheet: clip.sheet, k: key(clip.r0 + i, clip.c0 + j), after: undefined });
      for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
        const r = r0 + i, c = c0 + j;
        if (!inBounds(r, c)) continue;
        const si = i % clip.h, sj = j % clip.w, src = clip.cells[si][sj];
        const v = src ? (clip.cut ? src.v : shiftFormula(src.v, r - (clip.r0 + si), c - (clip.c0 + sj))) : '';
        changes.push({ k: key(r, c), after: src ? { v, s: clone(src.s) } : undefined });
      }
      if (clip.cut) clip = null;
    } else {
      if (text === '') return;
      const rows = text.split('\n').map(l => l.split('\t'));
      h = rows.length;
      w = Math.max(...rows.map(r => r.length));
      rows.forEach((row, i) => row.forEach((val, j) => {
        const r = r0 + i, c = c0 + j;
        if (!inBounds(r, c)) return;
        const cur = state.cells[key(r, c)];
        changes.push({ k: key(r, c), after: makeValueCell(val, cur && cur.s) });
      }));
    }
    applyChanges(changes);
    sel = { ar: r0, ac: c0, fr: clamp(r0 + h - 1, 0, ROWS - 1), fc: clamp(c0 + w - 1, 0, COLS - 1) };
    renderSelection();
  }
  const gridFocused = () => document.activeElement === editor && !editing;
  function primeNativeCopy() {
    // 入力欄に仮の選択を作り、ブラウザの copy / cut イベントを確実に発生させる
    editor.value = ' ';
    editor.select();
    setTimeout(() => { if (!editing) editor.value = ''; }, 0);
  }
  document.addEventListener('copy', e => {
    if (!gridFocused()) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', copySelection(false));
    renderSelection();
  });
  document.addEventListener('cut', e => {
    if (!gridFocused()) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', copySelection(true));
    renderSelection();
  });
  document.addEventListener('paste', e => {
    if (!gridFocused()) return;
    e.preventDefault();
    pasteText(e.clipboardData.getData('text/plain'));
  });

  /* ================= セル編集 ================= */
  const measureCtx = document.createElement('canvas').getContext('2d');
  function placeEditor() {
    const r = editing ? editR : sel.ar, c = editing ? editC : sel.ac;
    const td = tdEls[r][c];
    editor.style.left = td.offsetLeft - 1 + 'px';
    editor.style.top = td.offsetTop - 1 + 'px';
    editor.style.height = td.offsetHeight + 1 + 'px';
    editBaseW = td.offsetWidth + 1;
    editor.style.width = editBaseW + 'px';
    if (editing) fitEditor();
  }
  function fitEditor() {
    if (!editing) return;
    const cs = getComputedStyle(editor);
    measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const w = measureCtx.measureText(editor.value).width + 24;
    editor.style.width = Math.max(editBaseW, Math.min(w, 720)) + 'px';
  }
  function prepareEditor() {
    const s = (state.cells[key(editR, editC)] || {}).s || {};
    editor.classList.add('editing');
    editor.classList.toggle('formula', /^[=＝]/.test(editor.value));
    editor.style.fontWeight = s.b ? '600' : '';
    editor.style.fontStyle = s.i ? 'italic' : '';
    ensureVisible(editR, editC);
    placeEditor();
  }
  function syncFx() {
    if (fxActive) return;
    fx.value = editor.value;
    fx.classList.toggle('formula', /^[=＝]/.test(editor.value));
  }
  function startEdit(keep) {
    if (editing) return;
    editing = true; editMode = keep ? 'edit' : 'enter'; editR = sel.ar; editC = sel.ac;
    const cell = state.cells[key(editR, editC)];
    editor.value = keep && cell ? cell.v : '';
    prepareEditor();
    editor.focus({ preventScroll: true });
    const n = editor.value.length;
    editor.setSelectionRange(n, n);
    syncFx();
  }
  function beginTypingEdit() {
    editing = true; editMode = 'enter'; editR = sel.ar; editC = sel.ac;
    prepareEditor();
    syncFx();
  }
  function stopEditing() {
    editing = false;
    editor.classList.remove('editing', 'formula');
    editor.style.fontWeight = ''; editor.style.fontStyle = '';
    editor.value = '';
    pointRef = null;
    selPointEl.hidden = true;
  }
  function commitEdit() {
    if (!editing) return;
    const raw = editor.value, r = editR, c = editC, k = key(r, c);
    stopEditing();
    const cur = state.cells[k];
    if (((cur && cur.v) || '') !== raw) applyChanges([{ k, after: makeValueCell(raw, cur && cur.s) }]);
    else renderSelection();
    if (coarse) editor.blur();
  }
  function cancelEdit() { stopEditing(); renderSelection(); }
  function commitFx() {
    if (!fxActive) return;
    fxActive = false;
    if (fx.value === fxOriginal) return;
    const k = key(sel.ar, sel.ac), cur = state.cells[k];
    applyChanges([{ k, after: makeValueCell(fx.value, cur && cur.s) }]);
  }
  function commitAll() { if (editing) commitEdit(); if (fxActive) commitFx(); }
  function focusGrid() {
    deselectChart();
    if (coarse && !editing) {
      const a = document.activeElement;
      if (a && a !== document.body) a.blur();
      return;
    }
    editor.focus({ preventScroll: true });
  }

  // 数式の入力中にセルをクリックすると番地を挿入する
  function pointable() {
    if (!editing || !/^[=＝]/.test(editor.value)) return false;
    const pos = editor.selectionStart ?? editor.value.length;
    if (pointRef && pos === pointRef.start + pointRef.len) return true;
    const before = editor.value.slice(0, pos).replace(/\s+$/, '');
    return /[=＝(（,，、+\-*/^&<>:]$/.test(before);
  }
  function startPoint(r, c) {
    const pos = editor.selectionStart ?? editor.value.length;
    const reuse = pointRef && pos === pointRef.start + pointRef.len;
    pointRef = { start: reuse ? pointRef.start : pos, len: reuse ? pointRef.len : 0, r0: r, c0: c, r: -1, c: -1 };
    writePoint(r, c);
  }
  function writePoint(r, c) {
    if (!pointRef || (pointRef.r === r && pointRef.c === c)) return;
    const { start, len, r0, c0 } = pointRef;
    const ra = Math.min(r0, r), rb = Math.max(r0, r), ca = Math.min(c0, c), cb = Math.max(c0, c);
    const a = key(ra, ca), b = key(rb, cb);
    const text = a === b ? a : `${a}:${b}`;
    editor.setRangeText(text, start, start + len, 'end');
    Object.assign(pointRef, { len: text.length, r, c });
    placeBox(selPointEl, ra, ca, rb, cb);
    selPointEl.hidden = false;
    fitEditor();
    syncFx();
    editor.focus({ preventScroll: true });
  }

  editor.addEventListener('input', () => {
    if (!editing) beginTypingEdit();
    pointRef = null;
    selPointEl.hidden = true;
    editor.classList.toggle('formula', /^[=＝]/.test(editor.value));
    fitEditor();
    syncFx();
  });
  editor.addEventListener('compositionstart', () => { if (!editing) beginTypingEdit(); });
  editor.addEventListener('blur', () => { if (editing) commitEdit(); });

  /* ================= 選択と移動 ================= */
  function move(dr, dc, extend) {
    if (extend) {
      sel.fr = clamp(sel.fr + dr, 0, ROWS - 1);
      sel.fc = clamp(sel.fc + dc, 0, COLS - 1);
      renderSelection();
      ensureVisible(sel.fr, sel.fc);
    } else {
      const r = clamp(sel.ar + dr, 0, ROWS - 1), c = clamp(sel.ac + dc, 0, COLS - 1);
      setCursor(r, c);
    }
  }
  function setCursor(r, c) {
    sel = { ar: r, ac: c, fr: r, fc: c };
    renderSelection();
    ensureVisible(r, c);
  }
  function jump(r, c, dr, dc) {
    const filled = (y, x) => { const cell = state.cells[key(y, x)]; return !!cell && cell.v !== ''; };
    let nr = r + dr, nc = c + dc;
    if (!inBounds(nr, nc)) return [r, c];
    if (filled(r, c) && filled(nr, nc)) {
      while (inBounds(nr + dr, nc + dc) && filled(nr + dr, nc + dc)) { nr += dr; nc += dc; }
      return [nr, nc];
    }
    while (!filled(nr, nc)) {
      if (!inBounds(nr + dr, nc + dc)) return [nr, nc];
      nr += dr; nc += dc;
    }
    return [nr, nc];
  }
  function selectAll() { sel = { ar: 0, ac: 0, fr: ROWS - 1, fc: COLS - 1 }; renderSelection(); }

  const ARROWS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  function onGridKey(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (editing) {
      if (k === 'Enter' && !e.altKey) { e.preventDefault(); commitEdit(); move(e.shiftKey ? -1 : 1, 0); focusGrid(); }
      else if (k === 'Tab') { e.preventDefault(); commitEdit(); move(0, e.shiftKey ? -1 : 1); focusGrid(); }
      else if (k === 'Escape') { e.preventDefault(); cancelEdit(); focusGrid(); }
      else if (editMode === 'enter' && ARROWS[k] && !mod && !e.shiftKey && !/^[=＝]/.test(editor.value)) {
        e.preventDefault(); commitEdit(); move(...ARROWS[k]); focusGrid();
      }
      return;
    }
    if (e.altKey && !mod && (k === 'ArrowDown' || k === 'ArrowUp')) {
      e.preventDefault();
      switchSheet(state.active + (k === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (mod) {
      const lk = k.toLowerCase();
      if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); switchSheet(state.active + (k === 'PageDown' ? 1 : -1)); }
      else if (lk === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (lk === 'y' || (lk === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (lk === 'b') { e.preventDefault(); toggleStyle('b'); }
      else if (lk === 'i') { e.preventDefault(); toggleStyle('i'); }
      else if (lk === 'a') { e.preventDefault(); selectAll(); }
      else if (lk === 'd') { e.preventDefault(); fillDown(); }
      else if (lk === 'c' || lk === 'x') primeNativeCopy();
      else if (ARROWS[k]) {
        e.preventDefault();
        const [dr, dc] = ARROWS[k];
        const [r, c] = e.shiftKey ? jump(sel.fr, sel.fc, dr, dc) : jump(sel.ar, sel.ac, dr, dc);
        if (e.shiftKey) { sel.fr = r; sel.fc = c; renderSelection(); ensureVisible(r, c); }
        else setCursor(r, c);
      }
      else if (k === 'Home') { e.preventDefault(); setCursor(0, 0); }
      return;
    }
    if (ARROWS[k]) { e.preventDefault(); move(...ARROWS[k], e.shiftKey); }
    else if (k === 'Tab') { e.preventDefault(); move(0, e.shiftKey ? -1 : 1); }
    else if (k === 'Enter') { e.preventDefault(); if (e.shiftKey) move(-1, 0); else startEdit(true); }
    else if (k === 'F2') { e.preventDefault(); startEdit(true); }
    else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); clearRange(); }
    else if (k === 'Escape') { if (clip) { clip = null; renderSelection(); } }
    else if (k === 'Home') { e.preventDefault(); setCursor(sel.ar, 0); }
    else if (k === 'PageDown') { e.preventDefault(); move(20, 0, e.shiftKey); }
    else if (k === 'PageUp') { e.preventDefault(); move(-20, 0, e.shiftKey); }
  }
  editor.addEventListener('keydown', onGridKey);

  /* ================= マウス・タッチ ================= */
  function hitCell(target) {
    if (!target || !target.closest) return null;
    const td = target.closest('td[data-r]');
    if (td) return { type: 'cell', r: +td.dataset.r, c: +td.dataset.c };
    const th = target.closest('th');
    if (!th) return null;
    if (th.dataset.col !== undefined) return { type: 'col', c: +th.dataset.col };
    if (th.dataset.row !== undefined) return { type: 'row', r: +th.dataset.row };
    if (th.classList.contains('corner')) return { type: 'all' };
    return null;
  }
  function selectHit(h, shift) {
    if (h.type === 'cell') {
      if (shift) { sel.fr = h.r; sel.fc = h.c; } else sel = { ar: h.r, ac: h.c, fr: h.r, fc: h.c };
    } else if (h.type === 'col') {
      sel = { ar: 0, ac: shift ? sel.ac : h.c, fr: ROWS - 1, fc: h.c };
    } else if (h.type === 'row') {
      sel = { ar: shift ? sel.ar : h.r, ac: 0, fr: h.r, fc: COLS - 1 };
    } else selectAll();
  }
  function startResize(e, handle) {
    e.preventDefault();
    e.stopPropagation();
    const c = +handle.dataset.col, startX = e.clientX, startW = state.colW[c];
    handle.setPointerCapture(e.pointerId);
    const onMove = ev => {
      const w = clamp(Math.round(startW + ev.clientX - startX), MIN_W, MAX_W);
      if (w === state.colW[c]) return;
      state.colW[c] = w;
      colEls[c].style.width = w + 'px';
      setTableWidth();
      renderSelection();
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      noteEdit();
      scheduleSave();
      focusGrid();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  gridInner.addEventListener('pointerdown', e => {
    const rz = e.target.closest && e.target.closest('.col-resizer');
    if (rz) { startResize(e, rz); return; }
    lastPointerTouch = e.pointerType === 'touch';
    if (lastPointerTouch || e.button !== 0) return;
    const h = hitCell(e.target);
    if (!h) return;
    e.preventDefault();
    if (fxActive) commitFx();
    if (h.type === 'cell' && editing && pointable()) { startPoint(h.r, h.c); drag = 'point'; return; }
    if (editing) commitEdit();
    selectHit(h, e.shiftKey);
    drag = h.type === 'all' ? null : h.type;
    focusGrid();
    renderSelection();
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const h = hitCell(document.elementFromPoint(e.clientX, e.clientY));
    if (!h) return;
    if (drag === 'point') { if (h.type === 'cell') writePoint(h.r, h.c); return; }
    if (drag === 'cell' && h.type === 'cell') {
      if (sel.fr !== h.r || sel.fc !== h.c) { sel.fr = h.r; sel.fc = h.c; renderSelection(); }
    } else if (drag === 'col' && h.c !== undefined && h.c !== sel.fc) { sel.fc = h.c; renderSelection(); }
    else if (drag === 'row' && h.r !== undefined && h.r !== sel.fr) { sel.fr = h.r; renderSelection(); }
  });
  window.addEventListener('pointerup', () => { drag = null; });
  gridInner.addEventListener('click', e => {
    if (!lastPointerTouch) return;
    const h = hitCell(e.target);
    if (!h) return;
    if (fxActive) commitFx();
    if (h.type === 'cell' && editing && pointable()) { startPoint(h.r, h.c); return; }
    if (editing) commitEdit();
    if (h.type === 'cell' && sel.ar === h.r && sel.ac === h.c && sel.fr === h.r && sel.fc === h.c) { startEdit(true); return; }
    selectHit(h, false);
    renderSelection();
  });
  gridInner.addEventListener('dblclick', e => {
    if (lastPointerTouch || editing) return;
    const h = hitCell(e.target);
    if (h && h.type === 'cell') startEdit(true);
  });

  /* ================= 数式バー・セル番地・タイトル ================= */
  fx.addEventListener('focus', () => { if (editing) commitEdit(); fxActive = true; fxOriginal = fx.value; });
  fx.addEventListener('input', () => fx.classList.toggle('formula', /^[=＝]/.test(fx.value)));
  fx.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); commitFx(); move(1, 0); focusGrid(); }
    else if (e.key === 'Tab') { e.preventDefault(); commitFx(); move(0, e.shiftKey ? -1 : 1); focusGrid(); }
    else if (e.key === 'Escape') { e.preventDefault(); fxActive = false; fx.value = fxOriginal; focusGrid(); renderSelection(); }
  });
  fx.addEventListener('blur', () => { if (fxActive) commitFx(); });

  nameBox.addEventListener('focus', () => { if (editing) commitEdit(); nameBox.select(); });
  nameBox.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); focusGrid(); renderSelection(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const g = parseRangeRef(nameBox.value);
    if (g) {
      sel = { ar: g.r0, ac: g.c0, fr: g.r1, fc: g.c1 };
      focusGrid();
      ensureVisible(g.r1, g.c1);
      ensureVisible(g.r0, g.c0);
      renderSelection();
    } else toast(`「${nameBox.value}」は移動できません。B4 や A1:C10 の形で、Z100 までの番地を入力してください`);
  });
  nameBox.addEventListener('blur', () => renderSelection());

  titleInput.addEventListener('input', () => { state.title = titleInput.value; noteEdit(); scheduleSave(); });
  titleInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); focusGrid(); } });
  titleInput.addEventListener('blur', () => { if (!titleInput.value.trim()) { setTitle('無題のブック'); scheduleSave(); } });

  /* ================= ツールバー ================= */
  $('#toolbar').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
  const action = f => () => { commitAll(); f(); focusGrid(); };
  btnUndo.addEventListener('click', action(undo));
  btnRedo.addEventListener('click', action(redo));
  btnBold.addEventListener('click', action(() => toggleStyle('b')));
  btnItalic.addEventListener('click', action(() => toggleStyle('i')));
  alignBtns.forEach(b => b.addEventListener('click', action(() => setAlign(b.dataset.align))));
  $('#btn-dec-down').addEventListener('click', action(() => bumpDecimals(-1)));
  $('#btn-dec-up').addEventListener('click', action(() => bumpDecimals(1)));
  $('#btn-clear-fmt').addEventListener('click', action(() => applyStyle(s => { for (const k of Object.keys(s)) delete s[k]; })));
  fmtSelect.addEventListener('change', () => {
    const nf = fmtSelect.value;
    applyStyle(s => { s.nf = nf === 'general' ? undefined : nf; s.dec = undefined; });
    focusGrid();
  });

  /* ---------- ポップオーバー ---------- */
  let openPop = null;
  function openPopover(pop, anchor) {
    closePopovers();
    pop.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    openPop = { pop, anchor };
    placePopover();
  }
  // 開いているポップオーバーをボタンの下に置く。中身の大きさが変わったときも呼び直す
  function placePopover() {
    if (!openPop) return;
    const { pop, anchor } = openPop, r = anchor.getBoundingClientRect();
    const left = clamp(r.left, 16, window.innerWidth - pop.offsetWidth - 16);
    pop.style.left = left + 'px';
    // 画面の下端に近いボタン（シートのタブなど）では上に開く
    const h = pop.offsetHeight, below = r.bottom + 6, above = r.top - 6 - h;
    pop.style.top = (below + h > window.innerHeight - 8 && above > 8 ? above : below) + 'px';
  }
  function closePopovers() {
    if (!openPop) return;
    openPop.pop.hidden = true;
    openPop.anchor.setAttribute('aria-expanded', 'false');
    openPop = null;
  }
  const togglePopover = (pop, anchor) => (openPop && openPop.pop === pop ? closePopovers() : openPopover(pop, anchor));
  document.addEventListener('pointerdown', e => {
    if (openPop && !openPop.pop.contains(e.target) && !openPop.anchor.contains(e.target)) closePopovers();
    // グラフとその設定の外を押したら、グラフの選択を外す
    if (selChart && !(e.target.closest && e.target.closest('.chart, #chart-pop'))) deselectChart();
  }, true);

  const fillPop = $('#fill-pop'), helpPop = $('#help');
  $('#btn-fill').addEventListener('click', () => { commitAll(); togglePopover(fillPop, $('#btn-fill')); });
  fillPop.addEventListener('mousedown', e => e.preventDefault());
  fillPop.addEventListener('click', e => {
    const b = e.target.closest('[data-fill]');
    if (!b) return;
    const f = b.dataset.fill;
    applyStyle(s => { s.fill = f || undefined; });
    closePopovers();
    focusGrid();
  });
  // 罫線: 位置を押すと、選んでいる線の種類で選択範囲に引く
  const borderPop = $('#border-pop'), btnBorder = $('#btn-border');
  let borderStyle = 'thin';
  const BORDER_SEGS = { T: 'M4 4h16', B: 'M4 20h16', L: 'M4 4v16', R: 'M20 4v16', H: 'M4 12h16', V: 'M12 4v16' };
  const BORDER_ICONS = { all: 'TBLRHV', inner: 'HV', horizontal: 'H', vertical: 'V', outer: 'TBLR', top: 'T', bottom: 'B', left: 'L', right: 'R', none: '' };
  borderPop.querySelectorAll('[data-border]').forEach(b => {
    const on = BORDER_ICONS[b.dataset.border], segs = Object.entries(BORDER_SEGS);
    const paths = [...segs.filter(([s]) => !on.includes(s)), ...segs.filter(([s]) => on.includes(s))]
      .map(([s, d]) => `<path class="${on.includes(s) ? 'on' : 'off'}" d="${d}"/>`).join('');
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  });
  const syncBorderPop = () => borderPop.querySelectorAll('[data-bstyle]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.bstyle === borderStyle)));
  syncBorderPop();
  btnBorder.addEventListener('click', () => { commitAll(); togglePopover(borderPop, btnBorder); });
  borderPop.addEventListener('mousedown', e => e.preventDefault());
  borderPop.addEventListener('click', e => {
    const st = e.target.closest('[data-bstyle]');
    if (st) { borderStyle = st.dataset.bstyle; syncBorderPop(); return; }
    const b = e.target.closest('[data-border]');
    if (!b) return;
    applyBorders(b.dataset.border, borderStyle);
    closePopovers();
    focusGrid();
  });

  $('#btn-help').addEventListener('click', () => togglePopover(helpPop, $('#btn-help')));

  /* ---------- トースト ---------- */
  const toastEl = $('#toast'), toastMsg = $('#toast-msg'), toastBtn = $('#toast-action');
  let toastTimer = 0;
  function toast(msg, act) {
    toastMsg.textContent = msg;
    toastBtn.hidden = !act;
    toastBtn.onclick = act ? () => { act.run(); hideToast(); focusGrid(); } : null;
    if (act) toastBtn.textContent = act.label;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, act ? 6000 : 3200);
  }
  function hideToast() { toastEl.hidden = true; }
  toastBtn.addEventListener('mousedown', e => e.preventDefault());

  /* ================= シート ================= */
  const tabsEl = $('#sheet-tabs'), sheetMenu = $('#sheet-menu');

  const tabEls = () => [...tabsEl.querySelectorAll('.sheet-tab')];
  // タブのボタンは作り直さずに使い回す（作り直すとダブルクリックが届かなくなる）
  function renderTabs() {
    const existing = tabEls();
    existing.slice(state.sheets.length).forEach(t => t.remove());
    for (let i = existing.length; i < state.sheets.length; i++) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'sheet-tab';
      tab.setAttribute('role', 'tab');
      const label = document.createElement('span');
      label.className = 'sheet-name';
      const caret = document.createElement('span');
      caret.className = 'sheet-caret';
      caret.dataset.menu = '';
      caret.title = 'シートのメニュー';
      tab.append(label, caret);
      tabsEl.append(tab);
    }
    const tabs = tabEls();
    state.sheets.forEach((s, i) => {
      const tab = tabs[i], active = i === state.active;
      tab.dataset.index = String(i);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.title = active ? 'ダブルクリックで名前を変更 · 右クリックでメニュー' : `「${s.name}」を表示`;
      tab.firstElementChild.textContent = s.name;
    });
    const cur = tabs[state.active];
    if (cur) {
      const l = cur.offsetLeft, r = l + cur.offsetWidth;
      if (l < tabsEl.scrollLeft) tabsEl.scrollLeft = l - 8;
      else if (r > tabsEl.scrollLeft + tabsEl.clientWidth) tabsEl.scrollLeft = r - tabsEl.clientWidth + 8;
    }
  }

  function switchSheet(i) {
    if (i === state.active || i < 0 || i >= state.sheets.length) return;
    commitAll();
    closePopovers();
    stashView(activeSheet());
    state.active = i;
    restoreView();
    syncColumns();
    renderCells();
    renderSelection();
    renderTabs();
    scheduleSave();
  }

  // シートの追加・削除・並べ替え・名前の変更を、元に戻せる1つの操作として行う
  function changeSheets(mutate, { changes = [], title, checks } = {}) {
    commitAll();
    closePopovers();
    const prev = activeSheet(), before = sheetsSnapshot();
    mutate();
    const after = sheetsSnapshot();
    if (activeSheet() !== prev) { stashView(prev); restoreView(); }
    const meta = { sheets: { before, after } };
    if (title !== undefined && title !== state.title) meta.title = { before: state.title, after: title };
    if (checks && checks.length) meta.checks = checks;
    applyChanges(changes, meta);
  }
  function addSheet() {
    changeSheets(() => {
      state.sheets.splice(state.active + 1, 0, makeSheet(uniqueSheetName()));
      state.active += 1;
    });
  }
  function duplicateSheet(i) {
    const src = state.sheets[i];
    changeSheets(() => {
      const charts = src.charts.map(ch => ({ ...clone(ch), id: newChartId() }));
      const checks = src.checks.map(ck => ({ ...clone(ck), id: newCheckId() }));
      const copy = makeSheet(uniqueSheetName(src.name), clone(src.cells), src.colW.slice(), charts, checks);
      copy.sel = { ...sel };
      state.sheets.splice(i + 1, 0, copy);
      state.active = i + 1;
    });
  }
  function deleteSheet(i) {
    if (state.sheets.length <= 1) { toast('シートが1枚だけのときは削除できません'); return; }
    const name = state.sheets[i].name;
    changeSheets(() => {
      state.sheets.splice(i, 1);
      state.active = Math.min(i, state.sheets.length - 1);
    });
    toast(`「${name}」を削除しました`, { label: '元に戻す', run: undo });
  }
  function moveSheet(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= state.sheets.length) return;
    changeSheets(() => {
      const [s] = state.sheets.splice(i, 1);
      state.sheets.splice(j, 0, s);
      state.active = j;
    });
  }
  // 成功したら ''、できなかったら理由を返す。名前を変えたシートを参照している数式と検算ルールの式も書き換える
  function renameSheet(i, raw) {
    const sheet = state.sheets[i], name = String(raw).trim();
    if (name === sheet.name) return '';
    const err = sheetNameError(name, sheet);
    if (err) return err;
    const old = sheet.name, changes = [];
    for (const s of state.sheets) {
      for (const [k, cell] of Object.entries(s.cells)) {
        const v = renameSheetRefs(cell.v, old, name);
        if (v !== cell.v) changes.push({ sheet: s, k, after: { ...cell, v } });
      }
    }
    const checks = [];
    for (const s of state.sheets) {
      const after = s.checks.map(ck => {
        const expr = ck.expr && renameSheetRefs('=' + ck.expr, old, name).slice(1);
        return expr && expr !== ck.expr ? { ...ck, expr } : ck;
      });
      if (after.some((ck, j) => ck !== s.checks[j])) checks.push({ sheet: s, before: clone(s.checks), after: clone(after) });
    }
    changeSheets(() => {
      sheet.name = name;
      for (const c of checks) c.sheet.checks = clone(c.after);
    }, { changes, checks });
    return '';
  }

  function startRename(i) {
    switchSheet(i);
    const tab = tabEls()[state.active];
    if (!tab) return;
    const input = document.createElement('input');
    input.className = 'sheet-rename';
    input.value = activeSheet().name;
    input.maxLength = MAX_SHEET_NAME;
    input.spellcheck = false;
    input.setAttribute('aria-label', 'シート名');
    input.style.width = Math.max(80, tab.offsetWidth + 16) + 'px';
    tab.hidden = true;
    tab.after(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save, fromBlur) => {
      if (done) return;
      const name = input.value.trim(), err = save ? sheetNameError(name, activeSheet()) : '';
      // 名前に問題があれば、Enter のときは入力を続けてもらい、フォーカスが外れたときは元の名前に戻す
      if (err && name !== activeSheet().name) {
        toast(err);
        if (!fromBlur) { input.select(); return; }
      }
      done = true;
      input.remove();
      tab.hidden = false;
      if (save && !err) renameSheet(state.active, name);
      renderTabs();
      if (!fromBlur) focusGrid();
    };
    input.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true, false); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false, false); }
    });
    input.addEventListener('blur', () => finish(true, true));
  }

  function openSheetMenu(anchor) {
    const i = state.active;
    sheetMenu.querySelector('[data-act="left"]').disabled = i === 0;
    sheetMenu.querySelector('[data-act="right"]').disabled = i === state.sheets.length - 1;
    sheetMenu.querySelector('[data-act="delete"]').disabled = state.sheets.length <= 1;
    openPopover(sheetMenu, anchor);
  }
  sheetMenu.addEventListener('mousedown', e => e.preventDefault());
  sheetMenu.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const i = state.active;
    closePopovers();
    if (b.dataset.act === 'rename') { startRename(i); return; }
    if (b.dataset.act === 'duplicate') duplicateSheet(i);
    else if (b.dataset.act === 'left') moveSheet(i, -1);
    else if (b.dataset.act === 'right') moveSheet(i, 1);
    else if (b.dataset.act === 'delete') deleteSheet(i);
    focusGrid();
  });

  tabsEl.addEventListener('mousedown', e => { if (e.target.closest('.sheet-tab')) e.preventDefault(); });
  tabsEl.addEventListener('click', e => {
    const tab = e.target.closest('.sheet-tab');
    if (!tab) return;
    if (e.target.closest('[data-menu]') && tab.getAttribute('aria-selected') === 'true') { openSheetMenu(tab); return; }
    switchSheet(+tab.dataset.index);
    focusGrid();
  });
  tabsEl.addEventListener('dblclick', e => {
    const tab = e.target.closest('.sheet-tab');
    if (tab && !e.target.closest('[data-menu]')) startRename(+tab.dataset.index);
  });
  tabsEl.addEventListener('contextmenu', e => {
    const tab = e.target.closest('.sheet-tab');
    if (!tab) return;
    e.preventDefault();
    switchSheet(+tab.dataset.index);
    openSheetMenu(tabEls()[state.active]);
  });
  tabsEl.addEventListener('keydown', e => {
    if (!e.target.classList.contains('sheet-tab')) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      switchSheet(state.active + (e.key === 'ArrowRight' ? 1 : -1));
      tabEls()[state.active].focus();
    } else if (e.key === 'F2') {
      e.preventDefault();
      startRename(state.active);
    }
  });
  const addSheetBtn = $('#btn-add-sheet');
  addSheetBtn.addEventListener('mousedown', e => e.preventDefault());
  addSheetBtn.addEventListener('click', () => { addSheet(); focusGrid(); });

  /* ================= グラフ ================= */
  // グラフはシートごとに { id, type, range, by, title, x, y, w, h } で持つ。x, y, w, h はグリッド上のピクセル
  // 描画のたびに range のセルの値を読み直すので、セルを書き換えるとグラフもすぐに変わる
  const CHART_TYPES = ['column', 'bar', 'line', 'pie'];
  const CHART_NAMES = { column: '縦棒', bar: '横棒', line: '折れ線', pie: '円' };
  const CHART_W = 440, CHART_H = 280, CHART_MIN_W = 240, CHART_MIN_H = 180, MAX_CHART_TITLE = 80, PALETTE = 8;
  const chartPop = $('#chart-pop'), chartTitleIn = $('#chart-title'), chartRangeIn = $('#chart-range'), chartHint = $('#chart-hint');
  const chartViews = new Map();
  let selChart = null, popChart = null, popEdit = null, chartDragging = false;

  const chartById = id => activeSheet().charts.find(c => c.id === id);
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const f1 = n => Math.round(n * 10) / 10;
  const swatch = i => `--c:var(--chart-${(i % PALETTE) + 1})`;

  /* ---------- データの読み取り ---------- */
  // 1行目・1列目が見出し（数値を含まない文字）なら系列名・項目名として使い、残りを数値として読む
  function chartModel(sheet, ch) {
    const g = parseRangeRef(ch.range);
    if (!g) return { error: 'データの範囲が正しくありません' };
    const H = g.r1 - g.r0 + 1, W = g.c1 - g.c0 + 1, at = [];
    for (let i = 0; i < H; i++) {
      const row = [];
      for (let j = 0; j < W; j++) {
        const k = key(g.r0 + i, g.c0 + j);
        row.push({ v: cellValueIn(sheet, k), s: (sheet.cells[k] || {}).s || {} });
      }
      at.push(row);
    }
    const filled = x => x.v !== null && x.v !== '';
    const isLabels = list => list.every(x => typeof x.v !== 'number') && list.some(x => typeof x.v === 'string' && x.v.trim() !== '');
    let head, side;
    if (H > 1 && W > 1 && !filled(at[0][0])) {
      // 左上が空なら、1行目と1列目を見出しとみなす（2024, 2025 のような数値の見出しにも対応する）
      head = at[0].slice(1).some(filled);
      side = at.slice(1).some(r => filled(r[0]));
    } else {
      head = H > 1 && isLabels(at[0]);
      side = W > 1 && isLabels(at.slice(head ? 1 : 0).map(r => r[0]));
    }
    const r0 = head ? 1 : 0, c0 = side ? 1 : 0, rows = H - r0, cols = W - c0;
    const none = { error: 'グラフにできる数値がありません', rows, cols };
    if (rows < 1 || cols < 1) return none;
    const byCol = ch.by !== 'row', nS = byCol ? cols : rows, nC = byCol ? rows : cols;
    const label = x => (x ? formatValue(x.v, x.s).text.trim() : '');
    const cats = [], series = [];
    for (let i = 0; i < nC; i++) cats.push(label(byCol ? side && at[r0 + i][0] : head && at[0][c0 + i]) || String(i + 1));
    for (let s = 0; s < nS; s++) {
      const name = label(byCol ? head && at[0][c0 + s] : side && at[r0 + s][0]), pts = [];
      for (let i = 0; i < nC; i++) {
        const x = byCol ? at[r0 + i][c0 + s] : at[r0 + s][c0 + i];
        pts.push({ v: typeof x.v === 'number' ? x.v : null, s: x.s });
      }
      series.push({ name: name || `系列${s + 1}`, named: !!name, pts });
    }
    const nums = series.flatMap(s => s.pts).filter(p => p.v !== null);
    if (!nums.length) return none;
    // 目盛りは数値セルの表示形式がそろっているときだけそれに合わせる（割合と金額が混ざっていれば普通の数値）
    const style = nums.every(p => (p.s.nf || '') === (nums[0].s.nf || '')) ? nums[0].s : {};
    return { cats, series, style, rows, cols };
  }

  /* ---------- 目盛りと文字 ---------- */
  function niceScale(lo, hi, n) {
    if (lo === hi) { if (lo === 0) hi = 1; else if (lo > 0) lo = 0; else hi = 0; }
    const raw = (hi - lo) / Math.max(1, n), mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    const min = Math.floor(lo / step + 1e-9) * step, max = Math.ceil(hi / step - 1e-9) * step, ticks = [];
    for (let i = 0; min + i * step <= max + step * 1e-6; i++) ticks.push(Number((min + i * step).toPrecision(12)));
    return { min, max, step, ticks };
  }
  // 棒グラフは常に 0 から。折れ線は、値が狭い幅に集まっているときだけ 0 を含めない
  function domain(vals, fromZero) {
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (fromZero || !(lo > 0 && lo >= hi * 5 / 6)) lo = Math.min(0, lo);
    if (fromZero || !(hi < 0 && hi <= lo * 5 / 6)) hi = Math.max(0, hi);
    return [lo, hi];
  }
  const compactNum = new Intl.NumberFormat('ja-JP', { notation: 'compact', maximumFractionDigits: 2 });
  // 目盛りの数字はセルの表示形式に合わせ、1万以上は「8.5万」のように短くする
  function tickText(v, step, s) {
    if (s.nf === 'percent') return grouped(v * 100, Math.min(decimalsOf(step * 100), 4)) + '%';
    const a = Math.abs(v), body = a >= 10000 ? compactNum.format(a) : grouped(a, Math.min(decimalsOf(step), 6));
    return (v < 0 ? '-' : '') + (s.nf === 'currency' ? '¥' : '') + body;
  }
  const textCtx = document.createElement('canvas').getContext('2d');
  let fontUI = '', fontMono = '';
  function textW(s, mono) {
    if (!fontUI) {
      const cs = getComputedStyle(document.documentElement);
      fontUI = cs.getPropertyValue('--font-ui').trim() || 'sans-serif';
      fontMono = cs.getPropertyValue('--font-mono').trim() || 'monospace';
    }
    textCtx.font = mono ? `10.5px ${fontMono}` : `11px ${fontUI}`;
    return textCtx.measureText(s).width;
  }
  function fitText(s, max, mono) {
    if (textW(s, mono) <= max) return s;
    if (max < 14) return '';
    let t = s;
    while (t.length > 1 && textW(t + '…', mono) > max) t = t.slice(0, -1);
    return t + '…';
  }

  /* ---------- SVG ---------- */
  // 値の側（end）の角だけを丸めた棒
  function barPath(x, y, w, h, end) {
    const r = Math.min(3, w / 2, h / 2), X = x + w, Y = y + h, n = f1;
    if (r < 0.5) return `M${n(x)},${n(y)}H${n(X)}V${n(Y)}H${n(x)}Z`;
    if (end === 'top') return `M${n(x)},${n(Y)}V${n(y + r)}Q${n(x)},${n(y)} ${n(x + r)},${n(y)}H${n(X - r)}Q${n(X)},${n(y)} ${n(X)},${n(y + r)}V${n(Y)}Z`;
    if (end === 'bottom') return `M${n(x)},${n(y)}H${n(X)}V${n(Y - r)}Q${n(X)},${n(Y)} ${n(X - r)},${n(Y)}H${n(x + r)}Q${n(x)},${n(Y)} ${n(x)},${n(Y - r)}Z`;
    if (end === 'right') return `M${n(x)},${n(y)}H${n(X - r)}Q${n(X)},${n(y)} ${n(X)},${n(y + r)}V${n(Y - r)}Q${n(X)},${n(Y)} ${n(X - r)},${n(Y)}H${n(x)}Z`;
    return `M${n(X)},${n(y)}V${n(Y)}H${n(x + r)}Q${n(x)},${n(Y)} ${n(x)},${n(Y - r)}V${n(y + r)}Q${n(x)},${n(y)} ${n(x + r)},${n(y)}Z`;
  }
  const numbersOf = m => m.series.flatMap(s => s.pts.map(p => p.v)).filter(v => v !== null);
  // 縦方向の値の目盛りと横線。目盛りの文字の幅から左の余白を決める
  function valueAxisY(m, lo, hi, w, top, bottom) {
    const sc = niceScale(lo, hi, Math.max(2, Math.floor((bottom - top) / 40)));
    const labels = sc.ticks.map(t => tickText(t, sc.step, m.style));
    const left = Math.ceil(Math.max(...labels.map(t => textW(t, true)))) + 10;
    const Y = v => bottom - ((v - sc.min) / (sc.max - sc.min)) * (bottom - top);
    const svg = sc.ticks.map((t, i) => {
      const y = Math.round(Y(t));
      return `<line class="gl" x1="${left}" x2="${w}" y1="${y}" y2="${y}"/><text class="tick" x="${left - 8}" y="${y}" text-anchor="end" dominant-baseline="central">${esc(labels[i])}</text>`;
    }).join('');
    return { sc, Y, left, svg };
  }
  // 項目名は長ければ … で切り、それでも読めないほど狭いときだけ間引く
  function catLabelsX(cats, left, band, y) {
    const every = Math.max(1, Math.ceil((Math.min(Math.max(...cats.map(c => textW(c))), 56) + 8) / band));
    return cats.map((c, i) => (i % every ? '' : `<text x="${f1(left + (i + 0.5) * band)}" y="${y}" text-anchor="middle">${esc(fitText(c, band * every - 6))}</text>`)).join('');
  }
  function columnSvg(m, w, h) {
    const [lo, hi] = domain(numbersOf(m), true), top = 8, bottom = h - 22;
    const { Y, left, svg } = valueAxisY(m, lo, hi, w, top, bottom);
    const nC = m.cats.length, nS = m.series.length, band = (w - left) / nC;
    const group = band * (nS > 1 ? 0.8 : 0.6), bw = group / nS, gap = bw > 10 ? 2 : bw > 4 ? 1 : 0, y0 = Y(0);
    let bars = '';
    m.series.forEach((s, si) => s.pts.forEach((p, ci) => {
      if (p.v === null) return;
      const x = left + ci * band + (band - group) / 2 + si * bw + gap / 2, y1 = Y(p.v);
      bars += `<path class="bar" style="${swatch(si)}" data-s="${si}" data-i="${ci}" d="${barPath(x, Math.min(y0, y1), bw - gap, Math.abs(y1 - y0), p.v < 0 ? 'bottom' : 'top')}"/>`;
    }));
    const base = Math.round(y0);
    return svg + bars + `<line class="ax" x1="${left}" x2="${w}" y1="${base}" y2="${base}"/>` + catLabelsX(m.cats, left, band, bottom + 15);
  }
  function barSvg(m, w, h) {
    const [lo, hi] = domain(numbersOf(m), true), top = 0, bottom = h - 20;
    const catW = Math.min(Math.max(...m.cats.map(c => textW(c))), w * 0.32), left = Math.ceil(catW) + 10;
    const sc = niceScale(lo, hi, Math.max(2, Math.floor((w - left) / 76)));
    const labels = sc.ticks.map(t => tickText(t, sc.step, m.style));
    const right = w - Math.ceil(textW(labels[labels.length - 1], true) / 2) - 2;
    const X = v => left + ((v - sc.min) / (sc.max - sc.min)) * (right - left);
    let svg = sc.ticks.map((t, i) => {
      const x = Math.round(X(t));
      return `<line class="gl" x1="${x}" x2="${x}" y1="${top}" y2="${bottom}"/><text class="tick" x="${x}" y="${bottom + 14}" text-anchor="middle">${esc(labels[i])}</text>`;
    }).join('');
    const nC = m.cats.length, nS = m.series.length, band = (bottom - top) / nC;
    const group = band * (nS > 1 ? 0.8 : 0.6), bh = group / nS, gap = bh > 10 ? 2 : bh > 4 ? 1 : 0, x0 = X(0);
    m.series.forEach((s, si) => s.pts.forEach((p, ci) => {
      if (p.v === null) return;
      const y = top + ci * band + (band - group) / 2 + si * bh + gap / 2, x1 = X(p.v);
      svg += `<path class="bar" style="${swatch(si)}" data-s="${si}" data-i="${ci}" d="${barPath(Math.min(x0, x1), y, Math.abs(x1 - x0), bh - gap, p.v < 0 ? 'left' : 'right')}"/>`;
    }));
    const base = Math.round(x0), every = Math.max(1, Math.ceil(14 / band));
    svg += `<line class="ax" x1="${base}" x2="${base}" y1="${top}" y2="${bottom}"/>`;
    m.cats.forEach((c, i) => {
      if (i % every === 0) svg += `<text x="${left - 8}" y="${f1(top + (i + 0.5) * band)}" text-anchor="end" dominant-baseline="central">${esc(fitText(c, catW))}</text>`;
    });
    return svg;
  }
  function lineSvg(m, w, h) {
    const [lo, hi] = domain(numbersOf(m), false), top = 8, bottom = h - 22;
    const { sc, Y, left, svg } = valueAxisY(m, lo, hi, w, top, bottom);
    const nC = m.cats.length, band = (w - left) / nC, X = i => left + (i + 0.5) * band;
    const base = Y(sc.min <= 0 && sc.max >= 0 ? 0 : sc.min), hitR = f1(Math.max(4, Math.min(10, band / 2)));
    let out = svg + `<line class="ax" x1="${left}" x2="${w}" y1="${Math.round(base)}" y2="${Math.round(base)}"/>`, dots = '', hits = '';
    m.series.forEach((s, si) => {
      // 空のセルのところで線を切る
      const segs = [];
      let cur = null;
      s.pts.forEach((p, i) => {
        if (p.v === null) { cur = null; return; }
        if (!cur) segs.push(cur = []);
        cur.push([f1(X(i)), f1(Y(p.v)), i]);
      });
      const st = swatch(si), xy = seg => seg.map(([x, y]) => `${x},${y}`).join('L');
      if (m.series.length === 1) out += `<path class="area" style="${st}" d="${segs.map(seg => `M${seg[0][0]},${f1(base)}L${xy(seg)}L${seg[seg.length - 1][0]},${f1(base)}Z`).join('')}"/>`;
      out += `<path class="ln" style="${st}" d="${segs.map(seg => 'M' + xy(seg)).join('')}"/>`;
      for (const [x, y, i] of segs.flat()) {
        if (band >= 12) dots += `<circle class="dot" style="${st}" cx="${x}" cy="${y}" r="3.25"/>`;
        hits += `<circle class="hit" data-s="${si}" data-i="${i}" cx="${x}" cy="${y}" r="${hitR}"/>`;
      }
    });
    return out + dots + hits + catLabelsX(m.cats, left, band, bottom + 15);
  }
  function donutPath(cx, cy, R, r, a0, a1) {
    const pt = (rad, ang) => `${f1(cx + rad * Math.cos(ang))},${f1(cy + rad * Math.sin(ang))}`, oR = f1(R), iR = f1(r);
    if (a1 - a0 >= Math.PI * 2 - 1e-6) {
      return `M${pt(R, a0)}A${oR},${oR} 0 1 1 ${pt(R, a0 + Math.PI)}A${oR},${oR} 0 1 1 ${pt(R, a0)}Z`
        + `M${pt(r, a0)}A${iR},${iR} 0 1 0 ${pt(r, a0 + Math.PI)}A${iR},${iR} 0 1 0 ${pt(r, a0)}Z`;
    }
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${pt(R, a0)}A${oR},${oR} 0 ${large} 1 ${pt(R, a1)}L${pt(r, a1)}A${iR},${iR} 0 ${large} 0 ${pt(r, a0)}Z`;
  }
  // 円グラフ（ドーナツ型）は最初の系列の正の値だけを使い、中央に合計を出す
  function pieSvg(m, w, h) {
    const s = m.series[0], items = s.pts.map((p, i) => ({ v: p.v, i })).filter(x => x.v > 0);
    if (!items.length) return '';
    const total = items.reduce((a, x) => a + x.v, 0);
    m.total = total;
    const cx = w / 2, cy = h / 2, R = Math.max(12, Math.min(w, h) / 2 - 4), r = R * 0.6;
    let a = -Math.PI / 2, out = '', labels = '';
    for (const it of items) {
      const da = (it.v / total) * Math.PI * 2;
      out += `<path class="slice" style="${swatch(it.i)}" data-s="0" data-i="${it.i}" fill-rule="evenodd" d="${donutPath(cx, cy, R, r, a, a + da)}"/>`;
      if (da > 0.32 && R - r >= 18) {
        const mid = a + da / 2, lr = (R + r) / 2;
        labels += `<text class="slice-label" x="${f1(cx + lr * Math.cos(mid))}" y="${f1(cy + lr * Math.sin(mid))}" text-anchor="middle" dominant-baseline="central">${Math.round((it.v / total) * 100)}%</text>`;
      }
      a += da;
    }
    const sum = formatValue(total, s.pts[items[0].i].s).text;
    if (textW(sum, true) * 1.45 < r * 1.6) {
      labels += `<text class="center-v" x="${f1(cx)}" y="${f1(cy + 1)}" text-anchor="middle">${esc(sum)}</text><text class="center-l" x="${f1(cx)}" y="${f1(cy + 17)}" text-anchor="middle">合計</text>`;
    }
    return out + labels;
  }

  /* ---------- 描画 ---------- */
  const ICON_EDIT = '<svg viewBox="0 0 24 24"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
  // グラフの要素は作り直さずに使い回す（作り直すとフォーカスやドラッグが途切れる）
  function chartView(id) {
    let v = chartViews.get(id);
    if (v) return v;
    const el = document.createElement('div');
    el.className = 'chart';
    el.dataset.id = id;
    el.tabIndex = 0;
    el.setAttribute('role', 'figure');
    el.innerHTML = '<div class="chart-head"><span class="chart-title"></span><span class="chart-tools">'
      + `<button type="button" class="chart-btn" data-act="edit" aria-label="グラフの設定" title="グラフの設定" aria-haspopup="dialog" aria-expanded="false" aria-controls="chart-pop">${ICON_EDIT}</button>`
      + `<button type="button" class="chart-btn" data-act="delete" aria-label="グラフを削除" title="グラフを削除">${ICON_TRASH}</button>`
      + '</span></div><div class="chart-legend"></div><div class="chart-plot"></div><div class="chart-tip" hidden></div>'
      + '<span class="chart-resize" title="ドラッグで大きさを変更"></span>';
    v = { el, title: el.querySelector('.chart-title'), legend: el.querySelector('.chart-legend'), plot: el.querySelector('.chart-plot'), tip: el.querySelector('.chart-tip'), model: null };
    v.plot.addEventListener('pointermove', e => showTip(v, e));
    v.plot.addEventListener('pointerleave', () => { v.tip.hidden = true; });
    chartViews.set(id, v);
    return v;
  }
  function drawChart(sheet, ch, v) {
    const el = v.el;
    el.style.left = ch.x + 'px';
    el.style.top = ch.y + 'px';
    el.style.width = ch.w + 'px';
    el.style.height = ch.h + 'px';
    el.classList.toggle('selected', selChart === ch.id);
    el.setAttribute('aria-label', `${CHART_NAMES[ch.type]}グラフ「${ch.title || ch.range}」`);
    v.title.textContent = ch.title || ch.range;
    v.title.classList.toggle('placeholder', !ch.title);
    const m = chartModel(sheet, ch);
    m.type = ch.type;
    v.model = m;
    let items = [];
    if (!m.error && ch.type === 'pie') items = m.cats.map((name, i) => ({ name, i })).filter(({ i }) => m.series[0].pts[i].v > 0);
    else if (!m.error && m.series.length > 1) items = m.series.map((s, i) => ({ name: s.name, i }));
    v.legend.innerHTML = items.map(({ name, i }) => `<span class="lg" title="${esc(name)}"><i style="${swatch(i)}"></i>${esc(name)}</span>`).join('');
    v.legend.hidden = !items.length;
    v.tip.hidden = true;
    const w = v.plot.clientWidth, h = v.plot.clientHeight;
    let svg = '';
    if (!m.error && w > 40 && h > 40) {
      svg = ch.type === 'pie' ? pieSvg(m, w, h) : ch.type === 'line' ? lineSvg(m, w, h) : ch.type === 'bar' ? barSvg(m, w, h) : columnSvg(m, w, h);
      if (!svg) m.error = '円グラフにできる正の数値がありません';
    }
    v.plot.innerHTML = m.error ? `<div class="chart-empty">${esc(m.error)}</div>` : svg ? `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${svg}</svg>` : '';
  }
  function renderCharts() {
    const sheet = activeSheet(), ids = new Set(sheet.charts.map(c => c.id));
    for (const [id, v] of chartViews) if (!ids.has(id)) { v.el.remove(); chartViews.delete(id); }
    if (selChart && !ids.has(selChart)) selChart = null;
    // 後ろのグラフほど手前に表示する
    let prev = editor;
    for (const ch of sheet.charts) {
      const v = chartView(ch.id);
      if (prev.nextElementSibling !== v.el) prev.after(v.el);
      prev = v.el;
      drawChart(sheet, ch, v);
    }
    if (!chartPop.hidden) { const ch = chartById(popChart); if (ch) fillChartPop(ch); else closePopovers(); }
  }
  function showTip(v, e) {
    const hit = !chartDragging && e.target.closest && e.target.closest('[data-i]'), m = v.model;
    if (!hit || !m || m.error) { v.tip.hidden = true; return; }
    const s = m.series[+hit.dataset.s], i = +hit.dataset.i, p = s.pts[i];
    let val = formatValue(p.v, p.s).text;
    if (m.type === 'pie' && m.total) val += `（${statFmt.format((p.v / m.total) * 100)}%）`;
    const name = m.type === 'pie' || m.series.length === 1 ? m.cats[i] : `${m.cats[i]} · ${s.name}`;
    v.tip.innerHTML = `<span>${esc(name)}</span><b>${esc(val)}</b>`;
    v.tip.hidden = false;
    const r = v.el.getBoundingClientRect(), tw = v.tip.offsetWidth, th = v.tip.offsetHeight;
    let x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
    if (x + tw > r.width - 4) x = e.clientX - r.left - tw - 10;
    if (y + th > r.height - 4) y = e.clientY - r.top - th - 10;
    v.tip.style.left = Math.max(4, x) + 'px';
    v.tip.style.top = Math.max(4, y) + 'px';
  }

  /* ---------- 選択と履歴 ---------- */
  function markSelected() { for (const [id, v] of chartViews) v.el.classList.toggle('selected', id === selChart); }
  function selectChart(id) {
    selChart = id;
    markSelected();
    const v = chartViews.get(id);
    if (v && document.activeElement !== v.el) v.el.focus({ preventScroll: true });
  }
  function deselectChart() {
    if (!selChart) return;
    selChart = null;
    markSelected();
  }
  function ensureChartVisible(ch) {
    const top = colHeads[0].offsetHeight, W = gridWrap.clientWidth, H = gridWrap.clientHeight;
    if (ch.x - HEADER_W < gridWrap.scrollLeft) gridWrap.scrollLeft = ch.x - HEADER_W - 8;
    else if (ch.x + ch.w > gridWrap.scrollLeft + W) gridWrap.scrollLeft = Math.min(ch.x - HEADER_W - 8, ch.x + ch.w - W + 8);
    if (ch.y - top < gridWrap.scrollTop) gridWrap.scrollTop = ch.y - top - 8;
    else if (ch.y + ch.h > gridWrap.scrollTop + H) gridWrap.scrollTop = Math.min(ch.y - top - 8, ch.y + ch.h - H + 8);
  }
  // グラフ一覧の前後を1つの履歴として記録する
  function recordCharts(sheet, before) {
    if (JSON.stringify(before) === JSON.stringify(sheet.charts)) return false;
    return applyChanges([], { charts: { sheet, before, after: clone(sheet.charts) } });
  }
  function changeCharts(sheet, mutate) {
    const before = clone(sheet.charts);
    mutate();
    return recordCharts(sheet, before);
  }
  // from から to への変更で、追加または変更されたグラフや検算ルールの id（削除だけなら null）
  function changedId(from, to) {
    const old = new Map(from.map(c => [c.id, JSON.stringify(c)]));
    const hit = to.find(c => old.get(c.id) !== JSON.stringify(c));
    return hit ? hit.id : null;
  }
  function deleteChart(id) {
    const sheet = activeSheet(), i = sheet.charts.findIndex(c => c.id === id);
    if (i < 0) return;
    closePopovers();
    changeCharts(sheet, () => { sheet.charts.splice(i, 1); });
    focusGrid();
    toast('グラフを削除しました', { label: '元に戻す', run: undo });
  }

  /* ---------- 作成 ---------- */
  const filledIn = (sheet, r, c) => { const cell = sheet.cells[key(r, c)]; return !!cell && cell.v !== ''; };
  // 1つのセルだけ選んでいるときは、空の行・列で区切られたまわりの表全体を使う
  function currentRegion(sheet, r, c) {
    const any = (ra, rb, ca, cb) => {
      for (let y = Math.max(0, ra); y <= Math.min(ROWS - 1, rb); y++) for (let x = Math.max(0, ca); x <= Math.min(COLS - 1, cb); x++) if (filledIn(sheet, y, x)) return true;
      return false;
    };
    let r0 = r, r1 = r, c0 = c, c1 = c;
    for (let grew = true; grew;) {
      grew = false;
      if (r0 > 0 && any(r0 - 1, r0 - 1, c0 - 1, c1 + 1)) { r0--; grew = true; }
      if (r1 < ROWS - 1 && any(r1 + 1, r1 + 1, c0 - 1, c1 + 1)) { r1++; grew = true; }
      if (c0 > 0 && any(r0 - 1, r1 + 1, c0 - 1, c0 - 1)) { c0--; grew = true; }
      if (c1 < COLS - 1 && any(r0 - 1, r1 + 1, c1 + 1, c1 + 1)) { c1++; grew = true; }
    }
    // 表の上のタイトル行（左端のセルだけが埋まった行）は外す
    const count = y => { let n = 0; for (let x = c0; x <= c1; x++) if (filledIn(sheet, y, x)) n++; return n; };
    while (r1 - r0 >= 2 && c1 > c0 && count(r0) === 1 && filledIn(sheet, r0, c0)) r0++;
    return { r0, r1, c0, c1 };
  }
  // 範囲のまわりの空の行・列を除く。何も入っていなければ null
  function trimRange(sheet, g) {
    let r0 = ROWS, r1 = -1, c0 = COLS, c1 = -1;
    for (const k in sheet.cells) {
      const p = parseKey(k);
      if (!p || sheet.cells[k].v === '' || p.r < g.r0 || p.r > g.r1 || p.c < g.c0 || p.c > g.c1) continue;
      r0 = Math.min(r0, p.r); r1 = Math.max(r1, p.r); c0 = Math.min(c0, p.c); c1 = Math.max(c1, p.c);
    }
    return r1 < 0 ? null : { r0, r1, c0, c1 };
  }
  // 範囲の右、入らなければ下、それも無理なら画面の中央に置く（いつも見えている場所に出す）
  function placeChart(g, w, h) {
    const a = tdEls[g.r0][g.c0], b = tdEls[g.r1][g.c1], top = colHeads[0].offsetHeight;
    const L = gridWrap.scrollLeft + HEADER_W + 12, R = gridWrap.scrollLeft + gridWrap.clientWidth - 12;
    const T = gridWrap.scrollTop + top + 12, B = gridWrap.scrollTop + gridWrap.clientHeight - 12;
    const right = b.offsetLeft + b.offsetWidth + 24, below = b.offsetTop + b.offsetHeight + 16;
    let x, y;
    if (right >= L && right + w <= R) { x = right; y = clamp(a.offsetTop, T, Math.max(T, B - h)); }
    else if (below >= T && below + h <= B) { x = clamp(a.offsetLeft, L, Math.max(L, R - w)); y = below; }
    else { x = Math.max(L, Math.round((L + R - w) / 2)); y = Math.max(T, Math.round((T + B - h) / 2)); }
    return { x: clamp(x, HEADER_W, table.offsetWidth - w), y: clamp(y, top, table.offsetHeight - h) };
  }
  function insertChart() {
    commitAll();
    closePopovers();
    const sheet = activeSheet();
    let g = range();
    if (g.r0 === g.r1 && g.c0 === g.c1) g = currentRegion(sheet, g.r0, g.c0);
    g = trimRange(sheet, g);
    const draft = g && { type: 'column', range: rangeText(g), by: 'col' };
    let m = draft && chartModel(sheet, draft);
    if (!m || m.error) {
      toast('グラフにできる数値が見つかりません。数値の入った範囲を選んでから押してください');
      focusGrid();
      return;
    }
    // 項目より系列が多くなる向きは避ける（行が多ければ列ごと、列が多ければ行ごとに系列を作る）
    if (m.rows < m.cols) { draft.by = 'row'; m = chartModel(sheet, draft); }
    const w = clamp(gridWrap.clientWidth - HEADER_W - 40, CHART_MIN_W, CHART_W);
    const h = clamp(gridWrap.clientHeight - colHeads[0].offsetHeight - 40, CHART_MIN_H, CHART_H);
    const title = m.series.length === 1 && m.series[0].named ? m.series[0].name.slice(0, MAX_CHART_TITLE) : '';
    const ch = { id: newChartId(), ...draft, title, ...placeChart(g, w, h), w, h };
    changeCharts(sheet, () => { sheet.charts.push(ch); });
    ensureChartVisible(ch);
    selectChart(ch.id);
  }
  $('#btn-chart').addEventListener('click', insertChart);

  /* ---------- マウス・キーボード ---------- */
  gridInner.addEventListener('pointerdown', e => {
    const el = e.target.closest && e.target.closest('.chart');
    const ch = el && chartById(el.dataset.id);
    if (!ch) return;
    commitAll();
    if (e.target.closest('.chart-btn')) return;
    const touch = e.pointerType === 'touch', was = selChart === ch.id;
    if (!touch) e.preventDefault();
    selectChart(ch.id);
    // タッチでは、選んでいないグラフの上からでもスクロールできるよう、1回目は選ぶだけにする
    if (e.button !== 0 || (touch && !was)) return;
    const sheet = activeSheet(), v = chartViews.get(ch.id), before = clone(sheet.charts);
    const resize = !!e.target.closest('.chart-resize'), sx = e.clientX, sy = e.clientY, start = { x: ch.x, y: ch.y, w: ch.w, h: ch.h };
    const maxW = table.offsetWidth, maxH = table.offsetHeight, top = colHeads[0].offsetHeight;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const onMove = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      if (!moved) { moved = chartDragging = true; v.tip.hidden = true; closePopovers(); el.classList.add(resize ? 'resizing' : 'dragging'); }
      if (resize) {
        ch.w = clamp(Math.round(start.w + dx), CHART_MIN_W, Math.max(CHART_MIN_W, maxW - ch.x));
        ch.h = clamp(Math.round(start.h + dy), CHART_MIN_H, Math.max(CHART_MIN_H, maxH - ch.y));
        drawChart(sheet, ch, v);
      } else {
        ch.x = clamp(Math.round(start.x + dx), HEADER_W, Math.max(HEADER_W, maxW - ch.w));
        ch.y = clamp(Math.round(start.y + dy), top, Math.max(top, maxH - ch.h));
        el.style.left = ch.x + 'px';
        el.style.top = ch.y + 'px';
      }
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.classList.remove('dragging', 'resizing');
      chartDragging = false;
      if (moved) recordCharts(sheet, before);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  });
  gridInner.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.chart-btn');
    if (!b) return;
    const id = b.closest('.chart').dataset.id;
    if (b.dataset.act === 'delete') deleteChart(id);
    else if (openPop && openPop.pop === chartPop && popChart === id) { closePopovers(); selectChart(id); }
    else openChartPop(id, false);
  });
  gridInner.addEventListener('dblclick', e => {
    const el = e.target.closest && e.target.closest('.chart');
    if (el && !e.target.closest('.chart-btn, .chart-resize')) openChartPop(el.dataset.id, true);
  });
  gridInner.addEventListener('keydown', e => {
    const el = e.target;
    if (!el.classList || !el.classList.contains('chart')) return;
    const id = el.dataset.id, k = e.key, lk = k.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteChart(id); }
    else if (k === 'Escape') { e.preventDefault(); if (openPop) closePopovers(); else focusGrid(); }
    else if (k === 'Enter' || k === 'F2') { e.preventDefault(); openChartPop(id, true); }
    else if (mod && lk === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (lk === 'y' || (lk === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
  });
  // Tab などでグラフの外にフォーカスが移ったら選択を外す
  gridInner.addEventListener('focusout', e => {
    const to = e.relatedTarget;
    if (selChart && e.target.classList && e.target.classList.contains('chart') && to && !(to.closest && to.closest('.chart, #chart-pop'))) deselectChart();
  });

  /* ---------- 設定 ---------- */
  function openChartPop(id, focusFirst) {
    const ch = chartById(id), v = chartViews.get(id);
    if (!ch || !v) return;
    selectChart(id);
    popChart = id;
    fillChartPop(ch);
    openPopover(chartPop, v.el.querySelector('[data-act="edit"]'));
    // 変更がそのまま見えるよう、入るならグラフの右か左に並べて出す
    const r = v.el.getBoundingClientRect(), pw = chartPop.offsetWidth, ph = chartPop.offsetHeight;
    const left = r.right + 12 + pw <= window.innerWidth - 16 ? r.right + 12 : r.left - 12 - pw >= 16 ? r.left - 12 - pw : null;
    if (left !== null) {
      chartPop.style.left = left + 'px';
      chartPop.style.top = clamp(r.top, 16, Math.max(16, window.innerHeight - ph - 16)) + 'px';
    }
    if (focusFirst && !coarse) { chartTitleIn.focus(); chartTitleIn.select(); }
  }
  function fillChartPop(ch) {
    chartPop.querySelectorAll('[data-type]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.type === ch.type)));
    chartPop.querySelectorAll('[data-by]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.by === ch.by)));
    if (document.activeElement !== chartTitleIn) chartTitleIn.value = ch.title;
    if (document.activeElement !== chartRangeIn) chartRangeIn.value = ch.range;
    const v = chartViews.get(ch.id), m = v && v.model;
    const multi = ch.type === 'pie' && m && !m.error && m.series.length > 1;
    chartHint.hidden = !multi;
    if (multi) chartHint.textContent = `円グラフには最初の系列「${m.series[0].name}」だけを使います`;
  }
  chartPop.addEventListener('click', e => {
    const b = e.target.closest('button'), sheet = activeSheet(), ch = chartById(popChart);
    if (!b || !ch) return;
    if (b.dataset.type && b.dataset.type !== ch.type) changeCharts(sheet, () => { ch.type = b.dataset.type; });
    else if (b.dataset.by && b.dataset.by !== ch.by) changeCharts(sheet, () => { ch.by = b.dataset.by; });
    else if (b.id === 'chart-delete') deleteChart(ch.id);
  });
  // タイトルと範囲は、入力を始めたときのグラフ一覧を覚えておき、確定したときに1つの履歴にする
  chartPop.addEventListener('focusin', e => {
    if (e.target.tagName !== 'INPUT') return;
    const sheet = activeSheet();
    popEdit = { sheet, id: popChart, before: clone(sheet.charts) };
  });
  const editingChart = () => popEdit && popEdit.sheet.charts.find(c => c.id === popEdit.id);
  function commitPopEdit(mutate) {
    const ch = editingChart();
    if (!ch) return;
    mutate(ch);
    recordCharts(popEdit.sheet, popEdit.before);
    popEdit.before = clone(popEdit.sheet.charts);
  }
  // 範囲が正しくなければ元に戻して false を返す
  function applyRangeInput() {
    const ch = editingChart();
    if (!ch) return true;
    const g = parseRangeRef(chartRangeIn.value);
    if (!g) {
      toast(`「${chartRangeIn.value}」は範囲として使えません。A3:D9 のように入力してください`);
      chartRangeIn.value = ch.range;
      return false;
    }
    commitPopEdit(c => { c.range = rangeText(g); });
    return true;
  }
  chartTitleIn.addEventListener('input', () => {
    // 入力中もグラフのタイトルを書き換えて見せる（履歴に残すのは確定したとき）
    const ch = editingChart();
    if (!ch || popEdit.sheet !== activeSheet()) return;
    ch.title = chartTitleIn.value;
    drawChart(popEdit.sheet, ch, chartView(ch.id));
  });
  chartTitleIn.addEventListener('change', () => commitPopEdit(c => { c.title = chartTitleIn.value.trim(); }));
  chartRangeIn.addEventListener('change', applyRangeInput);
  [chartTitleIn, chartRangeIn].forEach(input => input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
    e.preventDefault();
    if (input === chartRangeIn && !applyRangeInput()) { input.select(); return; }
    if (input === chartTitleIn) commitPopEdit(c => { c.title = chartTitleIn.value.trim(); });
    const id = popChart;
    closePopovers();
    selectChart(id);
  }));

  /* ================= 検算 ================= */
  // 検算ルールはシートごとに { id, range, op, expr, note } で持ち、描画のたびに range のセルが1つずつ条件を満たすかを確かめる
  // op が比較（= など）なら、セルの値と式 expr（先頭の = は付けない）の結果を比べる。range が複数のセルなら、
  // expr は先頭のセルに対する式として読み、ほかのセルでは貼り付けと同じように相対参照をずらす（$ の付いた部分は固定）
  const COMPARE_OPS = ['=', '<>', '>=', '<=', '>', '<'];
  const CHECK_OPS = [...COMPARE_OPS, 'num', 'filled', 'formula'];
  const CHECK_SYM = { '=': '=', '<>': '≠', '>=': '≥', '<=': '≤', '>': '>', '<': '<' };
  const CHECK_TEXT = { num: 'は数値', filled: 'に空欄がない', formula: 'は数式のまま' };
  const MAX_CHECKS = 100, MAX_CHECK_NOTE = 80, MAX_CHECK_EXPR = 500;
  const CHECK_ICONS = { ok: '<path d="M20 6 9 17l-5-5"/>', fail: '<path d="M18 6 6 18M6 6l12 12"/>', error: '<path d="M12 5v9M12 19h.01"/>' };
  const checkPop = $('#check-pop'), btnCheck = $('#btn-check'), checkChip = $('#check-status'), checkChipText = $('#check-status-text');
  const checkList = $('#ck-list'), checkEmpty = $('#ck-empty'), checkSummary = $('#ck-summary'), checkAddBtn = $('#ck-add');
  const ckForm = $('#ck-form'), ckFormTitle = $('#ck-form-title'), ckRange = $('#ck-range'), ckOp = $('#ck-op'), ckExpr = $('#ck-expr');
  const ckExprField = $('#ck-expr-field'), ckExprHint = $('#ck-expr-hint'), ckNote = $('#ck-note'), ckError = $('#ck-error'), ckSave = $('#ck-save');
  // checkResults: ルールの id → 判定結果。checkFailing: 前回の描画で満たしていなかったルール
  let checkResults = new Map(), checkMarked = new Map(), checkFailing = new Set(), checkNotice = false, ckEdit = null, checkListHtml = null;

  function findCheck(id) {
    for (const sheet of state.sheets) {
      const ck = sheet.checks.find(c => c.id === id);
      if (ck) return { sheet, ck };
    }
    return null;
  }
  const describeCheck = ck => (COMPARE_OPS.includes(ck.op) ? `${ck.range} ${CHECK_SYM[ck.op]} ${ck.expr}` : `${ck.range} ${CHECK_TEXT[ck.op]}`);
  const checkLabel = ck => ck.note || describeCheck(ck);
  const hasChecks = () => state.sheets.some(s => s.checks.length > 0);

  /* ---------- 判定 ---------- */
  // 式を、あるシートの数式として計算する（シート名のない参照はそのシートを指す）
  function evalIn(sheet, formula) {
    const outer = evalSheet;
    evalSheet = sheet;
    try {
      let v = evalNode(getAst(formula));
      if (isRange(v)) v = v.vals.length === 1 ? v.vals[0] : mkErr(E.VAL);
      if (typeof v === 'number' && !Number.isFinite(v)) v = mkErr(E.NUM);
      return v;
    } catch (e) {
      return e instanceof FErr ? e : mkErr(E.PARSE);
    } finally {
      evalSheet = outer;
    }
  }
  // 小数の計算誤差（0.1 + 0.2 など）で合わないことにならないよう、ほぼ同じ数値は等しいとみなす
  // 数値と文字のように種類の違う値は「等しくない」だけを満たす（数式の比較のように、文字を数値より大きいとはみなさない）
  function checkCompare(op, a, b) {
    if (a === null) a = typeof b === 'string' ? '' : 0;
    if (b === null) b = typeof a === 'string' ? '' : 0;
    if (typeof a !== typeof b) return op === '<>';
    if (typeof a === 'number' && Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(a), Math.abs(b))) return op === '=' || op === '>=' || op === '<=';
    return compare(op, a, b);
  }
  // { state: 'ok' | 'fail' | 'error', bad: 満たしていないセル [{ k, v, want }], error: 式の結果のエラー }
  function runCheck(sheet, ck) {
    const g = parseRangeRef(ck.range), res = { state: 'ok', bad: [], error: null };
    if (!g) { res.state = 'error'; res.error = mkErr(E.REF); return res; }
    const cmp = COMPARE_OPS.includes(ck.op), base = '=' + ck.expr;
    const shifts = cmp && shiftFormula(base, 1, 1) !== base;
    for (let r = g.r0; r <= g.r1; r++) {
      for (let c = g.c0; c <= g.c1; c++) {
        const k = key(r, c), raw = (sheet.cells[k] || {}).v || '';
        let ok, v = null, want = null;
        if (ck.op === 'filled') ok = raw !== '';
        else if (ck.op === 'formula') ok = isFormula(raw);
        else {
          v = cellValueIn(sheet, k);
          if (ck.op === 'num') {
            if (v === null || v === '') continue; // 空欄は対象外（空欄を許さないときは「空欄がない」を使う）
            ok = typeof v === 'number';
          } else {
            want = evalIn(sheet, shifts ? shiftFormula(base, r - g.r0, c - g.c0) : base);
            if (isErr(want)) { res.error = res.error || want; ok = false; }
            else ok = !isErr(v) && checkCompare(ck.op, v, want);
          }
        }
        if (!ok) res.bad.push({ k, v, want });
      }
    }
    res.state = res.error ? 'error' : res.bad.length ? 'fail' : 'ok';
    return res;
  }
  // 満たしていない理由を一言で（1セルだけなら値も出す）
  function checkDetail(sheet, ck, res) {
    if (res.state === 'ok') return '';
    if (res.error) return `式の結果がエラーになりました（${res.error.code}）`;
    if (res.bad.length > 1) {
      const list = res.bad.slice(0, 3).map(b => b.k).join('・');
      return `${list} ${res.bad.length > 3 ? 'など' : 'の'} ${res.bad.length} セルが満たしていません`;
    }
    const { k, v, want } = res.bad[0], raw = (sheet.cells[k] || {}).v || '';
    const shown = x => (x === null || x === '' ? '空欄' : formatValue(x, (sheet.cells[k] || {}).s || {}).text);
    if (ck.op === 'filled') return `${k} が空欄です`;
    if (ck.op === 'formula') return raw ? `${k} が数式ではなく値（${shown(cellValueIn(sheet, k))}）になっています` : `${k} が空欄です`;
    if (ck.op === 'num') return `${k} が数値ではありません（${shown(v)}）`;
    return `${k} は ${shown(v)}、式の結果は ${shown(want)} です`;
  }

  /* ---------- 表示 ---------- */
  // renderCells() の最後に呼ぶ。すべてのシートのルールを確かめ、表示中のシートのセルに印を付ける
  function renderChecks() {
    const results = new Map(), failing = new Set();
    let count = 0;
    for (const sheet of state.sheets) {
      for (const ck of sheet.checks) {
        const res = runCheck(sheet, ck);
        results.set(ck.id, res);
        count++;
        if (res.state !== 'ok') failing.add(ck.id);
      }
    }
    checkResults = results;
    // 満たしていないセルの右上に赤い印を付け、マウスを置くとルールの名前が出るようにする
    const marks = new Map();
    for (const ck of activeSheet().checks) {
      for (const b of results.get(ck.id).bad) {
        if (!marks.has(b.k)) marks.set(b.k, []);
        marks.get(b.k).push(checkLabel(ck));
      }
    }
    for (const k of checkMarked.keys()) {
      if (marks.has(k)) continue;
      const p = parseKey(k), td = tdEls[p.r][p.c];
      td.classList.remove('ck-bad');
      td.removeAttribute('title');
    }
    for (const [k, labels] of marks) {
      const p = parseKey(k), td = tdEls[p.r][p.c];
      td.classList.add('ck-bad');
      td.title = `検算: ${labels.join(' / ')}`;
    }
    checkMarked = marks;

    checkChip.hidden = count === 0;
    checkChip.dataset.state = failing.size ? 'fail' : 'ok';
    checkChipText.textContent = failing.size ? `検算 NG ${failing.size}件` : '検算 OK';
    checkChip.title = failing.size
      ? `検算ルール ${count} 件のうち ${failing.size} 件を満たしていません（クリックで一覧）`
      : `検算ルール ${count} 件をすべて満たしています（クリックで一覧）`;
    btnCheck.classList.toggle('alert', failing.size > 0);
    if (!checkPop.hidden) renderCheckList();

    // 編集で新たに満たさなくなったルールがあれば知らせる
    if (checkNotice) {
      const broken = [...failing].filter(id => !checkFailing.has(id));
      if (broken.length) {
        const msg = broken.length === 1 ? `検算「${checkLabel(findCheck(broken[0]).ck)}」を満たさなくなりました` : `検算ルール ${broken.length} 件を満たさなくなりました`;
        toast(msg, { label: '確認', run: () => openCheckPop(checkChip) });
      }
    }
    checkNotice = false;
    checkFailing = failing;
  }

  function renderCheckList() {
    const sheets = state.sheets.filter(s => s.checks.length), count = sheets.reduce((n, s) => n + s.checks.length, 0);
    const failing = sheets.reduce((n, s) => n + s.checks.filter(ck => (checkResults.get(ck.id) || {}).state !== 'ok').length, 0);
    checkEmpty.hidden = count > 0;
    checkSummary.textContent = !count ? '' : failing ? `${count} 件中 ${failing} 件が NG` : `${count} 件すべて OK`;
    checkSummary.dataset.state = failing ? 'fail' : 'ok';
    let html = '';
    for (const sheet of sheets) {
      if (state.sheets.length > 1) html += `<li class="ck-sheet">${esc(sheet.name)}</li>`;
      for (const ck of sheet.checks) {
        const res = checkResults.get(ck.id) || { state: 'ok', bad: [] }, detail = checkDetail(sheet, ck, res), label = esc(checkLabel(ck));
        html += `<li class="ck-item" data-state="${res.state}">`
          + `<button type="button" class="ck-main" data-ck="${ck.id}" title="対象のセルを選ぶ">`
          + `<span class="ck-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${CHECK_ICONS[res.state]}</svg></span>`
          + `<span class="ck-text"><span class="sr-only">${res.state === 'ok' ? '満たしている' : '満たしていない'}: </span>`
          + `<span class="ck-label${ck.note ? '' : ' mono'}">${label}</span>`
          + (ck.note ? `<span class="ck-rule">${esc(describeCheck(ck))}</span>` : '')
          + (detail ? `<span class="ck-detail">${esc(detail)}</span>` : '')
          + '</span></button>'
          + `<button type="button" class="ck-btn" data-ck-edit="${ck.id}" aria-label="「${label}」を編集" title="編集">${ICON_EDIT}</button>`
          + `<button type="button" class="ck-btn" data-ck-del="${ck.id}" aria-label="「${label}」を削除" title="削除">${ICON_TRASH}</button>`
          + '</li>';
      }
    }
    // 中身が変わったときだけ作り直す（フォーカスを失わないように）
    if (html !== checkListHtml) { checkList.innerHTML = html; checkListHtml = html; }
    checkList.hidden = !count;
  }

  /* ---------- 一覧と編集 ---------- */
  function openCheckPop(anchor) {
    ckEdit = null;
    ckForm.hidden = true;
    renderCheckList();
    openPopover(checkPop, anchor);
    // ルールがまだなければ、すぐに追加の入力欄を出す
    if (!hasChecks()) showCheckForm(null);
    else syncCheckForm();
  }
  const toggleCheckPop = anchor => (openPop && openPop.pop === checkPop ? closePopovers() : openCheckPop(anchor));
  btnCheck.addEventListener('click', () => { commitAll(); toggleCheckPop(btnCheck); });
  checkChip.addEventListener('click', () => { commitAll(); toggleCheckPop(checkChip); });

  // edit: { sheet, ck } なら編集、null なら表示中のシートに追加（対象は今の選択範囲）
  function showCheckForm(edit) {
    const sheet = edit ? edit.sheet : activeSheet(), ck = edit && edit.ck;
    ckEdit = { sheet, id: ck ? ck.id : null };
    ckFormTitle.textContent = ck ? 'ルールを編集' : `「${sheet.name}」シートにルールを追加`;
    ckRange.value = ck ? ck.range : rangeText(range());
    ckOp.value = ck ? ck.op : '=';
    ckExpr.value = ck ? ck.expr : '';
    ckNote.value = ck ? ck.note : '';
    ckSave.textContent = ck ? '保存' : '追加';
    setCheckError('');
    ckForm.hidden = false;
    syncCheckForm();
    placePopover();
    ckForm.scrollIntoView({ block: 'nearest' });
    if (!coarse) (COMPARE_OPS.includes(ckOp.value) ? ckExpr : ckOp).focus();
  }
  function hideCheckForm() {
    ckEdit = null;
    ckForm.hidden = true;
    syncCheckForm();
    placePopover();
  }
  // 条件の種類に合わせて式の欄を出し入れし、範囲が対象なら参照のずれ方を説明する
  function syncCheckForm() {
    const cmp = COMPARE_OPS.includes(ckOp.value), g = parseRangeRef(ckRange.value);
    ckExprField.hidden = !cmp;
    ckExprHint.hidden = !(cmp && g && (g.r0 !== g.r1 || g.c0 !== g.c1));
    if (!ckExprHint.hidden) ckExprHint.textContent = `先頭のセル ${key(g.r0, g.c0)} に対する式として書きます。ほかのセルでは、貼り付けたときと同じように参照がずれます（$ を付けた部分は固定）`;
    checkAddBtn.hidden = !ckForm.hidden;
  }
  function setCheckError(msg, input) {
    ckError.textContent = msg;
    ckError.hidden = !msg;
    [ckRange, ckExpr].forEach(el => el.removeAttribute('aria-invalid'));
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); input.select(); }
  }
  // シートの検算ルールの前後を1つの履歴として記録する
  function changeChecks(sheet, mutate) {
    const before = clone(sheet.checks);
    mutate();
    if (JSON.stringify(before) === JSON.stringify(sheet.checks)) return false;
    return applyChanges([], { checks: [{ sheet, before, after: clone(sheet.checks) }] });
  }
  ckForm.addEventListener('submit', e => {
    e.preventDefault();
    const edit = ckEdit;
    if (!edit || !state.sheets.includes(edit.sheet)) { hideCheckForm(); return; }
    const g = parseRangeRef(ckRange.value);
    if (!g) { setCheckError('対象のセルは E10 や B4:D9 のように、Z100 までの番地で入力してください', ckRange); return; }
    const op = ckOp.value;
    let expr = '';
    if (COMPARE_OPS.includes(op)) {
      const body = ckExpr.value.trim().replace(/^[=＝]\s*/, '');
      if (!body) { setCheckError('比べる式を入力してください（例: SUM(E4:E9)、0、$B$17）', ckExpr); return; }
      expr = normalizeFormula('=' + body).slice(1).slice(0, MAX_CHECK_EXPR);
      if (getAst('=' + expr).k === 'err') { setCheckError('式を読み取れませんでした。セルの数式と同じ書き方で入力してください', ckExpr); return; }
    }
    const data = { range: rangeText(g), op, expr, note: ckNote.value.trim().slice(0, MAX_CHECK_NOTE) };
    const sheet = edit.sheet;
    let id = edit.id;
    if (id) {
      const ck = sheet.checks.find(c => c.id === id);
      if (ck) changeChecks(sheet, () => { Object.assign(ck, data); });
    } else {
      if (sheet.checks.length >= MAX_CHECKS) { setCheckError(`1つのシートに登録できるルールは ${MAX_CHECKS} 件までです`); return; }
      id = newCheckId();
      changeChecks(sheet, () => { sheet.checks.push({ id, ...data }); });
    }
    hideCheckForm();
    renderCheckList();
    const btn = checkList.querySelector(`[data-ck="${id}"]`);
    if (btn) { btn.focus({ preventScroll: true }); btn.scrollIntoView({ block: 'nearest' }); }
  });
  ckOp.addEventListener('change', () => { syncCheckForm(); placePopover(); });
  ckRange.addEventListener('input', syncCheckForm);
  $('#ck-cancel').addEventListener('click', () => {
    if (hasChecks()) { hideCheckForm(); checkAddBtn.focus(); }
    else { closePopovers(); focusGrid(); }
  });
  checkAddBtn.addEventListener('click', () => showCheckForm(null));

  function deleteCheck(id) {
    const f = findCheck(id);
    if (!f) return;
    if (ckEdit && ckEdit.id === id) hideCheckForm();
    changeChecks(f.sheet, () => { f.sheet.checks.splice(f.sheet.checks.indexOf(f.ck), 1); });
    toast(`検算ルール「${checkLabel(f.ck)}」を削除しました`, { label: '元に戻す', run: undo });
    (checkList.querySelector('.ck-main') || checkAddBtn).focus();
  }
  // ルールの対象を選んで見えるようにする（満たしていないセルが1つだけならそのセル）。一覧は開いたままにする
  function goToCheck(id) {
    const f = findCheck(id);
    if (!f) return;
    const i = state.sheets.indexOf(f.sheet);
    if (i !== state.active) {
      const anchor = openPop ? openPop.anchor : btnCheck;
      switchSheet(i);
      renderCheckList();
      openPopover(checkPop, anchor);
      syncCheckForm();
      const btn = checkList.querySelector(`[data-ck="${id}"]`);
      if (btn) btn.focus({ preventScroll: true });
    }
    const res = checkResults.get(id), g = parseRangeRef(f.ck.range);
    if (!g) return;
    let t = g;
    if (res && res.bad.length === 1) { const p = parseKey(res.bad[0].k); t = { r0: p.r, r1: p.r, c0: p.c, c1: p.c }; }
    sel = { ar: t.r0, ac: t.c0, fr: t.r1, fc: t.c1 };
    ensureVisible(t.r1, t.c1);
    ensureVisible(t.r0, t.c0);
    renderSelection();
  }
  checkList.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.ckEdit) { const f = findCheck(b.dataset.ckEdit); if (f) showCheckForm(f); }
    else if (b.dataset.ckDel) deleteCheck(b.dataset.ckDel);
    else if (b.dataset.ck) goToCheck(b.dataset.ck);
  });

  /* ================= ブック・CSV ================= */
  $('#btn-new').addEventListener('click', () => {
    // デスクトップ版ではファイルを閉じて新しく始める（保存していなければ尋ねる）
    if (desktop) { desktopCommand('new'); return; }
    changeSheets(() => {
      state.sheets = [makeSheet('シート1')];
      state.active = 0;
    }, { title: '無題のブック' });
    clip = null;
    focusGrid();
    toast('新しいブックを作成しました', { label: '元に戻す', run: undo });
  });

  function parseCSV(text) {
    const first = text.split('\n')[0] || '';
    const delim = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? '\t' : ',';
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
        else field += ch;
      } else if (ch === '"' && field === '') quoted = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (ch !== '\r') field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
  const csvInput = $('#csv-file');
  $('#btn-open').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); csvInput.click(); } });
  csvInput.addEventListener('change', async () => {
    const file = csvInput.files && csvInput.files[0];
    csvInput.value = '';
    if (!file) return;
    try { importCsv(file.name, await file.arrayBuffer()); }
    catch (_) { toast('ファイルを読み込めませんでした。CSV か TSV のテキストファイルか確認してください'); }
  });
  // name はファイル名、buf は中身（ArrayBuffer / Uint8Array）
  function importCsv(name, buf) {
    try {
      let text;
      // Excel で保存した日本語 CSV は Shift_JIS のことが多いので、UTF-8 で読めなければ切り替える
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
      catch (_) { text = new TextDecoder('shift_jis').decode(buf); }
      const rows = parseCSV(text.replace(/^﻿/, ''));
      const tooBig = rows.length > ROWS || rows.some(r => r.length > COLS);
      // CSV は新しいシートとして、表示中のシートの右隣に追加する
      const cells = {};
      rows.forEach((row, r) => row.forEach((v, c) => {
        if (r >= ROWS || c >= COLS || v === '') return;
        const cell = normalizeCell(makeValueCell(v));
        if (cell) cells[key(r, c)] = cell;
      }));
      const base = name.replace(/\.[^.]+$/, '').replace(/['!\[\]*?/\\:]/g, '_').trim().slice(0, MAX_SHEET_NAME) || 'CSV';
      const sheet = makeSheet(uniqueSheetName(base), cells);
      changeSheets(() => {
        state.sheets.splice(state.active + 1, 0, sheet);
        state.active += 1;
      });
      focusGrid();
      const note = tooBig ? `（${ROWS}行 × ${COLS}列を超えた部分は省略）` : '';
      toast(`${name} を「${sheet.name}」シートに読み込みました${note}`, { label: '元に戻す', run: undo });
    } catch (_) {
      toast('ファイルを読み込めませんでした。CSV か TSV のテキストファイルか確認してください');
    }
  }

  function toCSV() {
    let maxR = -1, maxC = -1;
    for (const k in state.cells) {
      if (state.cells[k].v === '') continue;
      const p = parseKey(k);
      maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c);
    }
    const lines = [];
    for (let r = 0; r <= maxR; r++) {
      const row = [];
      for (let c = 0; c <= maxC; c++) {
        const v = cellValue(key(r, c));
        let t = typeof v === 'number' ? String(Number(v.toPrecision(15))) : toStr(v);
        if (/[",\n\r]/.test(t)) t = '"' + t.replace(/"/g, '""') + '"';
        row.push(t);
      }
      lines.push(row.join(','));
    }
    return lines.join('\r\n');
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
  $('#btn-copy-csv').addEventListener('click', () => {
    commitAll();
    const csv = toCSV();
    if (!csv) { toast('シートが空なのでコピーするものがありません'); return; }
    const done = () => { toast('計算結果を CSV としてコピーしました'); focusGrid(); };
    const fail = () => {
      if (fallbackCopy(csv)) done();
      else { toast('コピーできませんでした。範囲を選んで Ctrl+C でコピーしてください'); focusGrid(); }
    };
    try { navigator.clipboard.writeText(csv).then(done, fail); } catch (_) { fail(); }
  });

  /* ================= 保存 ================= */
  let saveTimer = 0;
  function storageOK() { try { localStorage.getItem(STORE_KEY); return true; } catch (_) { return false; } }
  function setSaveState(s) {
    // デスクトップ版では、ブラウザへの自動保存ではなくファイルに保存したかどうかを出す
    if (desktop) {
      saveStatus.dataset.state = docDirty || !docPath ? 'saving' : 'saved';
      saveText.textContent = docDirty ? '未保存の変更あり' : docPath ? '保存済み' : 'ファイル未保存';
      saveStatus.title = docPath ? docPath : 'Ctrl+S でファイルに保存できます';
      return;
    }
    saveStatus.dataset.state = s;
    saveText.textContent = { idle: '自動保存', saving: '保存中…', saved: '保存済み', off: '保存できません' }[s];
    saveStatus.title = s === 'off' ? 'この環境ではブラウザに保存できないため、ページを閉じると内容は消えます' : '編集内容はこのブラウザに自動で保存されます';
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    setSaveState('saving');
    saveTimer = setTimeout(save, 400);
  }
  // ブックを保存用のデータにする（ブラウザへの自動保存とデスクトップ版のファイルで同じ形）
  const bookData = () => ({
    title: state.title,
    active: state.active,
    sample: state.sample,
    sheets: state.sheets.map(s => ({ id: s.id, name: s.name, cells: s.cells, colW: s.colW, charts: s.charts, checks: s.checks })),
  });
  function save() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(bookData()));
      setSaveState('saved');
    } catch (_) {
      setSaveState('off');
    }
  }
  function readCells(src) {
    const cells = {};
    if (!src || typeof src !== 'object') return cells;
    for (const [k, c] of Object.entries(src)) {
      const p = parseKey(k);
      if (!p || !inBounds(p.r, p.c) || !c || typeof c.v !== 'string') continue;
      const n = normalizeCell({ v: c.v, s: c.s && typeof c.s === 'object' ? c.s : undefined });
      if (n) cells[k] = n;
    }
    return cells;
  }
  const readColW = src => (Array.isArray(src) && src.length === COLS && src.every(w => typeof w === 'number')
    ? src.map(w => clamp(w, MIN_W, MAX_W))
    : Array(COLS).fill(DEFAULT_W));
  function readCharts(src) {
    const out = [];
    if (!Array.isArray(src)) return out;
    const int = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d);
    for (const c of src.slice(0, 50)) {
      const g = c && typeof c === 'object' && CHART_TYPES.includes(c.type) && parseRangeRef(c.range);
      if (!g) continue;
      out.push({
        id: typeof c.id === 'string' && /^[\w-]{1,40}$/.test(c.id) && !out.some(x => x.id === c.id) ? c.id : newChartId(),
        type: c.type,
        range: rangeText(g),
        by: c.by === 'row' ? 'row' : 'col',
        title: typeof c.title === 'string' ? c.title.slice(0, MAX_CHART_TITLE) : '',
        x: Math.max(HEADER_W, int(c.x, HEADER_W + 24)),
        y: Math.max(0, int(c.y, 40)),
        w: clamp(int(c.w, CHART_W), CHART_MIN_W, 2000),
        h: clamp(int(c.h, CHART_H), CHART_MIN_H, 2000),
      });
    }
    return out;
  }
  // 検算ルールの id はブック全体で重ならないようにする（ルールの一覧はブック全体で1つ）
  function readChecks(src, seen) {
    const out = [];
    if (!Array.isArray(src)) return out;
    for (const c of src.slice(0, MAX_CHECKS)) {
      const g = c && typeof c === 'object' && CHECK_OPS.includes(c.op) && parseRangeRef(c.range);
      if (!g) continue;
      const expr = COMPARE_OPS.includes(c.op) && typeof c.expr === 'string' ? c.expr.trim().slice(0, MAX_CHECK_EXPR) : '';
      if (COMPARE_OPS.includes(c.op) && !expr) continue;
      const id = typeof c.id === 'string' && /^[\w-]{1,40}$/.test(c.id) && !seen.has(c.id) ? c.id : newCheckId();
      seen.add(id);
      out.push({ id, range: rangeText(g), op: c.op, expr, note: typeof c.note === 'string' ? c.note.trim().slice(0, MAX_CHECK_NOTE) : '' });
    }
    return out;
  }
  // bookData() の形のデータを読み、壊れた部分は直す。ブックとして読めなければ null
  function readBook(d) {
    if (!d || typeof d !== 'object' || !Array.isArray(d.sheets)) return null;
    const sheets = [], checkIds = new Set();
    for (const s of d.sheets) {
      if (!s || typeof s !== 'object') continue;
      const sheet = makeSheet('', readCells(s.cells), readColW(s.colW), readCharts(s.charts), readChecks(s.checks, checkIds));
      if (typeof s.id === 'string' && /^[\w-]{1,40}$/.test(s.id) && !sheets.some(x => x.id === s.id)) sheet.id = s.id;
      const name = typeof s.name === 'string' ? s.name.trim().slice(0, MAX_SHEET_NAME) : '';
      const ok = name && !/['!\[\]*?/\\:]/.test(name) && !sheets.some(x => normName(x.name) === normName(name));
      sheet.name = ok ? name : '';
      sheets.push(sheet);
    }
    if (!sheets.length) return null;
    // 名前が壊れていたシートには、空いている「シートN」を付け直す
    for (const sheet of sheets.filter(s => !s.name)) {
      let n = 1;
      while (sheets.some(x => normName(x.name) === normName(`シート${n}`))) n++;
      sheet.name = `シート${n}`;
    }
    return {
      title: typeof d.title === 'string' && d.title ? d.title : '無題のブック',
      sheets,
      active: clamp(Number.isInteger(d.active) ? d.active : 0, 0, sheets.length - 1),
      sample: !!d.sample,
    };
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        // 手を付けていないサンプルなら、保存されたものではなく最新のサンプルを出す
        if (d && d.sample) return null;
        const book = readBook(d);
        if (book) return book;
      }
      // 複数シート対応前の保存データ（1枚だけのシート）を引き継ぐ。サンプルのままなら新しいサンプルを使う
      const legacy = localStorage.getItem(LEGACY_STORE_KEY);
      if (legacy) {
        const d = JSON.parse(legacy);
        if (d && d.cells && typeof d.cells === 'object' && !d.sample) {
          return {
            title: typeof d.title === 'string' && d.title ? d.title : '無題のブック',
            sheets: [makeSheet('シート1', readCells(d.cells), readColW(d.colW))],
            active: 0,
            sample: false,
          };
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }
  window.addEventListener('pagehide', () => { if (saveTimer) save(); });

  /* ================= デスクトップ版 ================= */
  // Electron で開いたときだけ、preload.js が window.masumeDesktop を用意する（ブラウザでは使わない）
  // 編集中の内容はブラウザ版と同じく自動で保存され、次に起動したときに戻る。ファイルへの保存は Ctrl+S
  const desktop = window.masumeDesktop || null;
  const DOC_KEY = 'masume:desktop-doc';
  let docPath = null, docDirty = false;
  const baseName = p => p.split(/[\\/]/).pop().replace(/\.masume$/i, '');
  const docName = () => (docPath ? baseName(docPath) : state.title || '無題のブック');
  // ウィンドウのタイトル・保存状態の表示・次回起動のための記録をそろえる
  function syncDoc() {
    if (!desktop) return;
    document.title = `${docDirty ? '● ' : ''}${docName()} — Masume`;
    setSaveState();
    try { localStorage.setItem(DOC_KEY, JSON.stringify({ path: docPath, dirty: docDirty })); } catch (_) { /* 記録できなくても続ける */ }
  }
  // 内容を変えたときに呼ぶ。ファイルに保存していない変更があることを示す
  function noteEdit() {
    if (!desktop) return;
    docDirty = true;
    syncDoc();
  }
  function setDoc(path, dirty) { docPath = path; docDirty = dirty; syncDoc(); }
  // 開いているブックを入れ替える。元に戻す履歴は消える
  function replaceBook(book) {
    commitAll();
    closePopovers();
    hideToast();
    clip = null;
    undoStack.length = 0;
    redoStack.length = 0;
    state.sheets = book.sheets;
    state.active = book.active;
    state.sample = false;
    setTitle(book.title);
    restoreView();
    syncColumns();
    renderCells();
    renderSelection();
    renderTabs();
    renderChrome();
    scheduleSave();
    focusGrid();
  }
  const errorText = e => String((e && e.message) || e).replace(/^.*Error: /, '');
  async function saveBook(as) {
    commitAll();
    try {
      const text = JSON.stringify({ format: 'masume', version: 1, ...bookData(), sample: false });
      const res = await desktop.saveBook({ text, path: as ? null : docPath, name: docName() });
      if (!res) return false;
      setDoc(res.path, false);
      toast(`「${baseName(res.path)}」に保存しました`);
      return true;
    } catch (e) {
      toast(`保存できませんでした（${errorText(e)}）`);
      return false;
    }
  }
  // 保存していない変更があれば、保存するか尋ねる。続けてよければ true
  async function confirmDiscard() {
    if (!docDirty) return true;
    const answer = await desktop.confirmDiscard(docName());
    return answer === 'save' ? saveBook(false) : answer === 'discard';
  }
  function openBookText(file) {
    let book = null;
    try { book = readBook(JSON.parse(file.text)); } catch (_) { book = null; }
    if (!book) { toast(`「${baseName(file.path)}」は Masume のブックとして読めませんでした`); return; }
    replaceBook(book);
    setDoc(file.path, false);
  }
  async function desktopCommand(cmd, arg) {
    try {
      // 文字を入力している欄では、元に戻す・やり直すはその欄の文字に対して行う
      const el = document.activeElement;
      const typing = editing || (el && el !== editor && el.tagName === 'INPUT');
      switch (cmd) {
        case 'new':
          if (await confirmDiscard()) { replaceBook({ title: '無題のブック', sheets: [makeSheet('シート1')], active: 0 }); setDoc(null, false); }
          break;
        case 'open':
          if (await confirmDiscard()) { const file = await desktop.openBook(); if (file) openBookText(file); }
          break;
        case 'open-path':
          if (arg && (await confirmDiscard())) openBookText(arg);
          break;
        case 'save': await saveBook(false); break;
        case 'saveAs': await saveBook(true); break;
        case 'importCsv': { const file = await desktop.openCsv(); if (file) importCsv(file.name, file.data); break; }
        case 'exportCsv': {
          commitAll();
          const csv = toCSV();
          if (!csv) { toast('シートが空なので書き出すものがありません'); break; }
          // Excel で開いても文字化けしないよう、先頭に BOM を付ける
          const saved = await desktop.exportCsv({ text: '﻿' + csv, name: `${docName()}_${activeSheet().name}` });
          if (saved) toast(`「${saved.split(/[\\/]/).pop()}」に書き出しました`);
          break;
        }
        case 'undo': case 'redo':
          if (typing) document.execCommand(cmd);
          else if (cmd === 'undo') undo();
          else redo();
          break;
        case 'insertChart': insertChart(); break;
        case 'checks': commitAll(); toggleCheckPop(btnCheck); break;
        case 'help': togglePopover(helpPop, $('#btn-help')); break;
      }
    } catch (e) {
      toast(`操作できませんでした（${errorText(e)}）`);
    }
  }
  // ファイルのドロップ: CSV / TSV は新しいシートに読み込み、デスクトップ版では .masume のブックも開く
  document.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', async e => {
    const file = e.dataTransfer && e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    if (/\.masume$/i.test(file.name)) {
      const path = desktop && desktop.pathForFile(file);
      if (path) desktopCommand('open-path', await desktop.readBook(path).catch(() => ({ path, text: '' })));
      else toast('Masume のブックはデスクトップ版で開けます');
    } else if (/\.(csv|tsv|txt)$/i.test(file.name)) importCsv(file.name, await file.arrayBuffer());
    else toast('読み込めるのは CSV・TSV・テキストファイルです');
  });
  if (desktop) {
    try {
      const d = JSON.parse(localStorage.getItem(DOC_KEY) || 'null');
      if (d && (typeof d.path === 'string' || d.path === null)) { docPath = d.path; docDirty = !!d.dirty; }
    } catch (_) { /* 記録が読めなければ新しいブックとして扱う */ }
    desktop.onCommand((cmd, arg) => { desktopCommand(cmd, arg); });
  }

  /* ================= グローバル ================= */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openPop) {
      // グラフの設定を閉じたときは、そのグラフを選んだままにする
      const back = openPop.pop === chartPop && chartById(popChart) ? popChart : null;
      closePopovers();
      if (back) selectChart(back); else focusGrid();
      return;
    }
    if (document.activeElement === document.body && !e.isComposing) { focusGrid(); onGridKey(e); }
  });
  window.addEventListener('resize', () => { renderSelection(); closePopovers(); });

  /* ================= 起動 ================= */
  const initial = load() || sampleState();
  state.title = initial.title;
  state.sheets = initial.sheets;
  state.active = initial.active;
  state.sample = initial.sample;
  buildGrid();
  setTitle(state.title);
  $('#fn-list').innerHTML = Object.keys(FN).sort().map(n => `<code>${n}</code>`).join('');
  if (isMac) {
    document.querySelectorAll('[title]').forEach(el => { el.title = el.title.replace(/Ctrl\+/g, '⌘'); });
    document.querySelectorAll('kbd[data-mod]').forEach(k => { k.textContent = '⌘'; });
  }
  setSaveState(storageOK() ? 'idle' : 'off');
  syncDoc();
  restoreView();
  renderCells();
  renderSelection();
  renderTabs();
  renderChrome();
  focusGrid();
  // Web フォントが届いたら、文字の幅が変わるので選択枠とグラフを置き直す
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { renderSelection(); renderCharts(); });
})();
