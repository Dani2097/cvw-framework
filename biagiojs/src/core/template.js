/**
 * biagiojs — compilatore di template dinamici per la sintassi `.biagio`.
 *
 * Trasforma il markup di un `<template>` in una render-function `(scope) => string`,
 * così l'HTML resta HTML (evidenziato, in un file vero) e non una stringa JS con
 * `.map().join('')` ed `esc()` scritti a mano.
 *
 * Primitive supportate:
 *   - `{expr}`                interpolazione, auto-escaped (XSS-safe).
 *   - `{@raw expr}`           interpolazione NON escapata (solo HTML fidato).
 *   - `:if="cond"`            l'elemento è reso solo se `cond` è truthy.
 *   - `:each="x in lista"`    l'elemento è ripetuto per ogni item (anche `(x, i) in lista`).
 *   - `<include src="./p.biagio" prop="{expr}" />`  inserisce un partial con props.
 *   - `{{t:key}}`             lasciato intatto: lo risolve l'i18n a valle.
 *
 * Compilazione a build-time in una funzione (stile Vue/Svelte): gli span statici
 * del sorgente restano verbatim, si interpola solo il dinamico → output byte-identico
 * per i template statici. Le espressioni sono valutate con `with(scope)` (il corpo di
 * `new Function` non è strict), quindi `{c.title}` accede direttamente a `scope.c`.
 *
 * Gli `<include>` sono risolti a compile-time da `opts.resolve(src)`, che ritorna la
 * render-function del partial (fornita dal chiamante, che gestisce disco e ricorsione).
 */
import { escapeHtml } from './html.js';

const J = JSON.stringify;

/** Elementi HTML void: nessun tag di chiusura. */
const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Indice del `>` che chiude il tag iniziato a `from`, ignorando i `>` tra virgolette. */
function findTagEnd(src, from) {
  let quote = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '>') return i;
  }
  return -1;
}

/**
 * Indice della `}` che chiude un'interpolazione iniziata dopo `{` (posizione `from`),
 * rispettando graffe annidate e stringhe (', ", `). -1 se non chiusa.
 */
function findInterpEnd(src, from) {
  let depth = 1;
  let quote = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * Converte un frammento di testo (o di tag) in un'espressione JS che lo ricostruisce,
 * interpolando `{expr}` e `{@raw expr}`. `{{...}}` (i18n) resta letterale.
 * `raw=true`: le interpolazioni non sono escapate (per valori di prop, non HTML).
 */
function interpolate(text, raw = false) {
  const wrap = raw ? '__raw' : '__esc';
  const parts = [];
  let i = 0;
  let litStart = 0;
  const pushLit = (end) => { if (end > litStart) parts.push(J(text.slice(litStart, end))); };

  while (i < text.length) {
    if (text[i] === '{') {
      if (text[i + 1] === '{') { i += 2; continue; }   // {{ i18n }} → letterale
      const end = findInterpEnd(text, i + 1);
      if (end < 0) { i++; continue; }                  // graffa spaiata → letterale
      pushLit(i);
      const expr = text.slice(i + 1, end).trim();
      if (/^@raw\b/.test(expr)) parts.push(`__raw(${expr.replace(/^@raw\b/, '').trim()})`);
      else parts.push(`${wrap}(${expr})`);
      i = end + 1;
      litStart = i;
      continue;
    }
    i++;
  }
  pushLit(text.length);
  return parts.length ? parts.join('+') : '""';
}

/** Rimuove un attributo direttiva (`:if`, `:each`) dal tag e ne ritorna il valore. */
function pluckDirective(openTag, name) {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(openTag);
  if (!m) return { openTag, value: null };
  const value = m[1] !== undefined ? m[1] : m[2];
  return { openTag: openTag.slice(0, m.index) + openTag.slice(m.index + m[0].length), value };
}

/** Interpreta `x in lista` / `(x, i) in lista` di un `:each`. */
function parseEach(expr) {
  const m = /^\s*\(?\s*([\w$]+)\s*(?:,\s*([\w$]+)\s*)?\)?\s+in\s+([\s\S]+)$/.exec(expr);
  if (!m) throw new Error(`[biagio template] :each non valido: "${expr}"`);
  return { item: m[1], index: m[2] || '$index', list: m[3].trim() };
}

/** Codice JS per il valore di un attributo di `<include>` (prop del partial). */
function attrValueCode(v) {
  if (v === undefined) return 'true';                 // prop booleana
  const t = v.trim();
  if (t.startsWith('{') && findInterpEnd(t, 1) === t.length - 1) {
    return `(${t.slice(1, -1).trim()})`;              // {expr} pieno → valore grezzo (oggetti, numeri…)
  }
  return interpolate(v, true);                        // stringa interpolata (non escapata)
}

/** Indice del `</tag>` che bilancia l'apertura, saltando annidati/commenti/virgolette. */
function findMatchingClose(src, from, tag) {
  const lc = tag.toLowerCase();
  let depth = 1;
  let i = from;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) return -1;
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    const mm = /^<\/?([a-zA-Z][\w-]*)/.exec(src.slice(lt));
    if (!mm) { i = lt + 1; continue; }
    const te = findTagEnd(src, lt + 1);
    if (te < 0) return -1;
    if (mm[1].toLowerCase() === lc) {
      if (src[lt + 1] === '/') { depth--; if (depth === 0) return lt; }
      else {
        const selfC = /\/\s*>$/.test(src.slice(lt, te + 1)) || VOID.has(lc);
        if (!selfC) depth++;
      }
    }
    i = te + 1;
  }
  return -1;
}

/** Codegen di un `<include src=… prop=…/>`: registra il partial e ne genera la chiamata. */
function genInclude(openRaw, ctx) {
  if (!ctx || typeof ctx.resolve !== 'function') {
    throw new Error('[biagio template] <include> richiede un resolver (contesto file mancante)');
  }
  const inner = openRaw.replace(/^<include\s*/i, '').replace(/\/?>$/, '');
  const attrs = {};
  for (const m of inner.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];   // undefined = prop booleana
  }
  const src = attrs.src;
  if (!src) throw new Error('[biagio template] <include> senza attributo src');
  delete attrs.src;

  const id = ctx.nextId();
  ctx.partials[id] = ctx.resolve(src);
  const props = Object.entries(attrs).map(([k, v]) => `${J(k)}:${attrValueCode(v)}`).join(',');
  return `__partials[${J(id)}]({${props}})`;
}

/** Codegen di un elemento (con eventuali `:if`/`:each`) in un'espressione JS. */
function genElement(openRaw, tag, innerCode, closeRaw) {
  let open = openRaw;
  const each = pluckDirective(open, ':each'); open = each.openTag;
  const cond = pluckDirective(open, ':if');  open = cond.openTag;

  const openCode = interpolate(open);
  let code = `(${openCode})+(${innerCode})+${J(closeRaw)}`;

  if (cond.value !== null) code = `((${cond.value})?(${code}):"")`;
  if (each.value !== null) {
    const { item, index, list } = parseEach(each.value);
    code = `__list(${list}).map(function(${item},${index}){return (${code});}).join("")`;
  }
  return code;
}

/** Codegen di un intervallo di sorgente template in un'espressione JS (concatenazione). */
function genRange(src, ctx) {
  const parts = [];
  let i = 0;
  let litStart = 0;
  const flushLit = (end) => { if (end > litStart) parts.push(interpolate(src.slice(litStart, end))); };

  while (i < src.length) {
    if (src[i] === '<') {
      if (src.startsWith('<!--', i)) {           // commento → verbatim
        const e = src.indexOf('-->', i + 4);
        i = e < 0 ? src.length : e + 3;
        continue;
      }
      const m = /^<\/?([a-zA-Z][\w-]*)/.exec(src.slice(i));
      if (!m || src[i + 1] === '/') { i++; continue; }   // non-tag o chiusura spaia → letterale
      const tagEnd = findTagEnd(src, i + 1);
      if (tagEnd < 0) { i++; continue; }

      const tag = m[1];
      if (tag.toLowerCase() === 'include') {     // partial: inserito, mai un elemento reale
        flushLit(i);
        parts.push(genInclude(src.slice(i, tagEnd + 1), ctx));
        i = tagEnd + 1;
        litStart = i;
        continue;
      }

      const openRaw = src.slice(i, tagEnd + 1);
      const selfClose = /\/\s*>$/.test(openRaw) || VOID.has(tag.toLowerCase());
      flushLit(i);

      let innerCode = '""';
      let closeRaw = '';
      let afterIdx;
      if (selfClose) {
        afterIdx = tagEnd + 1;
      } else {
        const closeIdx = findMatchingClose(src, tagEnd + 1, tag);
        if (closeIdx < 0) {
          innerCode = genRange(src.slice(tagEnd + 1), ctx);
          afterIdx = src.length;
        } else {
          innerCode = genRange(src.slice(tagEnd + 1, closeIdx), ctx);
          const closeEnd = src.indexOf('>', closeIdx);
          closeRaw = src.slice(closeIdx, closeEnd + 1);
          afterIdx = closeEnd + 1;
        }
      }
      parts.push(genElement(openRaw, tag, innerCode, closeRaw));
      i = afterIdx;
      litStart = i;
      continue;
    }
    i++;
  }
  flushLit(src.length);
  return parts.length ? parts.join('+') : '""';
}

const toList = (v) => (Array.isArray(v) ? v : v == null || v === false ? [] : [v]);
const rawStr = (v) => (v == null || v === false ? '' : String(v));

/**
 * Compila un template `.biagio` in `(scope?) => string`.
 * Output trimmato e byte-identico all'originale per i template statici.
 *
 * @param {string} templateHtml
 * @param {{ resolve?: (src: string) => ((scope?: object) => string) }} [opts]
 *        `resolve(src)` ritorna la render-function di un partial `<include>`.
 */
export function compileTemplate(templateHtml, { resolve } = {}) {
  const partials = {};
  let seq = 0;
  const ctx = { resolve, partials, nextId: () => 'p' + (seq++) };

  const body = `with(__scope){return (${genRange(templateHtml, ctx)});}`;
  let fn;
  try {
    fn = new Function('__scope', '__esc', '__raw', '__list', '__partials', body);
  } catch (e) {
    throw new Error(`[biagio template] compilazione fallita: ${e.message}`);
  }
  return (scope = {}) => String(fn(scope, escapeHtml, rawStr, toList, partials)).trim();
}
