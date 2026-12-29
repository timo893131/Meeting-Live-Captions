// Second look at finished captions, main-thread side: which words to take from which recognizer, and the worker queue.
// The first recognizer (local-asr.js) stays in charge: a review only improves a line that is already on screen, and is
// dropped as soon as this computer falls behind.
import {RATE} from './speech-chunker.js';

export const MAX_WAITING = 45;       // seconds of audio waiting for review; older lines are then left as they are
export const MAX_DROPPED = 6;        // lines left out in a row before the review is switched off
const LIVE_BACKLOG = 2;              // seconds the live recognizer may lag before reviews pause for it …
export const MAX_PAUSE = 30;         // … and how long that may last before the review is switched off
const LETTER = /[\p{L}\p{N}]/u;

/** Steps that turn a into b: [[aFrom, aTo, bFrom, bTo], …] for the parts that differ. */
function differences(a, b) {
  const rows = [Uint32Array.from({length: b.length + 1}, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = new Uint32Array(b.length + 1), above = rows[i - 1]; row[0] = i;
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(above[j] + 1, row[j - 1] + 1, above[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    rows.push(row);
  }
  const groups = []; let i = a.length, j = b.length, open = null;
  while (i || j) {
    if (i && j && a[i - 1] === b[j - 1] && rows[i][j] === rows[i - 1][j - 1]) { if (open) groups.push(open); open = null; i--; j--; continue; }
    open ||= [i, i, j, j];
    if (i && j && rows[i][j] === rows[i - 1][j - 1] + 1) { i--; j--; } else if (i && rows[i][j] === rows[i - 1][j] + 1) i--; else j--;
    open[0] = i; open[2] = j;
  }
  if (open) groups.push(open);
  return {groups: groups.reverse(), distance: rows[a.length][b.length]};
}
function termMarks(letters, terms) {
  const text = letters.join(''), marks = new Uint8Array(letters.length);
  for (const term of terms) for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) marks.fill(1, at, at + term.length);
  return marks;
}
/** Letters of a text, and what stands between them (between[i]: after letter i; before: ahead of the first). */
function split(text) {
  const letters = [], between = []; let before = '';
  for (const c of text) if (LETTER.test(c)) { letters.push(c); between.push(''); } else if (letters.length) between[between.length - 1] += c; else before += c;
  return {letters, between, before};
}
/**
 * One caption from two recognizers. The second one's words win, except where the first heard a church term that the
 * second did not, or where the second left out speech. Punctuation stays the first one's. No word lists of its own.
 */
export function fuseCaptions(first, second, terms) {
  const x = split(first), f = split(second).letters;
  if (!x.letters.length || !f.length) return first;
  const {groups, distance} = differences(x.letters, f);
  // Not the same sentence at all, e.g. the language model rambling over noise.
  if (distance > Math.max(4, 0.6 * Math.max(x.letters.length, f.length))) return first;
  const termX = termMarks(x.letters, terms), termF = termMarks(f, terms);
  let out = x.before, at = 0;
  const keep = to => { for (; at < to; at++) out += x.letters[at] + x.between[at]; };
  for (const [from, to, fFrom, fTo] of groups) {
    const heard = termX.subarray(from, to).includes(1) && !termF.subarray(fFrom, fTo).includes(1);
    if (heard || (fTo === fFrom && to - from >= 3)) { keep(to); continue; }
    if (to === from) {  // extra words: before the closing mark at the end of the line, otherwise after the mark
      const extra = f.slice(fFrom, fTo).join('');
      if (from < x.letters.length) { keep(from); out += extra; }
      else { keep(from - 1); out += x.letters[at] + extra + x.between[at]; at = from; }
      continue;
    }
    keep(from);
    const n = to - from, k = fTo - fFrom;
    if (!k) { const mark = x.between[to - 1]; if (mark && LETTER.test(out.at(-1) || '')) out += mark; at = to; continue; }
    let passed = from;
    for (let j = 1; j <= k; j++) {
      out += f[fFrom + j - 1];
      for (; passed < to && Math.ceil((passed - from + 1) * k / n) <= j; passed++) out += x.between[passed];
    }
    at = to;
  }
  keep(x.letters.length);
  return out;
}

export async function fetchReviewManifest() {
  try {
    const response = await fetch('/review/manifest.json', {cache: 'no-cache'});
    const manifest = response.ok ? await response.json() : null;
    return manifest?.version && Array.isArray(manifest.files) ? manifest : null;
  } catch { return null; }
}
/** Threads for the review: one core stays for the live recognizer and one for the page. 0: this computer is too small. */
export function reviewThreads(nav = navigator, isolated = globalThis.crossOriginIsolated) {
  const cores = nav.hardwareConcurrency || 0;
  return isolated && cores >= 4 && !(nav.deviceMemory < 8) ? Math.min(4, cores - 1) : 0;
}

/** onOff(reason) is called once when the review stops by itself. */
export function createReviewer(manifest, {threads, onOff, makeWorker = () => new Worker('/second-asr-worker.js', {type: 'module'})}) {
  let worker = null, ready = null, waiting = [], running = null, serial = 0, dropped = 0, off = false, pausedAt = 0, liveBacklog = () => 0, timer = null;
  const idle = [];
  const settle = () => { if (!running && !waiting.length) for (const resolve of idle.splice(0)) resolve(); };
  function stop(reason) {
    if (off) return;
    off = true; clearTimeout(timer); worker?.terminate(); worker = null; waiting = []; running = null; ready?.reject(new Error(reason)); settle(); onOff?.(reason);
  }
  function next() {
    clearTimeout(timer);
    if (off || running || !waiting.length) return settle();
    if (liveBacklog() > LIVE_BACKLOG) {  // the live captions come first
      pausedAt ||= Date.now();
      if (Date.now() - pausedAt > MAX_PAUSE * 1000) return stop('slow');
      timer = setTimeout(next, 500); return;
    }
    pausedAt = 0;
    running = waiting.shift();
    worker.postMessage({type: 'review', id: running.id, samples: running.samples, draft: running.draft}, [running.samples.buffer]);
  }
  return {
    /** Resolves when the model is loaded; progress(loaded, total) while downloading. */
    load(progress) {
      if (ready) return ready.promise;
      ready = Promise.withResolvers(); ready.promise.catch(() => {});
      worker = makeWorker();
      worker.onerror = event => { event.preventDefault?.(); stop('error'); };
      worker.onmessage = ({data}) => {
        if (off) return;
        if (data.type === 'progress') progress?.(data.loaded, data.total);
        else if (data.type === 'ready') { ready.resolve(); ready.done = true; next(); }
        else if (data.type === 'error') stop('error');
        else if (data.type === 'result' && data.id === running?.id) { const job = running; running = null; dropped = 0; if (data.text) job.done(data.text); next(); }
      };
      worker.postMessage({type: 'load', manifest, threads});
      return ready.promise;
    },
    /** done(text) with the second recognizer's (simplified) text; never called for a line that was left out. */
    add(samples, draft, done) {
      if (off || !ready?.done || samples.length < RATE / 2) return;
      waiting.push({id: ++serial, samples, draft, done, seconds: samples.length / RATE});
      while (waiting.length > 1 && waiting.reduce((sum, job) => sum + job.seconds, 0) > MAX_WAITING) { waiting.shift(); dropped++; }
      if (dropped >= MAX_DROPPED) return stop('slow');
      next();
    },
    watchLive(backlog) { liveBacklog = backlog; },
    get active() { return !off && ready?.done === true; },
    get waitingLines() { return waiting.length + (running ? 1 : 0); },
    get waitingSeconds() { return waiting.reduce((sum, job) => sum + job.seconds, 0) + (running?.seconds || 0); },
    /** Lines that are not wanted any more (captions discarded). */
    clear() { waiting = []; if (running) running.done = () => {}; settle(); },
    idle() { return new Promise(resolve => { idle.push(resolve); settle(); }); },
    close() { onOff = null; stop('closed'); }
  };
}
