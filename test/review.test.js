import test from 'node:test';
import assert from 'node:assert/strict';
import {MAX_DROPPED, createReviewer, fuseCaptions, reviewThreads} from '../public/review.js';
import {createTokenizer, remaining} from '../public/second-asr.js';

const terms = ['經綸', '挪亞', '生命線'];
test('the second recognizer wins, the first keeps its church terms, skipped speech and punctuation', () => {
  assert.equal(fuseCaptions('祝我們感謝你，今天早上。', '主我們感謝你今天早上', terms), '主我們感謝你，今天早上。');
  assert.equal(fuseCaptions('成就神的經綸。', '成就神的金輪', terms), '成就神的經綸。');
  assert.equal(fuseCaptions('成就神的金輪。', '成就神的經綸', terms), '成就神的經綸。');
  assert.equal(fuseCaptions('我們要看見，除去所有的遮蔽。', '我們要看見', terms), '我們要看見，除去所有的遮蔽。');
  assert.equal(fuseCaptions('我們愛主。', '我們都愛主啊', terms), '我們都愛主啊。');
  assert.equal(fuseCaptions('他，他在這裡', '他在這裡', terms), '他在這裡');
});
test('a review that is a different sentence or empty changes nothing', () => {
  assert.equal(fuseCaptions('今天我們來到第二篇。', '謝謝觀看請訂閱我的頻道', terms), '今天我們來到第二篇。');
  assert.equal(fuseCaptions('阿們。', '', terms), '阿們。');
  assert.equal(fuseCaptions('', '主啊', terms), '');
});
test('the rest of the draft continues after what was written', () => {
  assert.equal(remaining('祝我們感謝你今天', '主我們'), '感謝你今天');
  assert.equal(remaining('感謝你', ''), '感謝你');
  assert.equal(remaining('感謝你', '感謝你'), '');
});
test('byte-pair tokenizer: merges in rank order and restores the text', () => {
  const bytes = {}; let id = 0;
  for (let b = 0; b < 256; b++) bytes[String.fromCharCode((b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : 256 + [...Array(b).keys()].filter(c => !((c >= 33 && c <= 126) || (c >= 161 && c <= 172) || c >= 174)).length)] = id++;
  const t = createTokenizer({...bytes, ab: 256, abc: 257}, ['a b', 'ab c']);
  assert.deepEqual(t.encode('abc'), [257]); assert.deepEqual(t.encode('ab'), [256]);
  assert.equal(t.decode(t.encode('主耶穌 A1')), '主耶穌 A1');
});
test('only computers with room to spare review', () => {
  assert.equal(reviewThreads({hardwareConcurrency: 8, deviceMemory: 8}, true), 4);
  assert.equal(reviewThreads({hardwareConcurrency: 4}, true), 3);
  assert.equal(reviewThreads({hardwareConcurrency: 2, deviceMemory: 8}, true), 0);
  assert.equal(reviewThreads({hardwareConcurrency: 8, deviceMemory: 4}, true), 0);
  assert.equal(reviewThreads({hardwareConcurrency: 8, deviceMemory: 8}, false), 0);
});
function fakeReviewer() {
  const sent = [], reasons = [], worker = {postMessage: message => sent.push(message), terminate() { this.gone = true; }};
  const reviewer = createReviewer({}, {threads: 2, onOff: reason => reasons.push(reason), makeWorker: () => worker});
  return {reviewer, worker, sent, reasons, answer: data => worker.onmessage({data})};
}
test('lines are reviewed one at a time; a computer that falls behind stops reviewing', async () => {
  const {reviewer, worker, sent, reasons, answer} = fakeReviewer(), done = [];
  const add = n => reviewer.add(new Float32Array(16000 * 15), 'x' + n, text => done.push(text));
  add(0); assert.equal(sent.length, 0);  // not loaded yet
  const loading = reviewer.load(); answer({type: 'ready'}); await loading;
  add(1); add(2);
  assert.deepEqual(sent.filter(m => m.type === 'review').map(m => m.draft), ['x1']);
  answer({type: 'result', id: 1, text: 'y1'});
  assert.deepEqual(done, ['y1']); assert.equal(sent.at(-1).draft, 'x2');
  for (let n = 3; n < 3 + 3 + MAX_DROPPED; n++) add(n);
  assert.deepEqual(reasons, ['slow']); assert.equal(worker.gone, true); assert.equal(reviewer.active, false);
  await reviewer.idle();
});
test('the live captions come first', async () => {
  const {reviewer, sent, answer} = fakeReviewer(); let lag = 5;
  const loading = reviewer.load(); answer({type: 'ready'}); await loading;
  reviewer.watchLive(() => lag); reviewer.add(new Float32Array(16000), 'x', () => {});
  assert.equal(sent.length, 1);
  lag = 0; await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(sent.at(-1).type, 'review'); reviewer.close();
});
