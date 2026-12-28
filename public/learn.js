// Learning from the host's own fixes: the host rewrites a finished caption, and the words that changed become
// "heard=correct" lines of the glossary box, so the same mishearing is corrected by itself from then on.
import {correctText} from '../glossary.js';
import {phoneticCorrect} from './phonetic.js';
import {OTHER_SPELLINGS} from './always-corrected.js';

const SPELLINGS = Object.entries(OTHER_SPELLINGS);
const MAX_CHARS = 400, MAX_WORD = 12;

/** Every correction a caption goes through (app.js and scripts/apply-corrections.mjs). */
export function correctCaptionText(text, {glossary, terms, options = {}, phonetic = true}) {
  const exact = correctText(text, glossary);
  if (!phonetic) return {text: exact, changes: []};
  const result = phoneticCorrect(correctText(exact, SPELLINGS), terms, options);
  // The host fixes what the screen showed, which may itself come from the steps above: check the pairs once more.
  return result.text !== exact ? {...result, text: correctText(result.text, glossary)} : result;
}

/** Correct words of the glossary pairs also count as terms: built-in ones may match near sounds too (like an
 *  outline's), other names match the same sound. Everyday words are left out. */
export function learnedOptions(glossary, {known, common = new Set(), nearSkip = []}) {
  const targets = [...new Set(glossary.filter(([from, to]) => from !== to).map(pair => pair[1]))].filter(word => !common.has(word));
  const builtin = new Set(known), skip = new Set(nearSkip);
  return {terms: targets.filter(word => !builtin.has(word) && Array.from(word).length >= 2),
    nearTerms: targets.filter(word => builtin.has(word) && !skip.has(word))};
}

// Changed stretches [{a, b, c, d}]: before[a..b) became after[c..d).
function changedParts(before, after) {
  const n = before.length, m = after.length, width = m + 1, lcs = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lcs[i * width + j] = before[i] === after[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
  }
  const parts = [];
  let i = 0, j = 0, open = null;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) { open = null; i++; j++; continue; }
    if (!open) parts.push(open = {a: i, b: i, c: j, d: j});
    if (j >= m || (i < n && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) open.b = ++i; else open.d = ++j;
  }
  return parts;
}

function wordRanges(text) {
  if (typeof Intl.Segmenter !== 'function') return [];
  const ranges = []; let at = 0;
  for (const {segment} of new Intl.Segmenter('zh-Hant', {granularity: 'word'}).segment(text)) {
    const size = Array.from(segment).length; ranges.push([at, at + size]); at += size;
  }
  return ranges;
}

/**
 * Words the host corrected: [{from, to, risky}]. A changed character is widened to the known term or the word around
 * it (諾→挪 becomes 諾亞=挪亞); fillers that were only added or removed, and rewritten sentences, teach nothing.
 * risky: the heard text is itself an everyday word or a known term, so replacing it everywhere could do harm.
 */
export function learnFromEdit(before, after, {terms = [], common = new Set()} = {}) {
  const old = Array.from(before.trim()), now = Array.from(after.trim());
  if (!old.length || !now.length || old.length > MAX_CHARS || now.length > MAX_CHARS) return [];
  const parts = changedParts(old, now);
  const changed = parts.reduce((sum, p) => sum + Math.max(p.b - p.a, p.d - p.c), 0);
  if (!parts.length || (changed > 8 && changed > now.length * 0.6)) return [];
  const known = [...new Set(terms)].map(term => Array.from(term)).filter(term => term.length >= 2);
  const at = now.join('');
  const spans = [];
  if (at.length === now.length) for (const term of known) {  // no surrogate pairs: string and char indexes agree
    const word = term.join('');
    for (let k = at.indexOf(word); k !== -1; k = at.indexOf(word, k + 1)) spans.push([k, k + term.length]);
  }
  const words = wordRanges(at);
  const touches = (p, [s, e]) => p.c < e && p.d > s || p.c === p.d && p.c > s && p.c < e;
  // Move the edges of a changed stretch out over unchanged characters, swallowing other changes on the way.
  const widen = (p, [s, e]) => {
    let grown = {...p};
    for (;;) {
      const left = parts.findLast(q => q.d <= grown.c && q !== p && !(q.a >= grown.a && q.b <= grown.b));
      const right = parts.find(q => q.c >= grown.d && !(q.a >= grown.a && q.b <= grown.b));
      if (grown.c > s) {
        const edge = left ? left.d : 0;
        if (grown.c === edge && left) grown = {...grown, a: left.a, c: left.c};
        else { const step = grown.c - Math.max(s, edge); grown = {...grown, a: grown.a - step, c: grown.c - step}; }
      } else if (grown.d < e) {
        const edge = right ? right.c : now.length;
        if (grown.d === edge && right) grown = {...grown, b: right.b, d: right.d};
        else { const step = Math.min(e, edge) - grown.d; grown = {...grown, b: grown.b + step, d: grown.d + step}; }
      } else return grown;
    }
  };
  const found = new Map();
  for (const part of parts) {
    const term = spans.filter(span => touches(part, span)).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
    let p = part;
    if (term) p = widen(p, term);
    else {
      if (p.a === p.b || p.c === p.d) continue;
      if (p.b - p.a < 2 || p.d - p.c < 2) for (const word of words.filter(range => touches(part, range))) p = widen(p, word);
      if (p.b - p.a < 2 || p.d - p.c < 2) p = widen(p, p.d < now.length ? [p.c, p.d + 1] : [Math.max(0, p.c - 1), p.d]);
    }
    const from = old.slice(p.a, p.b).join(''), to = now.slice(p.c, p.d).join('');
    if (from === to || !/^[\p{L}\p{N}]+$/u.test(from) || !/^[\p{L}\p{N}]+$/u.test(to)) continue;
    if (p.b - p.a > MAX_WORD || p.d - p.c > MAX_WORD || found.has(from)) continue;
    found.set(from, {from, to, risky: p.b - p.a < 2 || common.has(from) || terms.includes(from)});
  }
  return [...found.values()];
}

/** The glossary box with the learned pairs added. A fix that undoes an earlier pair removes that pair. */
export function addLearned(value, pairs) {
  let lines = value.split('\n').filter(line => line.trim());
  for (const {from, to} of pairs) {
    const read = line => { const parts = line.split('='); return parts.length === 2 ? parts.map(part => part.trim()) : null; };
    const undone = lines.some(line => { const pair = read(line); return pair && pair[0] === to && pair[1] === from; });
    lines = lines.flatMap(line => {
      const pair = read(line);
      if (!pair) return [line];
      if (pair[0] === from || (undone && pair[0] === to)) return [];
      return [pair[1] === from ? `${pair[0]}=${to}` : line];
    }).filter(line => { const pair = read(line); return !pair || pair[0] !== pair[1] || !undone; });
    if (!undone) lines.push(`${from}=${to}`);
  }
  return lines.join('\n');
}
