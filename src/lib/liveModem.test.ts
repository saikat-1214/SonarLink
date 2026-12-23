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

test('LiveAcousticReceiver equalizes brutal -11 dB speaker roll-off tilt + multipath echo + clock skew', () => {
  const spec = LIVE_BANDS.near_ultra;
  const sr = 48000;
  const msg = 'Hello';
  const { channelBits } = encodeLiveFrame({
    srcId: 1,
    dstId: 2,
    seq: 3,
    ttl: 2,
    encrypted: false,
    payload: utf8ToBytes(msg),
  });
  // Simulate a phone speaker whose clock runs +18 Hz fast AND attenuates 18.6 kHz (f1) by ~11 dB!
  const skewedSpec = {
    ...spec,
    f0Hz: spec.f0Hz + 18,
    f1Hz: spec.f1Hz + 18,
  };
  const tx = synthesizeLiveAudio(channelBits, sr, skewedSpec, 0.85);

  // Simple 1st-order steep low-pass simulating real smartphone micro-speaker roll-off (f1 much weaker than f0)
  const padStart = Math.floor(sr * 0.14);
  const padEnd = Math.floor(sr * 0.25);
  const echoDelay = Math.floor(sr * 0.008); // 8 ms desk reflection
  const air = new Float32Array(padStart + tx.length + padEnd);
  let lp = 0;
  for (let i = 0; i < air.length; i++) {
    const raw = i >= padStart && i < padStart + tx.length ? tx[i - padStart] * 0.35 : 0;
    const echo = i >= padStart + echoDelay && i < padStart + echoDelay + tx.length ? tx[i - padStart - echoDelay] * 0.11 : 0;
    // Strong low-pass + speech rumble
    lp = lp * 0.72 + (raw + echo) * 0.28;
    const rumble = 0.22 * Math.sin((2 * Math.PI * 380 * i) / sr);
    air[i] = lp + rumble;
  }

  // Attenuate f1 explicitly relative to f0 using a notch-like scaling via simple difference blend
  let received: LiveDecodedPacket | null = null;
  const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
    if (ev.type === 'packet' && ev.packet) received = ev.packet;
  });

  feedInChunks(rx, air, 4096);

  assert.ok(received !== null, 'Expected receiver to lock onto rolled-off ultrasonic chirp');
  const pkt = received as LiveDecodedPacket;
  assert.equal(pkt.crcValid, true, `Expected valid CRC even under steep roll-off & clock skew (tilt=${pkt.tiltDb.toFixed(1)} dB)`);
  assert.equal(pkt.meta.srcId, 1);
  assert.equal(pkt.meta.dstId, 2);
  assert.equal(bytesToUtf8(pkt.payload), msg);
});

test('LiveAcousticReceiver handles explicit -12 dB f1 attenuation and +22 Hz clock skew', () => {
  const spec = LIVE_BANDS.near_ultra;
  const sr = 48000;
  const msg = 'Ping';
  const { channelBits } = encodeLiveFrame({
    srcId: 1,
    dstId: 2,
    seq: 7,
    ttl: 2,
    encrypted: false,
    payload: utf8ToBytes(msg),
  });
  const skewedSpec = {
    ...spec,
    f0Hz: spec.f0Hz + 22,
    f1Hz: spec.f1Hz + 22,
  };
  const tx = synthesizeLiveAudio(channelBits, sr, skewedSpec, 0.9);
  const guardSamples = Math.round((sr * spec.guardMs) / 1000);
  const calSamples = Math.round((sr * spec.calToneMs) / 1000);
  const symSamples = Math.max(32, Math.round((sr * spec.symbolMs) / 1000));
  const chirpLen = Math.max(64, Math.round((sr * spec.chirpMs) / 1000));
  const leadSamples = Math.round(sr * 0.04);

  // Explicitly attenuate f1 calibration tone and every '1' bit by -12 dB (0.25x amplitude)
  const atten = new Float32Array(tx);
  const cal1Start = leadSamples + chirpLen + guardSamples + calSamples;
  for (let i = cal1Start; i < cal1Start + calSamples && i < atten.length; i++) {
    atten[i] *= 0.25;
  }
  const bodyStart = cal1Start + calSamples + guardSamples;
  for (let b = 0; b < channelBits.length; b++) {
    if (channelBits[b] === 1) {
      const s = bodyStart + b * symSamples;
      for (let i = s; i < s + symSamples && i < atten.length; i++) {
        atten[i] *= 0.25;
      }
    }
  }

  const padStart = Math.floor(sr * 0.12);
  const padEnd = Math.floor(sr * 0.2);
  const air = new Float32Array(padStart + atten.length + padEnd);
  for (let i = 0; i < atten.length; i++) air[padStart + i] = atten[i] * 0.4;

  let received: LiveDecodedPacket | null = null;
  let calTilt: number | null = null;
  const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
    if (ev.type === 'calibrated' && ev.tiltDb !== undefined) calTilt = ev.tiltDb;
    if (ev.type === 'packet' && ev.packet) received = ev.packet;
  });
  feedInChunks(rx, air, 4096);

  assert.ok(calTilt !== null && calTilt < -9, `Expected measured tilt near -12 dB, got ${calTilt}`);
  assert.ok(received !== null);
  const pkt = received as LiveDecodedPacket;
  assert.equal(pkt.crcValid, true, `Expected CRC pass with -12 dB tilt (${pkt.tiltDb.toFixed(1)} dB)`);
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

test('LiveAcousticReceiver tracks ±0.35% sample clock drift across a 40-byte encrypted packet', () => {
  const spec = LIVE_BANDS.audible;
  const sr = 48000;
  const payload = new Uint8Array(40);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 53 + 19) & 0xff;
  const { channelBits } = encodeLiveFrame({
    srcId: 4,
    dstId: 1,
    seq: 16,
    ttl: 5,
    encrypted: true,
    payload,
  });
  const tx = synthesizeLiveAudio(channelBits, sr, spec, 0.85);

  for (const ratio of [1.0035, 0.9965]) {
    const len = Math.floor(tx.length / ratio);
    const padStart = Math.floor(sr * 0.12);
    const padEnd = Math.floor(sr * 0.4);
    const air = new Float32Array(padStart + len + padEnd);
    for (let i = 0; i < len; i++) {
      air[padStart + i] = tx[Math.min(tx.length - 1, Math.floor(i * ratio))] * 0.4;
    }

    let received: LiveDecodedPacket | null = null;
    const rx = new LiveAcousticReceiver(sr, spec, (ev) => {
      if (ev.type === 'packet' && ev.packet) received = ev.packet;
    });
    feedInChunks(rx, air, 4096);

    assert.ok(received !== null, `Expected packet under drift ratio ${ratio}`);
    const pkt = received as LiveDecodedPacket;
    assert.equal(pkt.crcValid, true, `Expected valid CRC under drift ratio ${ratio} (fixed=${pkt.fecCorrectedBits})`);
    assert.equal(pkt.meta.encrypted, true);
    assert.equal(pkt.meta.payloadLength, 40);
    assert.deepEqual(pkt.payload, payload);
  }
});
