// Main-thread side of the in-browser recognizer (local-asr-worker.js): loading, hotwords, sessions and text clean-up.
import {RATE} from './speech-chunker.js';

export const HOTWORDS_SCORE = 2;
export const TOO_SLOW = 0.7;        // computing time per second of audio measured after loading
export const MAX_BACKLOG = 10;      // seconds of audio waiting: this computer cannot keep up

/** Model output → caption text: no spaces around Chinese or punctuation, none left before the first word. */
export function tidyText(text) {
  return text.replace(/\s+/g, ' ').replace(/ ?([^\x00-\x7F]) ?/g, '$1').replace(/^[\s，。、？！,.?!;；:：]+/, '').trim();
}
/** Terms for the recognizer, simplified (its vocabulary) and Chinese only; host's own and outline terms come first. */
export function hotwordList(terms, toSimplified, limit = 800) {
  const words = terms.map(term => toSimplified(term)).filter(term => /^\p{Script=Han}{2,10}$/u.test(term));
  return [...new Set(words)].slice(0, limit);
}
/** Phones and tablets: background limits, heat and memory make hours of local recognition unreliable. */
export function isHandheld(nav = navigator) {
  if (typeof nav.userAgentData?.mobile === 'boolean' && nav.userAgentData.mobile) return true;
  return /Android|iPhone|iPad|iPod/i.test(nav.userAgent || '') || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}
export async function fetchManifest() {
  try {
    const response = await fetch('/asr/manifest.json', {cache: 'no-cache'});
    const manifest = response.ok ? await response.json() : null;
    return manifest?.version && Array.isArray(manifest.model) ? manifest : null;
  } catch { return null; }
}

export function createLocalAsr(manifest) {
  let worker = null, converters = null, loads = 0, nextSession = 0, speed = null, onProgress = null;
  const waiting = new Map(), sessions = new Map();  // a stopped session stays until its last words have arrived
  function lose(reason) {
    worker?.terminate(); worker = null; speed = null;
    for (const {reject} of waiting.values()) reject(new Error(reason)); waiting.clear();
    const open = [...sessions.values()]; sessions.clear();
    for (const session of open) { session.finished(); session.onError?.(reason); }
  }
  function start() {
    worker = new Worker('/local-asr-worker.js');
    worker.onerror = event => { event.preventDefault(); lose(event.message || 'worker'); };
    worker.onmessage = ({data}) => {
      if (data.type === 'progress') return onProgress?.(data.loaded, data.total);
      if (data.type === 'ready') { speed = data.speed; waiting.get(data.id)?.resolve(speed); waiting.delete(data.id); return; }
      if (data.type === 'error') return lose(data.message);
      const current = sessions.get(data.session);
      if (!current) return;
      if (data.type === 'ack') current.pending -= data.samples;
      else if (data.type === 'partial') current.onPartial?.(converters.traditional(tidyText(data.text)));
      else if (data.type === 'final') { const text = converters.traditional(tidyText(data.text)); if (text) current.onFinal?.(text, data.samples || null); }
      else if (data.type === 'flushed') { sessions.delete(current.id); current.finished(); }
    };
  }
  async function load(terms, progress) {
    onProgress = progress;
    if (!converters) {
      const [toTraditional, toSimplified] = await Promise.all([import(manifest.base + 'cn2t.js'), import(manifest.base + 't2cn.js')]);
      const toTaiwan = toTraditional.Converter({from: 'cn', to: 'tw'});
      // 海里 is also a unit of distance, so the converter leaves it; without a number before it, it means "in the sea".
      converters = {traditional: text => toTaiwan(text).replace(/(?<![\d一二三四五六七八九十百千萬兩幾])海里/g, '海裡'), simplified: toSimplified.Converter({from: 'tw', to: 'cn'})};
    }
    if (!worker) start();
    const id = ++loads;
    return new Promise((resolve, reject) => {
      waiting.set(id, {resolve, reject});
      worker.postMessage({type: 'load', id, manifest, hotwords: hotwordList(terms, converters.simplified), hotwordsScore: HOTWORDS_SCORE});
    });
  }
  /** One listening session. With keepAudio, onFinal(text, samples) also gets the caption's sound. push(16 kHz samples); finish() returns after the last words; cancel() drops them. */
  function begin({onPartial, onFinal, onError, keepAudio = false}) {
    const session = {id: ++nextSession, pending: 0, onPartial, onFinal, onError, finished() {}};
    sessions.set(session.id, session); worker.postMessage({type: 'begin', session: session.id, keepAudio});
    return {
      push(samples) { if (!sessions.has(session.id)) return; session.pending += samples.length; worker.postMessage({type: 'audio', session: session.id, samples}); },
      get backlog() { return session.pending / RATE; },
      finish() {
        if (!sessions.has(session.id)) return Promise.resolve();
        return new Promise(resolve => { session.finished = resolve; worker.postMessage({type: 'flush', session: session.id}); });
      },
      cancel() { if (!sessions.delete(session.id)) return; session.finished(); worker?.postMessage({type: 'cancel', session: session.id}); }
    };
  }
  return {load, begin, traditional: text => converters.traditional(tidyText(text)), simplified: text => converters.simplified(text), get speed() { return speed; }, close() { lose('closed'); }};
}
