import test from 'node:test';
import assert from 'node:assert/strict';
import { downmixToMono, fitTextToAcousticBytes, linearResample } from './speech';

test('fitTextToAcousticBytes preserves short text and normalizes whitespace', () => {
  const res = fitTextToAcousticBytes('  Hello   gate   4!  ', 68);
  assert.equal(res.text, 'Hello gate 4!');
  assert.equal(res.truncated, false);
  assert.equal(res.byteLength, 13);
});

test('fitTextToAcousticBytes truncates cleanly at word boundary without exceeding UTF-8 byte budget', () => {
  const input = 'Please meet me near the main library entrance in ten minutes ok thanks';
  const res = fitTextToAcousticBytes(input, 28);
  assert.equal(res.truncated, true);
  assert.ok(res.byteLength <= 28);
  assert.equal(res.text.endsWith(' '), false);
  assert.equal(res.text, 'Please meet me near the main');
});

test('fitTextToAcousticBytes never splits multi-byte UTF-8 characters', () => {
  const input = 'Hi 🚀🔥✨ world';
  const res = fitTextToAcousticBytes(input, 11);
  assert.ok(res.byteLength <= 11);
  assert.equal(res.truncated, true);
  // Ensure resulting string encodes/decodes cleanly without replacement char
  const roundtrip = new TextDecoder().decode(new TextEncoder().encode(res.text));
  assert.equal(roundtrip, res.text);
  assert.equal(res.text.includes('\uFFFD'), false);
});

test('downmixToMono averages multi-channel buffers correctly', () => {
  const left = new Float32Array([1, 0, -1, 0.5]);
  const right = new Float32Array([0, 1, 1, -0.5]);
  const mono = downmixToMono([left, right]);
  assert.equal(mono.length, 4);
  assert.ok(Math.abs(mono[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(mono[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(mono[2] - 0.0) < 1e-6);
  assert.ok(Math.abs(mono[3] - 0.0) < 1e-6);
});

test('linearResample converts 48 kHz length to 16 kHz cleanly', () => {
  const src = new Float32Array(480);
  for (let i = 0; i < src.length; i++) src[i] = Math.sin((2 * Math.PI * 1000 * i) / 48000);
  const dst = linearResample(src, 48000, 16000);
  assert.equal(dst.length, 160);
  assert.ok(Number.isFinite(dst[80]));
});
