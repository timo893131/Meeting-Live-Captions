// Worker for the second look at finished captions (second-asr.js). Audio never leaves the computer.
// Messages in: load, review. Out: progress, ready, result, error. Files come from scripts/prepare-review.mjs.
import {createSecondLook, createTokenizer} from '/second-asr.js';

const CACHE_PREFIX = 'review-';
let look = null;
const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
async function openCache(version) {
  try {
    for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== CACHE_PREFIX + version) await caches.delete(name);
    return await caches.open(CACHE_PREFIX + version);
  } catch { return null; }  // private window or storage blocked: works, but downloads again next time
}
async function fetchPart(cache, url, part) {
  const cached = await cache?.match(url).catch(() => null);
  if (cached) { const data = await cached.arrayBuffer(); if (data.byteLength === part.bytes) return data; }
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.arrayBuffer();
      if (data.byteLength !== part.bytes || hex(await crypto.subtle.digest('SHA-256', data)) !== part.sha256) throw new Error('checksum');
      try { await cache?.put(url, new Response(data)); } catch {}
      return data;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}
async function load({manifest, threads}) {
  const cache = await openCache(manifest.version), total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
  let loaded = 0;
  const file = async name => {
    const entry = manifest.files.find(item => item.name === name), data = new Uint8Array(entry.bytes); let at = 0;
    for (const part of entry.parts) {
      data.set(new Uint8Array(await fetchPart(cache, manifest.base + part.file, part)), at); at += part.bytes; loaded += part.bytes;
      postMessage({type: 'progress', loaded, total});
    }
    return data;
  };
  const base = new URL(manifest.base, location.origin).href;
  const ort = await import(base + 'ort.wasm.min.mjs');
  ort.env.wasm.numThreads = threads; ort.env.wasm.wasmPaths = base;
  const session = async data => ort.InferenceSession.create(data, {executionProviders: ['wasm'], graphOptimizationLevel: 'all'});
  const json = async name => JSON.parse(new TextDecoder().decode(await file(name)));
  // One after the other, so that only one model file at a time is held twice.
  const body = await session(await file('body.onnx')), encoder = await session(await file('encoder.onnx'));
  const headFile = await file('head.onnx'), head = await session(headFile), {weights, scales} = manifest.table;
  const table = {  // the output layer's weights are also the word embeddings
    weights: new Int8Array(headFile.buffer, weights.offset, weights.bytes),
    scales: new Float32Array(headFile.slice(scales.offset, scales.offset + scales.bytes).buffer)
  };
  look = createSecondLook({ort, encoder, body, head, table, tokenizer: createTokenizer(await json('vocab.json'), await json('merges.json'))});
  await look.run(new Float32Array(16000), '');  // warm-up
}
let queue = Promise.resolve();
onmessage = ({data}) => {
  queue = queue.then(async () => {
    if (data.type === 'load') { await load(data); postMessage({type: 'ready'}); }
    else if (data.type === 'review') {
      const start = performance.now(), result = await look.run(data.samples, data.draft);
      postMessage({type: 'result', id: data.id, text: result.text, steps: result.steps, ms: Math.round(performance.now() - start)});
    }
  }).catch(error => postMessage({type: 'error', message: String(error?.message || error)}));
};
