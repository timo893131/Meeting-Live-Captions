import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium, expect} from '@playwright/test';
import {createApp} from '../server.js';

let browser, server, wss, base;
before(async () => {
  // The recognizer on this computer (/asr) is stubbed where a test needs it.
  const app = createApp({asr: null, review: null}); server = app.server; wss = app.wss;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({headless: true, args: ['--autoplay-policy=no-user-gesture-required'], ...(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {})});
});
after(async () => {
  await browser?.close();
  for (const client of wss?.clients || []) client.terminate();
  if (server) await new Promise(resolve => server.close(resolve));
  wss?.close();
});
async function fixture(t, setup) {
  const context = await browser.newContext();
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  await context.addInitScript(() => {
    window.__speechCount = 0;
    window.__wakeRequests = 0; window.__wakeReleases = 0;
    Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {request: async () => {
      window.__wakeRequests++; const lock = new EventTarget();
      lock.release = async () => { window.__wakeReleases++; lock.dispatchEvent(new Event('release')); };
      return lock;
    }}});
    window.SpeechRecognition = class {
      constructor() { window.__speech = this; window.__speechCount++; this.results = []; }
      start(track) { window.__startTrack = track ? {kind: track.kind, readyState: track.readyState} : null; }
      stop() { setTimeout(() => this.onend?.(), 0); }
      abort() { setTimeout(() => this.onend?.(), 0); }
      confirmStart() { this.onstart?.(); }
      emit(text, final = true) {
        const result = Object.assign([{transcript: text}], {isFinal: final});
        const index = this.results.length; this.results.push(result);
        this.onresult?.({resultIndex: index, results: this.results});
      }
      repeatFinal() { this.onresult?.({resultIndex: this.results.length - 1, results: this.results}); }
      end() { this.onend?.(); }
      fail(error) { this.onerror?.({error}); }
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(...args) { super(...args); window.__socket = this; }
    };
    Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.__copied = text; }}});
  });
  t.after(async () => {
    for (const page of context.pages()) {
      const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('meetingCaptionRoom'))).catch(() => null);
      if (saved?.mode === 'host') await fetch(base + '/api/rooms/' + saved.room.id, {method: 'DELETE', headers: {Authorization: 'Bearer ' + saved.room.hostToken}}).catch(() => {});
    }
    await context.close(); assert.deepEqual(errors, []);
  });
  await setup?.(context);
  const page = await context.newPage(); await page.goto(base); return {context, page};
}
async function start(page) {
  await page.locator('#start').click(); await page.evaluate(() => window.__speech.confirmStart());
  await expect(page.locator('#micStatus')).toHaveText('收音中');
}

async function hostRoom(page) {
  await page.locator('#host').click(); await expect(page.locator('#status')).toHaveText('房間已連線');
  await expect(page.locator('#start')).toBeEnabled();
}

test('microphone state waits for actual startup, deduplicates final results, and rejects stale callbacks', async t => {
  const {page} = await fixture(t);
  await page.locator('#start').click();
  await expect(page.locator('#micStatus')).toHaveText('正在啟動麥克風');
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('耶蘇說阿門'); window.__speech.repeatFinal(); });
  await expect(page.locator('#captions p')).toHaveCount(1);
  await expect(page.locator('#captions')).toContainText('耶穌說阿門'  /* 阿門 is no longer rewritten: the glossary box starts empty */);
  await page.evaluate(() => { window.__oldSpeech = window.__speech; window.__speech.fail('not-allowed'); window.__oldSpeech.end(); });
  await expect(page.locator('#message')).toContainText('麥克風未獲允許');
  await expect(page.locator('#start')).toBeEnabled();
  await page.locator('#start').click();
  await page.evaluate(() => { window.__oldSpeech.confirmStart(); window.__oldSpeech.emit('過期事件'); });
  await expect(page.locator('#micStatus')).toHaveText('正在啟動麥克風');
  await expect(page.locator('#captions p')).toHaveCount(1);
  await page.evaluate(() => window.__speech.confirmStart());
  await page.locator('#stop').click();
  await expect(page.locator('#stop')).toBeDisabled();
});

// Whisper (Workers AI) path: the Node server has no AI binding, so health and /api/transcribe are stubbed and the
// microphone is a tone the test switches on and off.
async function whisperSite(context, transcribe) {
  await context.route('**/api/health', route => route.fulfill({json: {ok: true, runtime: 'cloudflare', transcribe: true}}));
  await context.route('**/api/transcribe**', transcribe);
  await tone(context);
}
async function tone(context) {
  await context.addInitScript(() => {
    if (!navigator.mediaDevices) return;  // about:blank before the site loads
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext(), tone = audio.createOscillator(), gain = audio.createGain(), out = audio.createMediaStreamDestination();
      gain.gain.value = 0; tone.connect(gain).connect(out); tone.start();
      window.__speak = seconds => { gain.gain.setValueAtTime(0.3, audio.currentTime); gain.gain.setValueAtTime(0, audio.currentTime + seconds); };
      return out.stream;
    };
  });
}

test('Whisper captions arrive per spoken chunk with church-term correction; Chrome shows the live preview', async t => {
  const sent = [];
  const {page} = await fixture(t, context => whisperSite(context, async route => {
    const body = route.request().postDataBuffer();
    sent.push({bytes: body.length, riff: body.subarray(0, 4).toString(), lang: new URL(route.request().url()).searchParams.get('lang')});
    await route.fulfill({json: {text: '我們讀以服所書'}});
  }));
  await expect(page.locator('#engine')).toHaveValue('whisper');
  await page.locator('#start').click();
  await expect(page.locator('#micStatus')).toHaveText('收音中・Whisper');
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('我們讀以', false); });
  await expect(page.locator('#interim')).toHaveText('我們讀以');
  await page.evaluate(() => { window.__speech.emit('我們讀以服所書'); window.__speak(1.5); });
  await expect(page.locator('#interim')).toHaveText('我們讀以弗所書');  // Chrome's final stays a preview
  await expect(page.locator('#captions p')).toHaveCount(1, {timeout: 10000});
  await expect(page.locator('#captions')).toContainText('我們讀以弗所書');
  await expect(page.locator('#interim')).toHaveText('');
  assert.equal(sent.length, 1); assert.equal(sent[0].riff, 'RIFF'); assert.equal(sent[0].lang, 'zh');
  assert.ok(sent[0].bytes > 44 + 32000 && sent[0].bytes < 44 + 32000 * 4, `chunk of about 1.5–2 s, got ${sent[0].bytes} bytes`);
  await page.locator('#stop').click();
  await expect(page.locator('#stop')).toBeDisabled();
});

test('when the Whisper free allocation is used up, captioning continues with Chrome', async t => {
  const {page} = await fixture(t, context => whisperSite(context, route => route.fulfill({status: 429, json: {error: '額度', code: 'quota'}})));
  await page.locator('#start').click();
  await expect(page.locator('#micStatus')).toHaveText('收音中・Whisper');
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('第一句的預覽'); window.__speak(1.2); });
  await expect(page.locator('#message')).toContainText('已改用 Chrome 即時辨識', {timeout: 10000});
  await expect(page.locator('#captions')).toContainText('第一句的預覽');  // nothing heard is lost
  await expect(page.locator('#micStatus')).toHaveText('收音中・Chrome');
  await page.evaluate(() => window.__speech.emit('第二句'));
  await expect(page.locator('#captions p')).toHaveCount(2);
});

test('audio-file test with Whisper sends the file in pause-cut chunks and shows captions in order', async t => {
  let calls = 0;
  const {page} = await fixture(t, context => whisperSite(context, async route => {
    const n = ++calls; await new Promise(resolve => setTimeout(resolve, n === 1 ? 400 : 0));  // first answer arrives last
    await route.fulfill({json: {text: n === 1 ? '我們讀以服所書' : `第${n}段`}});
  }));
  // 3 phrases of 6 s with 2 s pauses: three chunks.
  const wav = await page.evaluate(async () => {
    const {encodeWav, RATE} = await import('/speech-chunker.js');
    const samples = new Float32Array(RATE * 24);
    for (let i = 0; i < samples.length; i++) { const s = i / RATE % 8; samples[i] = s < 6 && i % 4000 < 3200 ? 0.2 * Math.sin(i / 5) : 0; }
    return Array.from(new Uint8Array(encodeWav(samples)));
  });
  await page.locator('#testAudio').setInputFiles({name: 'test.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav)});
  await expect(page.locator('#message')).toContainText('音檔辨識完成', {timeout: 15000});
  await expect(page.locator('#captions p')).toHaveText(['我們讀以弗所書', '第2段', '第3段']);
  await expect(page.locator('#fileProgress')).toBeHidden();
  assert.equal(calls, 3);
});

// Recognition on this computer: the real worker needs the 170 MB model, so a small stand-in answers the same messages.
async function localSite(context, {speed = 0.2, whisper = false} = {}) {
  await context.route('**/asr/manifest.json', route => route.fulfill({json: {version: 'test', base: '/asr/v/test/', model: []}}));
  for (const file of ['cn2t.js', 't2cn.js']) {
    const pairs = file === 'cn2t.js' ? [['苏', '蘇'], ['们', '們'], ['读', '讀']] : [['羅', '罗'], ['蘇', '苏']];
    await context.route('**/asr/v/test/' + file, route => route.fulfill({contentType: 'text/javascript',
      body: `export const Converter = () => text => ${JSON.stringify(pairs)}.reduce((t, [a, b]) => t.replaceAll(a, b), text);`}));
  }
  await context.route('**/local-asr-worker.js', route => route.fulfill({contentType: 'text/javascript', headers: {'Cross-Origin-Embedder-Policy': 'require-corp'}, body: `
    let session = 0, heard = 0;
    const channel = new BroadcastChannel('asr-test');
    channel.onmessage = ({data}) => { if (data === 'crash') postMessage({type: 'error', message: 'test'}); else postMessage({...data, session}); };
    onmessage = ({data}) => {
      if (data.type === 'load') { channel.postMessage({hotwords: data.hotwords}); postMessage({type: 'progress', loaded: 1, total: 1}); postMessage({type: 'ready', id: data.id, speed: ${speed}}); }
      if (data.type === 'begin') session = data.session;
      if (data.type === 'audio') { heard += data.samples.length; if (!self.stuck) postMessage({type: 'ack', session, samples: data.samples.length}); }
      if (data.type === 'flush') { postMessage({type: 'final', session, text: '最后一句'}); postMessage({type: 'flushed', session}); }
    };`}));
  if (whisper) await whisperSite(context, route => route.fulfill({json: {text: '雲端字幕'}})); else await tone(context);
  await context.addInitScript(() => {
    const channel = new BroadcastChannel('asr-test'); window.__hotwords = [];
    channel.onmessage = ({data}) => { if (data.hotwords) window.__hotwords = data.hotwords; };
    window.__asr = data => channel.postMessage(data);
  });
}

test('this computer recognizes by default: captions are cleaned, converted, corrected; stop keeps the last words', async t => {
  const {page} = await fixture(t, context => localSite(context));
  await expect(page.locator('#engine')).toHaveValue('local');
  await page.locator('#checkDevice').click();
  await expect(page.locator('#deviceStatus')).toContainText('即時的 5.0 倍');
  const hotwords = await page.evaluate(() => window.__hotwords);
  assert.ok(hotwords.includes('罗馬書') && !hotwords.includes('羅馬書'), 'built-in terms are passed on simplified');  // the stand-in converts 羅 only
  await page.locator('#start').click();
  await expect(page.locator('#micStatus')).toHaveText('收音中・這台電腦');
  await page.evaluate(() => window.__asr({type: 'partial', text: '， 我们读 以服所书'}));
  await expect(page.locator('#interim')).toContainText('我們讀');
  await page.evaluate(() => window.__asr({type: 'final', text: '， 我们读 耶苏 ， 阿们 。'}));
  await expect(page.locator('#captions p')).toHaveText('我們讀耶穌，阿們。');
  await page.locator('#stop').click();
  await expect(page.locator('#captions p')).toHaveCount(2);
  await expect(page.locator('#micStatus')).toHaveText('尚未收音');
  assert.equal(await page.evaluate(() => window.__speechCount), 0);
});

test('a computer that is too slow, or an engine that stops, continues with Whisper', async t => {
  const slow = await fixture(t, context => localSite(context, {speed: 1.4, whisper: true}));
  await slow.page.locator('#start').click();
  await expect(slow.page.locator('#message')).toContainText('速度不足，已改用雲端 Whisper');
  await expect(slow.page.locator('#micStatus')).toHaveText('收音中・Whisper');
  const crash = await fixture(t, context => localSite(context, {whisper: true}));
  await crash.page.locator('#start').click();
  await expect(crash.page.locator('#micStatus')).toHaveText('收音中・這台電腦');
  await crash.page.evaluate(() => { window.__asr({type: 'partial', text: '說到一半'}); window.__asr('crash'); });
  await expect(crash.page.locator('#micStatus')).toHaveText('收音中・Whisper');
  await expect(crash.page.locator('#captions p')).toHaveText('說到一半');  // nothing heard is lost
});

test('a brief room disconnect does not stop recognition on this computer; missed captions are sent afterwards', async t => {
  const {page} = await fixture(t, context => localSite(context)); await hostRoom(page);
  await page.locator('#start').click();
  await expect(page.locator('#micStatus')).toHaveText('收音中・這台電腦');
  await page.evaluate(() => { window.__socket.close(4000, 'test-disconnect'); });
  await expect(page.locator('#message')).toContainText('收音繼續');
  await page.evaluate(() => window.__asr({type: 'final', text: '斷線時說的話'}));
  await expect(page.locator('#captions p')).toHaveText('斷線時說的話');
  await expect(page.locator('#micStatus')).toHaveText('收音中・這台電腦');
  await expect(page.locator('#message')).toContainText('已補上 1 句字幕');
});

test('a phone uses Whisper, not the large on-device model', async t => {
  const {page} = await fixture(t, async context => {
    await localSite(context, {whisper: true});
    await context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'}));
  });
  await expect(page.locator('#engine')).toHaveValue('whisper');
  await expect(page.locator('#device')).toBeHidden();
});

test('a participant sees captions fill the screen, scripture set apart, dark theme kept, and can leave', async t => {
  const {context, page: host} = await fixture(t); await hostRoom(host); await start(host);
  await host.locator('#copyLink').click();
  const viewer = await context.newPage(); await viewer.setViewportSize({width: 390, height: 844});
  await viewer.goto(await host.evaluate(() => window.__copied));
  await expect(viewer.locator('.intro')).toBeHidden(); await expect(viewer.locator('.controls')).toBeHidden();
  await host.evaluate(() => { for (let i = 0; i < 12; i++) window.__speech.emit('這是比較長的一句聚會字幕，用來填滿手機的畫面。'); });
  await host.evaluate(() => { window.__speech.emit('使我們在愛裏，成為聖別。（弗一4）'); window.__speech.emit('他們有五個人（很多）'); });
  await expect(viewer.locator('#captions .verse')).toHaveText('使我們在愛裏，成為聖別。（弗一4）');
  await expect(viewer.locator('.verseRef')).toHaveText('（弗一4）');
  await host.evaluate(() => window.__speech.emit('暫定的字幕變成好幾行的時候，最後一句確定的字幕仍然要完整看得到。', false));
  await expect(viewer.locator('#interim')).toContainText('暫定的字幕');
  await expect.poll(() => viewer.locator('#captions').evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight)).toBeLessThan(2);
  assert.ok(await viewer.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), 'no page scrolling');
  await viewer.locator('#theme').click(); await viewer.reload();
  await expect(viewer.locator('html')).toHaveAttribute('data-theme', 'dark');
  await viewer.locator('#leaveRoom').click();
  await expect(viewer.locator('.controls')).toBeVisible(); await expect(viewer.locator('#status')).toHaveText('個人模式');
});

test('the host fixes a caption: every viewer sees it, the word is remembered and earlier lines follow', async t => {
  const {context, page} = await fixture(t); await hostRoom(page);
  await page.locator('#copyLink').click(); const link = await page.evaluate(() => window.__copied);
  const viewer = await context.newPage(); await viewer.goto(link); await expect(viewer.locator('#status')).toHaveText('房間已連線');
  await start(page);
  await page.evaluate(() => { window.__speech.emit('羅雅造方舟'); window.__speech.emit('在羅雅的時代'); });
  await expect(viewer.locator('#captions p')).toHaveText(['羅雅造方舟', '在羅雅的時代']);
  await expect(viewer.locator('.fix')).toHaveCount(0);
  await page.locator('#captions p').nth(1).getByRole('button', {name: '改正這句字幕'}).click();
  await page.locator('#fixText').fill('在挪亞的時代');
  await expect(page.locator('#fixLearned label')).toHaveText('以後聽到「羅雅」都改成「挪亞」');
  await expect(page.locator('#fixLearned input')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.locator('#fixDialog')).toBeHidden();
  await expect(viewer.locator('#captions p')).toHaveText(['挪亞造方舟', '在挪亞的時代']);
  await expect(page.locator('#captions p')).toHaveText(['挪亞造方舟', '在挪亞的時代']);
  await expect(page.locator('#message')).toContainText('並改正前面 1 句');
  await page.evaluate(() => window.__speech.emit('羅雅是義人'));
  await expect(viewer.locator('#captions p').last()).toHaveText('挪亞是義人');
  await page.reload(); await expect(page.locator('#status')).toHaveText('房間已連線');
  await expect(page.locator('#glossary')).toHaveValue('羅雅=挪亞');
  await expect(page.locator('#captions p')).toHaveText(['挪亞造方舟', '在挪亞的時代', '挪亞是義人']);
});

test('the whole meeting stays: a late viewer gets every caption, reading back does not jump, the download is complete', async t => {
  const {context, page} = await fixture(t); await hostRoom(page);
  await page.locator('#copyLink').click(); const link = await page.evaluate(() => window.__copied);
  await page.evaluate(() => { for (let i = 0; i < 450; i++) window.__socket.send(JSON.stringify({type: 'caption', text: `第${i}句`, final: true})); });
  await expect(page.locator('#captions p')).toHaveCount(450);
  const viewer = await context.newPage();
  // Hold the older pages back, so the reader has scrolled up before they arrive.
  await viewer.addInitScript(() => {
    const send = WebSocket.prototype.send; window.__held = [];
    WebSocket.prototype.send = function (data) { if (!window.__go && String(data).includes('"history"')) window.__held.push(() => send.call(this, data)); else send.call(this, data); };
  });
  await viewer.goto(link); await expect(viewer.locator('#captions p')).toHaveCount(200);
  await viewer.locator('#captions').evaluate(root => { root.scrollTop = 1500; });
  await expect(viewer.locator('#latest')).toBeVisible();
  const top = () => viewer.locator('#captions').evaluate(root => { const box = root.getBoundingClientRect().top, p = [...root.children].find(node => node.getBoundingClientRect().bottom > box); return [p.textContent, Math.round(p.getBoundingClientRect().top - box)]; });
  const before = await top();
  await viewer.evaluate(() => { window.__go = true; window.__held.forEach(run => run()); });
  await expect(viewer.locator('#captions p')).toHaveCount(450);
  assert.deepEqual(await top(), before);
  await expect(viewer.locator('#captions p').first()).toHaveText('第0句');
  // A short disconnect keeps what is there, without repeats.
  await viewer.evaluate(() => window.__socket.close(4000, 'test')); await expect(viewer.locator('#status')).not.toHaveText('房間已連線');
  await page.evaluate(() => window.__socket.send(JSON.stringify({type: 'caption', text: '斷線時的一句', final: true})));
  await expect(viewer.locator('#captions p')).toHaveCount(451, {timeout: 10000});
  const download = viewer.waitForEvent('download'); await viewer.locator('#export').click();
  const lines = (await (await import('node:fs/promises')).readFile(await (await download).path(), 'utf8')).split('\n').map(line => line.split(' ').at(-1));
  assert.deepEqual(lines, [...Array.from({length: 450}, (_, i) => `第${i}句`), '斷線時的一句']);
});

test('an audio file recognized on this computer is corrected like live speech', async t => {
  const {page} = await fixture(t, async context => {
    await localSite(context);
    await context.route('**/pinyin-zh.js', async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.continue(); });
  });
  await page.locator('#settings > summary').click();
  await page.evaluate(() => { const done = setInterval(() => { if (/收音中/.test(document.getElementById('micStatus').textContent)) { clearInterval(done); window.__asr({type: 'final', text: '諾亞在創世紀'}); } }, 1); });
  await page.locator('#testAudio').setInputFiles({name: 'test.wav', mimeType: 'audio/wav', buffer: silentWav(4)});
  await expect(page.locator('#captions p').first()).toHaveText('挪亞在創世記');
});

// The second recognizer is a 823 MB download: a stand-in answers with prepared texts, or stays silent (a slow computer).
async function reviewSite(context, answers, cores = 8) {  // answers: draft (the stand-in converter leaves 們) → second text
  await localSite(context);
  await context.route('**/review/manifest.json', route => route.fulfill({json: {version: 'test', base: '/review/v/test/', files: []}}));
  await context.route('**/second-asr-worker.js', route => route.fulfill({contentType: 'text/javascript', headers: {'Cross-Origin-Embedder-Policy': 'require-corp'}, body: `
    const answers = ${JSON.stringify(answers)};
    onmessage = ({data}) => {
      if (data.type === 'load') postMessage({type: 'ready'});
      else if (answers[data.draft]) setTimeout(() => postMessage({type: 'result', id: data.id, text: answers[data.draft]}), 300);
    };`}));
  await context.addInitScript(count => {
    Object.defineProperty(navigator, 'hardwareConcurrency', {value: count}); Object.defineProperty(navigator, 'deviceMemory', {value: 8});
    window.__final = (text, seconds = 5) => window.__asr({type: 'final', text, samples: new Float32Array(16000 * seconds)});
  }, cores);
}
async function startReviewed(page) {
  await page.locator('#settings > summary').click();
  await page.locator('#review').check();
  await expect(page.locator('#reviewStatus')).toContainText('複查進行中');
  await page.locator('#start').click(); await expect(page.locator('#micStatus')).toHaveText('收音中・這台電腦');
}

test('second look: a caption appears at once and is replaced for every viewer; a line fixed by the host stays', async t => {
  const {context, page} = await fixture(t, context => reviewSite(context, {'祝我們感谢你，神的經綸。': '主我们感谢你神的金輪', '第二句話是這樣': '第二句画是這樣啊', '是啊': '是的啊'}));
  await hostRoom(page); await startReviewed(page);
  await page.locator('#copyLink').click();
  const viewer = await context.newPage(); await viewer.goto(await page.evaluate(() => window.__copied));
  await expect(viewer.locator('#status')).toHaveText('房間已連線');
  await page.evaluate(() => window.__final('祝我们感谢你，神的經綸。'));
  await expect(viewer.locator('#captions p').first()).toContainText('祝我們');
  await expect(viewer.locator('#captions p').first()).toHaveText('主我們感谢你，神的經綸。');  // the church term and the punctuation stay
  await page.evaluate(() => window.__final('第二句話是這樣'));
  await expect(viewer.locator('#captions p').nth(1)).toHaveText('第二句話是這樣');
  await page.evaluate(() => { const id = document.querySelectorAll('#captions p')[1].dataset.id; window.__socket.send(JSON.stringify({type: 'edit', id, text: '房主改過的句子'})); });
  await page.waitForTimeout(700);
  await expect(viewer.locator('#captions p')).toHaveText(['主我們感谢你，神的經綸。', '房主改過的句子']);
  await page.evaluate(() => window.__final('是啊', 0.1));  // too short to review
  await expect(page.locator('#captions p')).toHaveCount(3);
  await page.evaluate(() => window.__final('是啊'));
  await expect(viewer.locator('#captions p')).toHaveText(['主我們感谢你，神的經綸。', '房主改過的句子', '是啊', '是的啊']);
  await expect(page.locator('#reviewStatus')).toHaveText('複查進行中：已複查 3 句，改了 2 句。');
});

test('second look: a computer that cannot keep up switches it off and captions go on; small computers are not offered it', async t => {
  const {page} = await fixture(t, context => reviewSite(context, {}));
  await startReviewed(page);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) window.__final('第' + i + '句', 14); });
  await expect(page.locator('#reviewStatus')).toContainText('複查已自動關閉');
  await expect(page.locator('#review')).not.toBeChecked();
  await page.evaluate(() => window.__final('後面照常'));
  await expect(page.locator('#captions p')).toHaveCount(13);
  await expect(page.locator('#micStatus')).toHaveText('收音中・這台電腦');
  const small = await fixture(t, context => reviewSite(context, {}, 2));
  await small.page.locator('#settings > summary').click();
  await expect(small.page.locator('#engine')).toHaveValue('local'); await expect(small.page.locator('#review')).toBeHidden();
});

test('fixing an everyday word is not remembered unless chosen; cancel and an empty line change nothing', async t => {
  const {page} = await fixture(t); await start(page);
  await page.evaluate(() => window.__speech.emit('把神介紹到裡面'));
  const line = page.locator('#captions p').first();
  await page.locator('.fix').click(); await page.locator('#fixText').fill('不存檔'); await page.keyboard.press('Escape');
  await expect(line).toHaveText('把神介紹到裡面');
  await page.locator('.fix').click(); await page.locator('#fixText').fill(' '); await page.locator('#fixForm .primary').click();
  await expect(page.locator('#fixError')).toHaveText('字幕不能是空白。');
  await page.locator('#fixText').fill('把神接受到裡面');
  await expect(page.locator('#fixLearned input')).not.toBeChecked();
  await expect(page.locator('#fixLearned label')).toContainText('也是常用詞');
  await page.locator('#fixForm .primary').click();
  await expect(line).toHaveText('把神接受到裡面'); await expect(page.locator('#glossary')).toHaveValue('');
});

test('built-in church terms can be viewed in the settings, read-only', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await page.locator('#builtinTerms > summary').click();
  await expect(page.locator('.termGroup')).toHaveText([/^聖經書卷（66）$/, /^教會專名/, /^生命讀經常用專名/, /^一般詞一律校正/, /^其他譯名一律校正/, /^聖經人名地名/]);
  await expect(page.locator('#builtinList')).toContainText('神的經綸');
  await expect(page.locator('#builtinList')).toContainText('西安→錫安');
  await expect(page.locator('#builtinList')).toContainText('諾亞→挪亞');
  await expect(page.locator('#glossary')).not.toHaveValue(/神的經綸/);  // the glossary box stays the host's own list
});

test('same-sound church-term correction applies to captions, follows the toggle and host-added terms', async t => {
  const {page} = await fixture(t);
  await expect(page.locator('#phonetic')).toBeChecked();
  await start(page);
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/pinyin-zh.js')));
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__speech.emit('我們來讀以服所書，詔會生活'));
  await expect(page.locator('#captions')).toContainText('我們來讀以弗所書，召會生活');
  await page.locator('#settings > summary').click();
  await page.locator('#glossary').fill('王弟兄');
  await page.evaluate(() => window.__speech.emit('今天王第兄分享'));
  await expect(page.locator('#captions')).toContainText('今天王弟兄分享');
  await page.locator('#phonetic').uncheck();
  await page.evaluate(() => window.__speech.emit('生命毒精'));
  await expect(page.locator('#captions')).toContainText('生命毒精');
  await page.reload();
  await expect(page.locator('#phonetic')).not.toBeChecked();
});

test('this meeting\'s outline corrects captions, stays in the host browser and is never sent to the room', async t => {
  const {page} = await fixture(t, context => context.addInitScript(() => {
    const send = WebSocket.prototype.send;
    window.__sent = [];
    WebSocket.prototype.send = function (data) { window.__sent.push(String(data)); return send.call(this, data); };
  }));
  await hostRoom(page);
  await page.locator('#settings > summary').click();
  await expect(page.locator('#outlineSummary')).toHaveText('未輸入綱要。');
  const outline = '## 第一篇　門徒與基督徒\n\n讀經：創二一3\n\n- 壹 以撒是應許之子—創二一3。\n- 貳 基督對彼列有甚麼和諧。\n- 參 彼列是撒但。';
  await page.locator('#outline').fill(outline);
  await expect(page.locator('#outlineSummary')).toContainText('篇題：門徒與基督徒');
  await expect(page.locator('#outlineSummary')).toContainText('以撒');
  await expect(page.locator('#outlineSummary')).toContainText('本場新詞');
  await start(page);
  await page.evaluate(() => window.__speech.emit('亞伯拉罕生以沙'));  // near sound: only with this outline
  await expect(page.locator('#captions')).toContainText('亞伯拉罕生以撒');
  await page.evaluate(() => window.__speech.emit('以撒是應許之指'));  // a phrase of the outline read aloud
  await expect(page.locator('#captions')).toContainText('以撒是應許之子');
  expect(await page.evaluate(() => window.__sent.join('\n'))).not.toContain('門徒與基督徒');
  await page.reload();
  await page.locator('#settings > summary').click();
  await expect(page.locator('#outline')).toHaveValue(outline);
  await page.locator('#clearOutline').click();
  await expect(page.locator('#outline')).toHaveValue('');
  await expect(page.locator('#outlineSummary')).toHaveText('未輸入綱要。');
});

test('an outline file with several messages lets the host pick one; a broken PDF gets a hint', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await expect(page.locator('#outlinePartLabel')).toBeHidden();
  const file = '# ex\n\n## 第一篇　門徒與基督徒\n\n讀經：創二一3\n\n- 壹 以撒是應許之子。\n\n## 第二篇　永遠的生命\n\n讀經：約壹一1\n\n- 壹 神的生命。\n';
  await page.locator('#outlineFile').setInputFiles({name: 'training.md', mimeType: 'text/markdown', buffer: Buffer.from(file)});
  await expect(page.locator('#message')).toContainText('共 2 篇');
  await expect(page.locator('#outlinePart option')).toHaveText(['第一篇　門徒與基督徒', '第二篇　永遠的生命']);
  await expect(page.locator('#outlineSummary')).toContainText('篇題：門徒與基督徒');
  await page.locator('#outlinePart').selectOption({label: '第二篇　永遠的生命'});
  await expect(page.locator('#outline')).toHaveValue(/永遠的生命/);
  await expect(page.locator('#outline')).not.toHaveValue(/以撒/);
  await expect(page.locator('#outlineSummary')).toContainText('篇題：永遠的生命');
  await page.reload();
  await page.locator('#settings > summary').click();
  await expect(page.locator('#outlinePart')).toHaveValue('1');  // the whole file and the chosen message survive a reload
  await page.locator('#outlineFile').setInputFiles({name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4')});
  await expect(page.locator('#message')).toContainText('無法讀取這份 PDF');
  await expect(page.locator('#outline')).toHaveValue(/永遠的生命/);  // unchanged
  await page.locator('#clearOutline').click();
  await expect(page.locator('#outlinePartLabel')).toBeHidden();
});

test('a text PDF outline is read in the browser', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await page.locator('#outlineFile').setInputFiles('test/fixtures/outline-text.pdf');
  await expect(page.locator('#message')).toContainText('共 2 篇', {timeout: 20000});
  await expect(page.locator('#outlinePart option')).toHaveText(['第一篇　門徒與基督徒', '第二篇　永遠的生命']);
  const first = await page.locator('#outline').inputValue();
  assert.match(first, /以撒是應許之子/);
  assert.match(first, /彼列是撒但的名稱/);  // the continued page stays with its message
  assert.doesNotMatch(first, /冬季訓練|示範出版社|第一篇\(續\)|永遠的生命就是/);  // headers, footers, the next message
  await expect(page.locator('#outlineSummary')).toContainText('篇題：門徒與基督徒');
  await expect(page.locator('#outlineSummary')).toContainText('經節 4 處');  // 2 in the 讀經 line, 2 in the points
  await page.locator('#outlinePart').selectOption({index: 1});
  await expect(page.locator('#outlineSummary')).toContainText('篇題：永遠的生命');
});

test('a scanned PDF outline is read with in-browser OCR from files on this site', async t => {
  const {context, page} = await fixture(t);
  const external = [];
  context.on('request', request => { if (!/^(blob|data):/.test(request.url()) && !request.url().startsWith(base)) external.push(request.url()); });
  await page.locator('#settings > summary').click();
  await page.locator('#outlineFile').setInputFiles('test/fixtures/outline-scan.pdf');  // two image-only pages
  await expect(page.locator('#message')).toContainText('已辨識 2 頁掃描檔', {timeout: 120000});
  await expect(page.locator('#message')).toContainText('共 2 篇');
  await expect(page.locator('#outlinePart option')).toHaveCount(2);
  await expect(page.locator('#outlineSummary')).toContainText('篇題：門徒與基督徒');
  await expect(page.locator('#outline')).toHaveValue(/以撒是應許之子—創二一3/);
  await expect(page.locator('#stopOutlineOcr')).toBeHidden();
  await expect(page.locator('#outlineFile')).toBeEnabled();
  assert.deepEqual(external, []);  // pdf.js, tesseract.js, its core and the Chinese model all come from this site
});

test('verse alignment: the host fetches the outline verses with the host token and shows the verse text', async t => {
  const {page} = await fixture(t);
  const asked = [];
  await page.route('**/api/health', async route => {
    const real = await (await route.fetch()).json();
    await route.fulfill({json: {...real, transcribe: false, verses: true}});
  });
  await page.route('**/api/verses?*', async route => {
    const url = new URL(route.request().url());
    asked.push({room: url.searchParams.get('room'), refs: url.searchParams.get('refs'), auth: route.request().headers().authorization});
    await route.fulfill({json: {verses: [  // made-up text, not Bible verses
      {ref: '弗6:1', book: '弗', chapter: 6, verse: 1, text: '弟兄們在召會中彼此配搭，一同事奉主；'},
      {ref: '弗6:2', book: '弗', chapter: 6, verse: 2, text: '眾聖徒同心合意，在禱告上恆切不住。'}], missing: []}});
  });
  await page.reload();
  await page.locator('#settings > summary').click();
  await page.locator('#outline').fill('## 第一篇　配搭\n\n讀經：弗六1～2\n\n- 壹 在召會中配搭—弗六1。');
  await expect(page.locator('#outlineSummary')).toContainText('需在廣播房間');
  await hostRoom(page);
  await expect(page.locator('#outlineSummary')).toContainText('已載入綱要的經文 2 節');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('meetingCaptionRoom')));
  assert.deepEqual(asked.at(-1), {room: saved.room.id, refs: '弗6:1-2,弗6:1', auth: 'Bearer ' + saved.room.hostToken});
  await start(page);
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/pinyin-zh.js')));
  await page.evaluate(() => window.__speech.emit('我們來讀弟兄們在照會中彼此配達一同侍奉主'));
  await expect(page.locator('#captions')).toContainText('我們來讀弟兄們在召會中彼此配搭，一同事奉主；（弗六1）');
  await page.evaluate(() => window.__speech.emit('今天我們要來看召會生活'));
  await expect(page.locator('#captions')).toContainText('今天我們要來看召會生活');
  await page.locator('#verseAlign').uncheck();
  await page.evaluate(() => window.__speech.emit('眾聖徒同心合意在禱告上恆切不住'));
  await expect(page.locator('#captions')).toContainText('眾聖徒同心合意在禱告上恆切不住');
});

function silentWav(seconds) {
  const rate = 16000, samples = rate*seconds, wav = Buffer.alloc(44 + samples*2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples*2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate*2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples*2, 40);
  return wav;
}

test('audio-file test keeps unfinished phrases across sessions and retries network errors', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await page.locator('#testAudio').setInputFiles({name: 'long.wav', mimeType: 'audio/wav', buffer: silentWav(60)});
  await page.waitForFunction(() => window.__startTrack);
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('尚未確定的一句', false); });
  const first = await page.evaluate(() => window.__speechCount);
  await page.evaluate(() => window.__speech.end());       // Chrome ends the session on its own
  await expect(page.locator('#captions')).toContainText('尚未確定的一句');
  await page.waitForFunction(count => window.__speechCount > count, first);  // restarted with the same file
  for (let i = 0; i < 3; i++) {                             // transient network errors do not stop the test
    const count = await page.evaluate(() => window.__speechCount);
    await page.evaluate(() => { window.__speech.fail('network'); window.__speech.end(); });
    await page.waitForFunction(c => window.__speechCount > c, count, {timeout: 10000});
  }
  await expect(page.locator('#stop')).toBeEnabled();
  await expect(page.locator('#message')).toBeHidden();
  const beforeFinal = await page.evaluate(() => window.__speechCount);
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('確定的一句'); });  // stop() → onend
  await page.waitForFunction(c => window.__speechCount > c, beforeFinal, {timeout: 5000});        // restarted right away
  await expect(page.locator('#captions')).toContainText('確定的一句');
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('一段很長的辨識中文字還沒確定', false); window.__speech.emit('新', false); });
  await page.locator('#stop').click();
  await expect(page.locator('#fileProgress')).toBeHidden();
  await expect(page.locator('#diagnostics')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.locator('#diagnostics').click();
  const path = await (await download).path();
  const entries = (await import('node:fs')).readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(entries[0].type, 'file');
  const types = entries.map(entry => entry.type);
  for (const type of ['start', 'result', 'end', 'error', 'interim-dropped', 'restart-after-final']) assert.ok(types.includes(type), type);
});

test('audio-file test restarts a stalled recognizer, keeps the phrase and rewinds to the last answer', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await page.locator('#testAudio').setInputFiles({name: 'stall.wav', mimeType: 'audio/wav', buffer: silentWav(60)});
  await page.waitForFunction(() => window.__startTrack);
  const count = await page.evaluate(() => window.__speechCount);
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('卡住之前的辨識中文字', false); });
  // The recognizer now stays silent while the audio plays: the watchdog restarts it after ~5 s of audio.
  await page.waitForFunction(c => window.__speechCount > c, count, {timeout: 12000});
  await expect(page.locator('#captions')).toContainText('卡住之前的辨識中文字');
  await page.locator('#stop').click();
  const download = page.waitForEvent('download');
  await page.locator('#diagnostics').click();
  const entries = (await import('node:fs')).readFileSync(await (await download).path(), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const stall = entries.find(entry => entry.type === 'stall');
  assert.ok(stall, 'stall logged');
  assert.ok(stall.rewindTo !== null && stall.rewindTo < stall.at, 'rewound to before the stall');
});

test('audio-file test feeds the file to recognition as a track without the speakers and finishes by itself', async t => {
  const {page} = await fixture(t);
  await page.locator('#settings > summary').click();
  await expect(page.locator('#fileTest')).toBeVisible();
  await page.locator('#testAudio').setInputFiles({name: 'test.wav', mimeType: 'audio/wav', buffer: silentWav(1)});
  await page.waitForFunction(() => window.__startTrack);
  assert.deepEqual(await page.evaluate(() => window.__startTrack), {kind: 'audio', readyState: 'live'});
  await expect(page.locator('#fileProgress')).toBeVisible();
  const count = await page.evaluate(() => window.__speechCount);
  await page.evaluate(() => { window.__speech.confirmStart(); window.__speech.emit('音檔測試字幕'); });
  await expect(page.locator('#captions')).toContainText('音檔測試字幕');
  await page.waitForFunction(c => window.__speechCount > c, count);  // restarted after the final result
  await page.evaluate(() => window.__speech.confirmStart());         // Chrome starts the new session; audio resumes
  await expect(page.locator('#message')).toContainText('音檔辨識完成', {timeout: 10000});
  await expect(page.locator('#stop')).toBeDisabled();
  await expect(page.locator('#export')).toBeEnabled();
  await expect(page.locator('#fileProgress')).toBeHidden();
});

test('reading history keeps scroll and focus; latest, font persistence and focus mode work', async t => {
  const {page} = await fixture(t); await start(page);
  await page.evaluate(() => {
    for (let i = 0; i < 50; i++) window.__speech.emit('平安與恩典，第 ' + i + ' 段聚會字幕。');
    const captions = document.getElementById('captions'); captions.scrollTop = 20; captions.focus();
  });
  await expect(page.locator('#latest')).toBeVisible();
  const top = await page.locator('#captions').evaluate(element => element.scrollTop);
  await page.evaluate(() => window.__speech.emit('新的字幕不應搶走閱讀位置。'));
  assert.equal(await page.locator('#captions').evaluate(element => element.scrollTop), top);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'captions');
  await page.locator('#latest').click(); await expect(page.locator('#latest')).toBeHidden();
  assert.ok(await page.locator('#captions').evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight < 2));
  await page.locator('#fontSize').fill('40');
  await expect(page.locator('#fontValue')).toHaveText('40');
  await page.locator('#focusView').click(); await expect(page.locator('.intro')).toBeHidden();
  await page.keyboard.press('Escape'); await expect(page.locator('.intro')).toBeVisible();
  await page.reload(); await expect(page.locator('#fontSize')).toHaveValue('40');
});

test('invite/password joins, reload recovery, transient disconnect and closure preserve correct state', async t => {
  const {context, page: host} = await fixture(t); await hostRoom(host);
  await expect(host.locator('#qr')).toBeVisible();
  assert.ok(await host.locator('#qr').evaluate(image => image.complete && image.naturalWidth > 0));
  const id = await host.locator('#shareId').textContent();
  const password = await host.locator('#sharePassword').textContent();
  const viewer = await context.newPage(); await viewer.goto(base + '/?room=' + id);
  await viewer.locator('#password').fill('incorrect'); await viewer.locator('#joinButton').click();
  await expect(viewer.locator('#message')).toContainText('房間或密碼錯誤');
  await viewer.locator('#password').fill(password); await viewer.locator('#joinButton').click();
  await expect(viewer.locator('#status')).toHaveText('房間已連線');
  // The glossary box starts empty: 創世紀/耶蘇 are fixed by the same-sound table, loaded when captioning starts.
  await start(host); await host.evaluate(() => import('/pinyin-zh.js')); await host.waitForTimeout(100);
  await host.evaluate(() => window.__speech.emit('創世紀與耶蘇'));
  await expect(viewer.locator('#captions')).toContainText('創世記與耶穌');
  await viewer.reload(); await expect(viewer.locator('#status')).toHaveText('房間已連線');
  await expect(viewer.locator('#captions')).toContainText('創世記與耶穌');
  await host.locator('#copyLink').click();
  const invite = await host.evaluate(() => window.__copied);
  const invited = await context.newPage(); await invited.goto(invite);
  await expect(invited.locator('#status')).toHaveText('房間已連線');
  assert.equal(new URL(invited.url()).hash, '');
  await host.evaluate(() => window.__socket.close(4000, 'test-disconnect'));
  await expect(host.locator('#status')).toHaveText('房間已連線');
  await expect(host.locator('#start')).toBeEnabled(); await expect(host.locator('#stop')).toBeDisabled();
  await expect(host.locator('#message')).toContainText('重新連線');
  await host.reload(); await expect(host.locator('#status')).toHaveText('房間已連線');
  assert.equal(await host.locator('#shareId').textContent(), id);
  await expect(host.locator('#start')).toBeEnabled();
  await start(host); await host.evaluate(() => window.__speech.emit('恢復後的字幕'));
  await expect(viewer.locator('#captions')).toContainText('恢復後的字幕');
  await host.locator('#closeRoom').click();
  await expect(viewer.locator('#status')).toHaveText('房間已結束');
  await expect(viewer.locator('#export')).toBeEnabled();
  await expect(host.locator('#status')).toHaveText('房間已結束');
  assert.equal(await host.evaluate(() => sessionStorage.getItem('meetingCaptionRoom') === null), true);
});

test('silence does not raise an error; repeated short recognition failures stop retrying', async t => {
  const {page} = await fixture(t); await start(page);
  await page.evaluate(() => window.__speech.fail('no-speech')); await expect(page.locator('#message')).toBeHidden();
  for (let i = 1; i <= 5; i++) {
    await page.evaluate(() => window.__speech.end());
    if (i < 5) await page.waitForFunction(count => window.__speechCount === count, i + 1);
  }
  await expect(page.locator('#message')).toContainText('停止自動重試');
  await expect(page.locator('#start')).toBeEnabled();
  assert.equal(await page.evaluate(() => window.__speechCount), 5);
});

test('failed room creation restores personal controls and leaves no saved room', async t => {
  const {page} = await fixture(t);
  await page.route('**/api/rooms', route => route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: '暫時無法建立房間'})}));
  await page.locator('#host').click(); await expect(page.locator('#message')).toContainText('暫時無法建立');
  await expect(page.locator('#personal')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#start')).toBeEnabled(); await expect(page.locator('#sharePanel')).toBeHidden();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('meetingCaptionRoom') === null), true);
});


test('connection retries stop at the limit and offer a manual recovery action', async t => {
  const {page} = await fixture(t);
  // install() alone lets fake time flow at real speed, so retries would advance during the real waits below;
  // pause it so only runFor moves page time.
  await page.clock.install({time: new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await page.evaluate(() => {
    window.__socketAttempts = 0;
    window.WebSocket = class {
      static OPEN = 1;
      constructor() {
        window.__socketAttempts++; this.readyState = 0;
        setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
      }
      send() { setTimeout(() => { this.readyState = 3; this.onclose?.({code: 1006}); }, 1); }
      close() { this.readyState = 3; }
    };
  });
  await page.locator('#host').click();
  await expect(page.locator('#sharePanel')).toBeVisible();
  // #sharePanel shows before loadQR's real /api/qr fetch resolves, and connectRoom only runs after it.
  // Running the clock earlier would fire request()'s 10 s abort (or shift the retry schedule), so wait
  // for the first socket; its open/close callbacks use the paused page.clock timers and wait for runFor.
  await expect.poll(() => page.evaluate(() => window.__socketAttempts)).toBe(1);
  await expect(page.locator('#status')).toHaveText('房間連線中');
  await page.clock.runFor(20000);
  await expect(page.locator('#status')).toHaveText('房間未連線');
  await expect(page.locator('#reconnect')).toBeVisible();
  await expect(page.locator('#start')).toBeDisabled();
  assert.equal(await page.evaluate(() => window.__socketAttempts), 6);
  await page.clock.runFor(30000);
  assert.equal(await page.evaluate(() => window.__socketAttempts), 6);
});

test('desktop/mobile long subtitles stay within viewport and keyboard controls remain usable', async t => {
  const {page} = await fixture(t);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({width, height: 844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await start(page);
  await page.locator('#fontSize').fill('56');
  await page.evaluate(() => window.__speech.emit('1234567890'.repeat(50)));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('#focusView').focus(); await page.keyboard.press('Enter');
  await expect(page.locator('#focusView')).toHaveAttribute('aria-pressed', 'true');
  assert.ok(await page.locator('.toolbar').evaluate(element => element.getBoundingClientRect().bottom <= innerHeight));
  await page.keyboard.press('Escape');
  await expect(page.locator('#focusView')).toHaveAttribute('aria-pressed', 'false');
  if (process.env.UI_SCREENSHOT_DIR) {
    await page.reload(); await start(page);
    await page.evaluate(() => {
      window.__speech.emit('願主的平安與你們同在。');
      window.__speech.emit('我們一同禱告，領受恩典。');
      window.__speech.emit('讓我們一起聆聽今天的信息。', false);
    });
    await page.setViewportSize({width: 1280, height: 900});
    await page.locator('#fontSize').fill('30');
    await page.screenshot({path: process.env.UI_SCREENSHOT_DIR + '/desktop.png', fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: process.env.UI_SCREENSHOT_DIR + '/mobile.png', fullPage: true});
    await page.locator('#focusView').click();
    await page.screenshot({path: process.env.UI_SCREENSHOT_DIR + '/mobile-focus.png', fullPage: true});
  }
});


test('screen wake lock follows the user control and is released when audio stops', async t => {
  const {page} = await fixture(t);
  await page.locator('#keepAwake').uncheck(); await start(page);
  assert.equal(await page.evaluate(() => window.__wakeRequests), 0);
  await page.locator('#keepAwake').check();
  await page.waitForFunction(() => window.__wakeRequests === 1);
  await page.locator('#stop').click();
  await page.waitForFunction(() => window.__wakeReleases === 1);
});

test('expired host session falls back to a usable personal mode', async t => {
  const {page} = await fixture(t); await hostRoom(page);
  await page.evaluate(() => { window.__savedRoom = sessionStorage.getItem('meetingCaptionRoom'); });
  await page.locator('#closeRoom').click(); await expect(page.locator('#status')).toHaveText('房間已結束');
  await page.evaluate(() => sessionStorage.setItem('meetingCaptionRoom', window.__savedRoom));
  await page.reload();
  await expect(page.locator('#message')).toContainText('先前房間已到期');
  await expect(page.locator('#personal')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#start')).toBeEnabled();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('meetingCaptionRoom') === null), true);
});
