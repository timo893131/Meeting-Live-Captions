// Second look at a finished caption with Fun-ASR-Nano (speech encoder + small language model) on onnxruntime-web.
// The first recognizer's text is the draft: the language model checks all of it in one pass and writes on its own only
// where it disagrees, which takes about a quarter of the steps. No DOM, no network: second-asr-worker.js loads it.
const RATE = 16000, MELS = 80, STACK = 7, SHIFT = 6, WIDTH = 1024, LAYERS = 28;
const END = new Set([151643, 151645]);

// --- Kaldi log-mel features (25 ms Hamming window, 10 ms shift, 80 bins), 7 frames stacked every 6 ---
const WINDOW = 400, HOP = 160, FFT = 512;
const hamming = Float64Array.from({length: WINDOW}, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (WINDOW - 1)));
const mel = hz => 1127 * Math.log(1 + hz / 700);
const filters = (() => {
  const low = mel(20), step = (mel(RATE / 2) - low) / (MELS + 1);
  return Array.from({length: MELS}, (_, b) => {
    const left = low + b * step, center = left + step, right = center + step, weights = []; let first = -1;
    for (let k = 0; k < FFT / 2; k++) {
      const m = mel(k * RATE / FFT);
      if (m > left && m < right) { if (first < 0) first = k; weights.push(m <= center ? (m - left) / step : (right - m) / step); }
    }
    return {first, weights};
  });
})();
const twiddle = Array.from({length: FFT / 2}, (_, i) => [Math.cos(2 * Math.PI * i / FFT), -Math.sin(2 * Math.PI * i / FFT)]);
function fft(re, im) {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= FFT; size *= 2) for (let start = 0; start < FFT; start += size) for (let k = 0, half = size / 2; k < half; k++) {
    const [wr, wi] = twiddle[k * FFT / size], a = start + k, b = a + half;
    const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
    re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
  }
}
/** {data, frames}: stacked features of 16 kHz samples (−1..1). */
export function features(samples) {
  const count = Math.floor((samples.length + HOP / 2) / HOP), frames = Math.floor((count - STACK) / SHIFT) + 1;
  if (count < STACK) return {data: new Float32Array(0), frames: 0};
  const logs = new Float32Array(count * MELS), re = new Float64Array(FFT), im = new Float64Array(FFT), n = samples.length;
  for (let f = 0; f < count; f++) {
    re.fill(0); im.fill(0);
    const start = HOP * f + HOP / 2 - WINDOW / 2; let mean = 0;
    for (let i = 0; i < WINDOW; i++) {
      let at = start + i; while (at < 0 || at >= n) at = at < 0 ? -at - 1 : 2 * n - 1 - at;  // mirrored at both ends
      mean += re[i] = samples[at] * 32768;
    }
    mean /= WINDOW;
    for (let i = 0; i < WINDOW; i++) re[i] -= mean;
    for (let i = WINDOW - 1; i > 0; i--) re[i] -= 0.97 * re[i - 1];
    re[0] -= 0.97 * re[0];
    for (let i = 0; i < WINDOW; i++) re[i] *= hamming[i];
    fft(re, im);
    for (let b = 0; b < MELS; b++) {
      const {first, weights} = filters[b]; let sum = 0;
      for (let k = 0; k < weights.length; k++) { const j = first + k; sum += weights[k] * (re[j] * re[j] + im[j] * im[j]); }
      logs[f * MELS + b] = Math.log(Math.max(sum, 1.1920929e-7));
    }
  }
  const data = new Float32Array(frames * STACK * MELS);
  for (let i = 0; i < frames; i++) data.set(logs.subarray(i * SHIFT * MELS, (i * SHIFT + STACK) * MELS), i * STACK * MELS);
  return {data, frames};
}

// --- Byte-level BPE (Qwen) ---
export function createTokenizer(vocab, merges) {
  const byteChar = new Map(), charByte = new Map(); let extra = 256;
  for (let b = 0; b < 256; b++) {
    const c = String.fromCharCode((b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : extra++);
    byteChar.set(b, c); charByte.set(c, b);
  }
  const ranks = new Map(merges.map((pair, i) => [pair, i])), pieces = [];
  for (const [piece, id] of Object.entries(vocab)) pieces[id] = piece;
  const split = /[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;
  return {
    encode(text) {
      const ids = [];
      for (const word of text.normalize('NFC').match(split) || []) {
        let parts = Array.from(new TextEncoder().encode(word), b => byteChar.get(b));
        while (parts.length > 1) {
          let best = Infinity;
          for (let i = 0; i + 1 < parts.length; i++) best = Math.min(best, ranks.get(parts[i] + ' ' + parts[i + 1]) ?? Infinity);
          if (best === Infinity) break;
          const next = [];
          for (let i = 0; i < parts.length; i++) {
            if (i + 1 < parts.length && ranks.get(parts[i] + ' ' + parts[i + 1]) === best) next.push(parts[i] + parts[++i]); else next.push(parts[i]);
          }
          parts = next;
        }
        for (const part of parts) ids.push(vocab[part]);
      }
      return ids;
    },
    decode(ids) {
      return new TextDecoder().decode(Uint8Array.from(ids.flatMap(id => Array.from(pieces[id] ?? '', c => charByte.get(c)))));
    }
  };
}

const plain = text => text.replace(/[^\p{L}\p{N}]/gu, '');
/** The part of the draft that is still to come after `done` was written (cheapest alignment with a start of it). */
export function remaining(draft, done) {
  const d = Array.from(draft); let row = Array.from({length: d.length + 1}, (_, j) => j);
  for (const c of done) {
    const next = [row[0] + 1];
    for (let j = 1; j <= d.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (c === d[j - 1] ? 0 : 1)));
    row = next;
  }
  return d.slice(row.lastIndexOf(Math.min(...row))).join('');
}

/** head: {weights: Int8Array [WIDTH × vocabulary], scales: Float32Array per word} doubles as the embedding table. */
export function createSecondLook({ort, encoder, body, head, tokenizer, table}) {
  const words = table.scales.length;
  const system = [151644, ...tokenizer.encode('system\nYou are a helpful assistant.'), 151645, ...tokenizer.encode('\n'), 151644, ...tokenizer.encode('user\n语音转写，不进行文本规整：')];
  const answer = [151645, ...tokenizer.encode('\n'), 151644, ...tokenizer.encode('assistant\n')];
  const embed = (ids, out, at) => {
    ids.forEach((id, i) => { const scale = table.scales[id], o = (at + i) * WIDTH; for (let d = 0; d < WIDTH; d++) out[o + d] = table.weights[d * words + id] * scale; });
  };
  const caches = Array.from({length: LAYERS}, (_, i) => [`${i}.key`, `${i}.value`]).flat();
  return {
    /** Simplified text of the samples, or null when cancelled. `alive` is asked between steps. */
    async run(samples, draftText, {alive = () => true, maxTokens = 200} = {}) {
      const {data, frames} = features(samples); if (!frames) return {text: '', steps: 0};
      const heard = (await encoder.run({x: new ort.Tensor('float32', data, [1, frames, STACK * MELS])})).encoder_out;
      if (!alive()) return null;
      const draft = plain(draftText); let guess = draft ? tokenizer.encode(draft) : [];
      let count = system.length + frames + answer.length + guess.length, input = new Float32Array(count * WIDTH);
      embed(system, input, 0); input.set(heard.data, system.length * WIDTH); embed([...answer, ...guess], input, system.length + frames);
      let past = Object.fromEntries(caches.map(name => ['past_key_values.' + name, new ort.Tensor('float32', new Float32Array(0), [1, 8, 0, 128])]));
      let known = 0, steps = 0; const written = [];
      while (written.length < maxTokens) {
        const out = await body.run({inputs_embeds: new ort.Tensor('float32', input, [1, count, WIDTH]),
          attention_mask: new ort.Tensor('int64', new BigInt64Array(known + count).fill(1n), [1, known + count]), ...past});
        if (!alive()) return null;
        steps++;
        const rows = guess.length + 1, hidden = out.hidden_states.data;
        const ids = Array.from((await head.run({h: new ort.Tensor('float32', hidden.slice(hidden.length - rows * WIDTH), [rows, WIDTH])})).ids.data, Number);
        let same = 0; while (same < guess.length && ids[same] === guess[same]) same++;
        written.push(...guess.slice(0, same)); const next = ids[same];
        if (END.has(next)) break;
        written.push(next);
        const total = known + count, keep = total - guess.length + same;
        past = Object.fromEntries(caches.map(name => {
          const tensor = out['present.' + name]; if (keep === total) return ['past_key_values.' + name, tensor];
          const from = tensor.data, cut = new Float32Array(8 * keep * 128);
          for (let h = 0; h < 8; h++) cut.set(from.subarray(h * total * 128, (h * total + keep) * 128), h * keep * 128);
          return ['past_key_values.' + name, new ort.Tensor('float32', cut, [1, 8, keep, 128])];
        }));
        known = keep;
        const left = draft && remaining(draft, plain(tokenizer.decode(written)));
        guess = left ? tokenizer.encode(left) : [];
        count = 1 + guess.length; input = new Float32Array(count * WIDTH); embed([next, ...guess], input, 0);
      }
      return {text: tokenizer.decode(written).trim(), steps};
    }
  };
}
