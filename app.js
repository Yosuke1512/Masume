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
  // ブック = 複数のシート。各シートは { id, name, cells, colW } を持ち、表示中のシートの選択とスクロール位置も覚えておく
  const state = { title: '', sheets: [], active: 0, sample: false };
  const activeSheet = () => state.sheets[state.active];
  // 既存の処理は state.cells / state.colW で表示中のシートを扱う
  Object.defineProperty(state, 'cells', { get: () => activeSheet().cells });
  Object.defineProperty(state, 'colW', { get: () => activeSheet().colW });
  const findSheet = name => { const n = normName(name); return state.sheets.find(s => normName(s.name) === n); };
  const newSheetId = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const makeSheet = (name, cells = {}, colW = Array(COLS).fill(DEFAULT_W)) => ({ id: newSheetId(), name, cells, colW });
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
    const colW = Array(COLS).fill(DEFAULT_W);
    colW[0] = 132; colW[4] = 112; colW[6] = 84;
    const ledger = makeSheet('家計簿', cells, colW);
    ledger.sel = { ar: 3, ac: 4, fr: 3, fc: 4 };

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
  // meta.title / meta.sheets（シートの並び・名前・表示中のシートの前後）も1つの履歴としてまとめて記録する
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
    afterChange();
    return true;
  }
  function afterChange() {
    state.sample = false;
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
    if (meta.sheets) restoreSheets(dir < 0 ? meta.sheets.before : meta.sheets.after);
    else if (entry.recs.length) {
      // 別のシートのセルを戻すときは、そのシートを表示して変化が見えるようにする
      const i = state.sheets.indexOf(entry.recs[0].sheet);
      if (i >= 0) state.active = i;
    }
    if (activeSheet() !== prev) { stashView(prev); restoreView(); }
    if (!meta.sheets) selectRecs(entry.recs.filter(r => r.sheet === activeSheet()));
    afterChange();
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
    const m = /^\s*([A-Z]+\d+)(?::([A-Z]+\d+))?\s*$/.exec(toHalf(nameBox.value).toUpperCase());
    const p = m && parseKey(m[1]), q = m && (m[2] ? parseKey(m[2]) : p);
    if (p && q && inBounds(p.r, p.c) && inBounds(q.r, q.c)) {
      sel = { ar: p.r, ac: p.c, fr: q.r, fc: q.c };
      focusGrid();
      ensureVisible(q.r, q.c);
      ensureVisible(p.r, p.c);
      renderSelection();
    } else toast(`「${nameBox.value}」は移動できません。B4 や A1:C10 の形で、Z100 までの番地を入力してください`);
  });
  nameBox.addEventListener('blur', () => renderSelection());

  titleInput.addEventListener('input', () => { state.title = titleInput.value; scheduleSave(); });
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
    const r = anchor.getBoundingClientRect();
    const left = clamp(r.left, 16, window.innerWidth - pop.offsetWidth - 16);
    pop.style.left = left + 'px';
    // 画面の下端に近いボタン（シートのタブなど）では上に開く
    const h = pop.offsetHeight, below = r.bottom + 6, above = r.top - 6 - h;
    pop.style.top = (below + h > window.innerHeight - 8 && above > 8 ? above : below) + 'px';
    openPop = { pop, anchor };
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
  function changeSheets(mutate, { changes = [], title } = {}) {
    commitAll();
    closePopovers();
    const prev = activeSheet(), before = sheetsSnapshot();
    mutate();
    const after = sheetsSnapshot();
    if (activeSheet() !== prev) { stashView(prev); restoreView(); }
    const meta = { sheets: { before, after } };
    if (title !== undefined && title !== state.title) meta.title = { before: state.title, after: title };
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
      const copy = makeSheet(uniqueSheetName(src.name), clone(src.cells), src.colW.slice());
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
  // 成功したら ''、できなかったら理由を返す。名前を変えたシートを参照している数式も書き換える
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
    changeSheets(() => { sheet.name = name; }, { changes });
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

  /* ================= ブック・CSV ================= */
  $('#btn-new').addEventListener('click', () => {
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
    try {
      const buf = await file.arrayBuffer();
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
      const base = file.name.replace(/\.[^.]+$/, '').replace(/['!\[\]*?/\\:]/g, '_').trim().slice(0, MAX_SHEET_NAME) || 'CSV';
      const sheet = makeSheet(uniqueSheetName(base), cells);
      changeSheets(() => {
        state.sheets.splice(state.active + 1, 0, sheet);
        state.active += 1;
      });
      focusGrid();
      const note = tooBig ? `（${ROWS}行 × ${COLS}列を超えた部分は省略）` : '';
      toast(`${file.name} を「${sheet.name}」シートに読み込みました${note}`, { label: '元に戻す', run: undo });
    } catch (_) {
      toast('ファイルを読み込めませんでした。CSV か TSV のテキストファイルか確認してください');
    }
  });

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
    saveStatus.dataset.state = s;
    saveText.textContent = { idle: '自動保存', saving: '保存中…', saved: '保存済み', off: '保存できません' }[s];
    saveStatus.title = s === 'off' ? 'この環境ではブラウザに保存できないため、ページを閉じると内容は消えます' : '編集内容はこのブラウザに自動で保存されます';
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    setSaveState('saving');
    saveTimer = setTimeout(save, 400);
  }
  function save() {
    clearTimeout(saveTimer);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        title: state.title,
        active: state.active,
        sample: state.sample,
        sheets: state.sheets.map(s => ({ id: s.id, name: s.name, cells: s.cells, colW: s.colW })),
      }));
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
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (d && Array.isArray(d.sheets) && d.sheets.length) {
          const sheets = [];
          for (const s of d.sheets) {
            if (!s || typeof s !== 'object') continue;
            const sheet = makeSheet('', readCells(s.cells), readColW(s.colW));
            if (typeof s.id === 'string' && /^[\w-]{1,40}$/.test(s.id) && !sheets.some(x => x.id === s.id)) sheet.id = s.id;
            const name = typeof s.name === 'string' ? s.name.trim().slice(0, MAX_SHEET_NAME) : '';
            const ok = name && !/['!\[\]*?/\\:]/.test(name) && !sheets.some(x => normName(x.name) === normName(name));
            sheet.name = ok ? name : '';
            sheets.push(sheet);
          }
          // 名前が壊れていたシートには、空いている「シートN」を付け直す
          for (const sheet of sheets.filter(s => !s.name)) {
            let n = 1;
            while (sheets.some(x => normName(x.name) === normName(`シート${n}`))) n++;
            sheet.name = `シート${n}`;
          }
          if (sheets.length) {
            return {
              title: typeof d.title === 'string' && d.title ? d.title : '無題のブック',
              sheets,
              active: clamp(Number.isInteger(d.active) ? d.active : 0, 0, sheets.length - 1),
              sample: !!d.sample,
            };
          }
        }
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
  window.addEventListener('pagehide', () => { if (saveStatus.dataset.state === 'saving') save(); });

  /* ================= グローバル ================= */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openPop) { closePopovers(); focusGrid(); return; }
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
  restoreView();
  renderCells();
  renderSelection();
  renderTabs();
  renderChrome();
  focusGrid();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => renderSelection());
})();
