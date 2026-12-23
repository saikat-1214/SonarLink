import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeLiveFrame,
  LIVE_BANDS,
  LiveAcousticReceiver,
  synthesizeLiveAudio,
  type LiveDecodedPacket,
} from './liveModem';
import { bytesToUtf8, utf8ToBytes } from './protocol';

function feedInChunks(rx: LiveAcousticReceiver, pcm: Float32Array, chunkSize = 4096): void {
  for (let i = 0; i < pcm.length; i += chunkSize) {
    rx.pushSamples(pcm.slice(i, i + chunkSize));
  }
}

test('LiveAcousticReceiver decodes audible packet over delayed noisy PCM stream', () => {
  const spec = LIVE_BANDS.audible;
  const sr = 48000;
  const msg = 'HELLO PHONE 2';
  const { channelBits } = encodeLiveFrame({
    srcId: 1,
    dstId: 4,
    seq: 9,
    ttl: 3,
    encrypted: false,
    payload: utf8ToBytes(msg),
  });
  const tx = synthesizeLiveAudio(channelBits, sr, spec, 0.85);

  // Add realistic 180 ms random offset + room noise + attenuation (simulates air gap)
  const padStart = Math.floor(sr * 0.18);
  const padEnd = Math.floor(sr * 0.25);
  const air = new Float32Array(padStart + tx.length + padEnd);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < air.length; i++) {
    const sig = i >= padStart && i < padStart + tx.length ? tx[i - padStart] * 0.28 : 0;
    const noise = (rand() - 0.5) * 0.04;
    air[i] = sig + noise;
  }

  let received: LiveDecodedPacket | null = null;
  const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
    if (ev.type === 'packet' && ev.packet) received = ev.packet;
  });

  feedInChunks(rx, air, 4096);

  assert.ok(received !== null, 'Expected receiver to detect chirp and emit packet');
  const pkt = received as LiveDecodedPacket;
  assert.equal(pkt.crcValid, true);
  assert.equal(pkt.meta.srcId, 1);
  assert.equal(pkt.meta.dstId, 4);
  assert.equal(pkt.meta.seq, 9);
  assert.equal(pkt.meta.ttl, 3);
  assert.equal(bytesToUtf8(pkt.payload), msg);
});

test('LiveAcousticReceiver decodes near-ultrasonic 18.2 kHz packet with low-band speech interference', () => {
  const spec = LIVE_BANDS.near_ultra;
  const sr = 48000;
  const msg = 'OFFLINE';
  const { channelBits } = encodeLiveFrame({
    srcId: 1,
    dstId: 2,
    seq: 3,
    ttl: 2,
    encrypted: false,
    payload: utf8ToBytes(msg),
  });
  const tx = synthesizeLiveAudio(channelBits, sr, spec, 0.85);

  const padStart = Math.floor(sr * 0.11);
  const padEnd = Math.floor(sr * 0.22);
  const air = new Float32Array(padStart + tx.length + padEnd);
  for (let i = 0; i < air.length; i++) {
    const t = i / sr;
    const sig = i >= padStart && i < padStart + tx.length ? tx[i - padStart] * 0.3 : 0;
    // Strong 400 Hz speech/HVAC rumble
    const rumble = 0.25 * Math.sin(2 * Math.PI * 400 * t);
    air[i] = sig + rumble;
  }

  let received: LiveDecodedPacket | null = null;
  const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
    if (ev.type === 'packet' && ev.packet) received = ev.packet;
  });

  feedInChunks(rx, air, 4096);

  assert.ok(received !== null, 'Expected receiver to lock onto 18.2 kHz chirp despite low-band rumble');
  const pkt = received as LiveDecodedPacket;
  assert.equal(pkt.crcValid, true);
  assert.equal(bytesToUtf8(pkt.payload), msg);
});

test('LiveAcousticReceiver rejects corrupted frame instead of silently accepting garbage', () => {
  const spec = LIVE_BANDS.audible;
  const sr = 48000;
  const { channelBits } = encodeLiveFrame({
    srcId: 1,
    dstId: 4,
    seq: 5,
    ttl: 3,
    encrypted: false,
    payload: utf8ToBytes('CHECK'),
  });
  // Flip many bits inside payload so Hamming cannot fix them
  const damaged = channelBits.slice();
  for (let i = 100; i < 145; i++) damaged[i] ^= 1;

  const tx = synthesizeLiveAudio(damaged, sr, spec, 0.85);
  const padEnd = Math.floor(sr * 0.2);
  const air = new Float32Array(tx.length + padEnd);
  air.set(tx, 0);

  let received: LiveDecodedPacket | null = null;
  const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
    if (ev.type === 'packet' && ev.packet) received = ev.packet;
  });
  feedInChunks(rx, air, 4096);

  assert.ok(received !== null);
  assert.equal((received as LiveDecodedPacket).crcValid, false);
});
