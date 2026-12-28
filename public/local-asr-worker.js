// Speech recognition in the host's browser: X-ASR streaming model on sherpa-onnx (WebAssembly), in this worker.
// Audio never leaves the computer. Messages in:  load, audio, flush, cancel. Out: progress, ready, partial, final,
// ack, flushed, error. Built assets come from scripts/prepare-asr.mjs (see /asr/manifest.json).
'use strict';
const RATE = 16000, MAX_SECONDS = 15, CACHE_PREFIX = 'asr-';
let engine = null, recognizer = null, stream = null, session = 0, lastPartial = '', vocabulary = null, hotwordKey = null;

const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
async function openCache(version) {
  try {
    for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== CACHE_PREFIX + version) await caches.delete(name);
    return await caches.open(CACHE_PREFIX + version);
  } catch { return null; }  // private window or storage blocked: works, but downloads again next time
}
async function fetchPart(cache, url, part, onBytes) {
  const cached = await cache?.match(url).catch(() => null);
  if (cached) {
    const data = await cached.arrayBuffer();
    if (data.byteLength === part.bytes) { onBytes(part.bytes); return data; }
  }
  for (let attempt = 1; ; attempt++) {
    let got = 0;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = new Uint8Array(part.bytes), reader = response.body.getReader();
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (got + value.length > part.bytes) throw new Error('size');
        data.set(value, got); got += value.length; onBytes(value.length);
      }
      if (got !== part.bytes || hex(await crypto.subtle.digest('SHA-256', data)) !== part.sha256) throw new Error('checksum');
      try { await cache?.put(url, new Response(data)); } catch {}
      return data.buffer;
    } catch (error) {
      onBytes(-got);
      if (attempt === 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}
async function loadModelFiles(manifest) {
  const cache = await openCache(manifest.version), total = manifest.model.reduce((n, f) => n + f.bytes, 0);
  let loaded = 0, reported = -1;
  const onBytes = n => {
    loaded += n; const percent = Math.floor(loaded / total * 100);
    if (percent !== reported) { reported = percent; postMessage({type: 'progress', loaded, total}); }
  };
  for (const file of manifest.model) {
    engine.FS.writeFile('/' + file.name, new Uint8Array(0));
    engine.FS.truncate('/' + file.name, file.bytes);  // reserve once instead of growing part by part
    const handle = engine.FS.open('/' + file.name, 'r+');
    let at = 0;
    for (const part of file.parts) {
      const data = new Uint8Array(await fetchPart(cache, manifest.base + part.file, part, onBytes));
      engine.FS.write(handle, data, 0, data.length, at); at += data.length;
    }
    engine.FS.close(handle);
  }
}
async function load({manifest, hotwords, hotwordsScore}) {
  if (!engine) {
    importScripts(manifest.base + 'engine.js', manifest.base + 'sherpa-onnx-asr.js');
    // eslint-disable-next-line no-undef
    engine = await Module({locateFile: name => manifest.base + name, print() {}, printErr() {}});
  }
  const key = JSON.stringify([manifest.version, hotwords, hotwordsScore]);
  if (recognizer && key === hotwordKey) return;
  stream?.free(); recognizer?.free(); stream = recognizer = null;
  await loadModelFiles(manifest);
  vocabulary ||= new Set(engine.FS.readFile('/tokens.txt', {encoding: 'utf8'}).split('\n').map(line => line.slice(0, line.lastIndexOf(' '))));
  // A hotword with a character the model cannot write would make the whole list invalid.
  const usable = [...new Set(hotwords)].filter(word => word.length >= 2 && [...word].every(c => vocabulary.has('▁' + c)));
  engine.FS.writeFile('/hotwords.txt', usable.map(word => [...word].join(' ')).join('\n') + '\n');
  // eslint-disable-next-line no-undef
  recognizer = createOnlineRecognizer(engine, {
    modelConfig: {transducer: {encoder: '/encoder.onnx', decoder: '/decoder.onnx', joiner: '/joiner.onnx'}, tokens: '/tokens.txt',
      numThreads: 1, provider: 'cpu', debug: 0, modelingUnit: 'bpe', bpeVocab: '/bpe.vocab'},
    decodingMethod: usable.length ? 'modified_beam_search' : 'greedy_search', maxActivePaths: 4,
    ...(usable.length ? {hotwordsFile: '/hotwords.txt', hotwordsScore} : {}),
    enableEndpoint: 1, rule1MinTrailingSilence: 2, rule2MinTrailingSilence: 0.8, rule3MinUtteranceLength: MAX_SECONDS
  });
  if (!recognizer?.handle) throw new Error('recognizer');
  hotwordKey = key;
  for (const file of manifest.model) if (file.name !== 'tokens.txt') engine.FS.unlink('/' + file.name);  // now inside the recognizer
  stream = recognizer.createStream();
}
/** Seconds of computing per second of audio, measured on noise (the encoder's cost does not depend on the words). */
function speed() {
  const probe = recognizer.createStream(), noise = Float32Array.from({length: RATE}, () => (Math.random() - 0.5) * 0.02);
  const run = seconds => { for (let i = 0; i < seconds; i++) { probe.acceptWaveform(RATE, noise); while (recognizer.isReady(probe)) recognizer.decode(probe); } };
  run(2);  // warm-up
  const start = performance.now(); run(5);
  const factor = (performance.now() - start) / 5000;
  probe.free(); return factor;
}
function decode() {
  while (recognizer.isReady(stream)) recognizer.decode(stream);
}
// Without a pause the recognizer starts a new sentence after MAX_SECONDS, possibly mid-word: the caption then ends at
// the last punctuation mark and the rest opens the next caption.
let carried = '', sinceReset = 0;
// The sound of the caption in progress, kept only when finished captions get a second look (second-asr.js).
let keepAudio = false, sound = [], soundStart = 0;
const MARKS = '，。？！；,.?!;';
/**
 * Where the sound of a finished caption ends: the quietest spot after its last word, which is the one before the last
 * punctuation mark (carries) or simply the last. Words are recognized about a second after they were spoken, so the
 * buffer usually holds the beginning of the next caption already.
 */
function cutPoint(result, carries, pause) {
  const times = result.timestamps || [], tokens = result.tokens.map(token => token.trim());
  const mark = carries ? tokens.findLastIndex(token => token && MARKS.includes(token)) : tokens.length - 1;
  let before = mark; while (before >= 0 && (!tokens[before] || MARKS.includes(tokens[before]))) before--;
  if (before < 0 || times[before] === undefined) return Math.max(0, joined().length - 1.5 * RATE);  // no words: silence, or speech just beginning
  const from = result.start_time + times[before] + 0.05, to = Math.max(result.start_time + (times[mark + 1] ?? times[before] + (pause ? 0.5 : 0.3)) + 0.1, from + 0.3);
  const all = joined(), step = RATE / 100, width = RATE / 10; let best = null, least = Infinity;
  for (let at = Math.max(0, Math.round(from * RATE) - soundStart); at + width <= Math.min(all.length, to * RATE - soundStart); at += step) {
    let energy = 0; for (let i = at; i < at + width; i++) energy += all[i] * all[i];
    if (energy < least) { least = energy; best = at + width / 2; }
  }
  return best;
}
function joined() {
  if (sound.length > 1) {
    const all = new Float32Array(sound.reduce((n, part) => n + part.length, 0)); let at = 0;
    for (const part of sound) { all.set(part, at); at += part.length; }
    sound = [all];
  }
  return sound[0] || new Float32Array(0);
}
/** Takes the caption's sound out of the buffer; what follows the cut belongs to the next caption. */
function takeSound(cut) {
  const all = joined(), end = cut ?? all.length;
  sound = [all.slice(end)]; soundStart += end;
  return all.slice(0, end);
}
function report(final, last = false) {
  const result = recognizer.getResult(stream);
  let text = (carried + result.text).trim();
  if (final) {
    carried = '';
    const cut = Math.max(...[...MARKS].map(mark => text.lastIndexOf(mark))) + 1;
    if (sinceReset >= MAX_SECONDS * RATE && cut > 0 && text.length - cut <= 40) { carried = text.slice(cut); text = text.slice(0, cut); }
    const samples = keepAudio ? takeSound(last ? null : cutPoint(result, Boolean(carried), sinceReset < MAX_SECONDS * RATE)) : null;
    if (text) postMessage({type: 'final', session, text, samples}, samples ? [samples.buffer] : []);
    lastPartial = ''; sinceReset = 0; recognizer.reset(stream);
    if (carried) postMessage({type: 'partial', session, text: carried});
  }
  else if (text !== lastPartial) { lastPartial = text; postMessage({type: 'partial', session, text}); }
}
function restart(next) { stream?.free(); stream = recognizer.createStream(); lastPartial = carried = ''; sinceReset = 0; session = next; sound = []; soundStart = 0; }

let queue = Promise.resolve();
onmessage = ({data}) => {
  queue = queue.then(async () => {
    if (data.type === 'load') {
      await load(data); postMessage({type: 'ready', id: data.id, speed: speed()});
    } else if (data.type === 'begin') { restart(data.session); keepAudio = data.keepAudio === true; }
    else if (data.type === 'audio' && data.session === session && recognizer) {
      if (keepAudio) sound.push(data.samples);
      stream.acceptWaveform(RATE, data.samples); sinceReset += data.samples.length; decode();
      report(recognizer.isEndpoint(stream));
      postMessage({type: 'ack', session, samples: data.samples.length});
    } else if (data.type === 'flush' && data.session === session && recognizer) {
      stream.acceptWaveform(RATE, new Float32Array(RATE * 1.6)); decode(); sinceReset = 0; report(true, true);  // the model needs audio after the last word
      postMessage({type: 'flushed', session}); session = 0;
    } else if (data.type === 'cancel' && data.session === session && recognizer) restart(0);
  }).catch(error => postMessage({type: 'error', id: data.id, session, message: String(error?.message || error)}));
};
