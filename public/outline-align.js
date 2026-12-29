// When the speaker reads or repeats a phrase of this meeting's outline, write it as the outline does
// (享受神一切的瑣事 → 所是, 為著自己定職 → 定旨). The outline's words are often everyday-sounding, so a lone word is not
// enough evidence: the caption must follow the outline by sound for several characters in a row, most of them already
// identical. No word lists: it only knows the outline the host pasted.
import {soundKeys} from './phonetic.js';

export const MIN_RUN = 5;       // chars in a row that sound like the outline
export const MIN_SAME = 0.6;    // of those, already the same char
const GRAM = 3;

/** Outline lines (title and points) → phrases with sound keys, indexed by their first GRAM keys. */
export function preparePhrases(lines) {
  const phrases = [], index = new Map();
  for (const line of new Set(lines)) {
    const chars = Array.from(line), found = soundKeys(line);
    // A clause starts or ends where the outline has punctuation (or the line does).
    const keys = found.map(({index: at, key}, i) => ({char: chars[at], key,
      starts: i === 0 || found[i - 1].index !== at - 1, ends: i === found.length - 1 || found[i + 1].index !== at + 1}));
    for (let i = 0; i + GRAM <= keys.length; i++) {
      const gram = keys.slice(i, i + GRAM).map(k => k.key).join(' ');
      if (!index.has(gram)) index.set(gram, []);
      index.get(gram).push([phrases.length, i]);
    }
    phrases.push(keys);
  }
  return {phrases, index};
}

/** Returns the caption with its outline phrases written as in the outline; unchanged when nothing fits. */
export function alignOutline(text, prepared, {minRun = MIN_RUN, minSame = MIN_SAME} = {}) {
  if (!text || !prepared?.phrases.length) return text;
  const chars = Array.from(text), heard = soundKeys(text), out = [...chars], runs = [];
  for (let i = 0; i + GRAM <= heard.length; i++) {
    for (const [p, j] of prepared.index.get(heard.slice(i, i + GRAM).map(k => k.key).join(' ')) || []) {
      const phrase = prepared.phrases[p];
      const differs = k => chars[heard[i + k].index] !== phrase[j + k].char;
      if (i && j && heard[i - 1].key === phrase[j - 1].key) continue;  // part of a longer run already found
      let n = GRAM;
      while (i + n < heard.length && j + n < phrase.length && heard[i + n].key === phrase[j + n].key) n++;
      let same = 0, from = 0, to = n;
      for (let k = 0; k < n; k++) same += !differs(k);
      if (n < minRun || same / n < minSame) continue;
      // A different char at the edge has the outline on one side only (開始呼求 is not 以挪士呼求): keep the caption's,
      // unless the outline's clause itself starts or ends there.
      if (!phrase[j].starts) while (from < to && differs(from)) from++;
      if (!phrase[j + n - 1].ends) while (to > from && differs(to - 1)) to--;
      runs.push({i: i + from, j: j + from, n: to - from, same, phrase});
    }
  }
  // The longest run decides; an equally long one with more identical chars first.
  const taken = new Set();
  for (const run of runs.sort((a, b) => b.n - a.n || b.same - a.same)) {
    for (let k = 0; k < run.n; k++) {
      if (taken.has(run.i + k)) continue;
      taken.add(run.i + k); out[heard[run.i + k].index] = run.phrase[run.j + k].char;
    }
  }
  return out.join('');
}
