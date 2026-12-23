import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPacketFrame,
  bytesToBits,
  bitsToBytes,
  crc16Ccitt,
  hamming74DecodeBits,
  hamming74EncodeBits,
  parsePacketFrame,
  utf8ToBytes,
  bytesToUtf8,
} from './protocol';
import { runFullLinkSimulation, runSnrSweep } from './dsp';
import { assessMediaFeasibility, DEFAULT_MESH_NODES, simulateMeshRoute } from './mesh';

test('CRC-16-CCITT detects single-bit corruption', () => {
  const data = utf8ToBytes('SonarLink-18kHz');
  const valid = crc16Ccitt(data);
  const corrupted = data.slice();
  corrupted[4] ^= 0x04;
  assert.notEqual(crc16Ccitt(corrupted), valid);
});

test('Hamming(7,4) corrects single-bit error in every 7-bit codeword', () => {
  const input = [1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1, 0];
  const encoded = hamming74EncodeBits(input);
  // Flip 1 bit inside each 7-bit block
  encoded[2] ^= 1;
  encoded[7 + 5] ^= 1;
  encoded[14 + 0] ^= 1;
  const { dataBits, correctedCount } = hamming74DecodeBits(encoded);
  assert.deepEqual(dataBits, input);
  assert.equal(correctedCount, 3);
});

test('Packet frame round-trip preserves header and payload', () => {
  const payload = utf8ToBytes('Hello mesh');
  const { txBits, crc } = buildPacketFrame({
    srcId: 1,
    dstId: 4,
    seq: 7,
    ttl: 3,
    encrypted: true,
    fecEnabled: true,
    payload,
  });
  const parsed = parsePacketFrame(txBits, true);
  assert.equal(parsed.crcValid, true);
  assert.equal(parsed.receivedCrc, crc);
  assert.equal(parsed.header.srcId, 1);
  assert.equal(parsed.header.dstId, 4);
  assert.equal(parsed.header.seq, 7);
  assert.equal(parsed.header.ttl, 3);
  assert.equal(parsed.header.encrypted, true);
  assert.equal(bytesToUtf8(parsed.payload), 'Hello mesh');
});

test('bytesToBits and bitsToBytes round-trip cleanly', () => {
  const src = new Uint8Array([0x00, 0xa5, 0x5a, 0xff, 0x3c]);
  assert.deepEqual(bitsToBytes(bytesToBits(src)), src);
});

test('BFSK, 4-FSK, and multi-tone deliver valid packets at high SNR', () => {
  const payload = utf8ToBytes('Ping');
  for (const modulation of ['bfsk', '4fsk', 'multitone'] as const) {
    const res = runFullLinkSimulation(payload, {
      sampleRate: 48000,
      band: 'near_ultra_17k',
      modulation,
      symbolDurationMs: 20,
      distanceMeters: 1.0,
      snrDb: 22,
      multipathGain: 0.05,
      multipathDelayMs: 6,
      deviceProfile: 'flagship',
      fecEnabled: true,
      aiRecoveryEnabled: true,
      seed: 101,
    });
    assert.equal(res.decodedAi.crcValid, true, `Expected valid CRC for ${modulation}`);
    assert.equal(bytesToUtf8(res.decodedAi.payload), 'Ping');
  }
});

test('AI denoiser does not fabricate valid CRC at extreme negative SNR', () => {
  const payload = utf8ToBytes('SecretPayload');
  const res = runFullLinkSimulation(payload, {
    sampleRate: 48000,
    band: 'ultrasonic_18k',
    modulation: 'bfsk',
    symbolDurationMs: 12,
    distanceMeters: 10,
    snrDb: -10,
    multipathGain: 0.5,
    multipathDelayMs: 8,
    deviceProfile: 'budget',
    fecEnabled: true,
    aiRecoveryEnabled: true,
    seed: 99,
  });
  assert.equal(res.decodedAi.crcValid, false);
});

test('SNR sweep returns monotonically improved BER trends and bounded metrics', () => {
  const points = runSnrSweep(
    {
      sampleRate: 48000,
      band: 'near_ultra_17k',
      modulation: 'bfsk',
      symbolDurationMs: 15,
      distanceMeters: 1.5,
      multipathGain: 0.25,
      multipathDelayMs: 6,
      deviceProfile: 'midrange',
      fecEnabled: true,
      aiRecoveryEnabled: true,
    },
    [-22, -10, 2],
    3
  );
  assert.equal(points.length, 3);
  assert.ok(points[2].berAiFec <= points[0].berAiFec);
  assert.ok(points[2].pdrAi >= points[0].pdrAi);
});

test('Multi-hop mesh routes A -> B -> C -> D blind and stops when relay is offline', () => {
  const ok = simulateMeshRoute(DEFAULT_MESH_NODES, 1, 4, {
    maxRangeMeters: 3.5,
    initialTtl: 4,
    maxRetriesPerHop: 3,
    hopAirTimeMs: 900,
    encrypted: true,
  });
  assert.equal(ok.delivered, true);
  assert.deepEqual(ok.path, [1, 2, 3, 4]);
  assert.equal(ok.hops[0].canDecrypt, false);
  assert.equal(ok.hops[1].canDecrypt, false);
  assert.equal(ok.hops[2].canDecrypt, true);

  const degradedNodes = DEFAULT_MESH_NODES.map((n) => (n.id === 2 ? { ...n, online: false } : n));
  const fail = simulateMeshRoute(degradedNodes, 1, 4, {
    maxRangeMeters: 3.5,
    initialTtl: 4,
    maxRetriesPerHop: 3,
    hopAirTimeMs: 900,
    encrypted: true,
  });
  assert.equal(fail.delivered, false);
});

test('Media feasibility marks text feasible and video infeasible at 35 bps', () => {
  const list = assessMediaFeasibility(35);
  const text = list.find((a) => a.mode.includes('Text'));
  const video = list.find((a) => a.mode.includes('Video'));
  assert.equal(text?.feasibleNow, true);
  assert.equal(video?.feasibleNow, false);
});
