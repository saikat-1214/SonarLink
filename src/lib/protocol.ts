/**
 * Packet framing, CRC-16-CCITT error detection, and Hamming(7,4) FEC.
 * Pure, deterministic TypeScript suitable for browser and node:test execution.
 */

export const PACKET_SYNC = 0xa5;
export const PACKET_VERSION = 0x01;
export const MAX_PAYLOAD_BYTES = 128;

export interface PacketHeader {
  sync: number;
  version: number;
  srcId: number;
  dstId: number;
  seq: number;
  ttl: number;
  encrypted: boolean;
  fecEnabled: boolean;
  payloadLength: number;
}

export interface DecodedPacket {
  header: PacketHeader;
  payload: Uint8Array;
  receivedCrc: number;
  computedCrc: number;
  crcValid: boolean;
  fecCorrectedBits: number;
  rawFrameBytes: Uint8Array;
}

export function bytesToBits(bytes: Uint8Array): number[] {
  const bits: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 7; b >= 0; b--) {
      bits.push((bytes[i] >> b) & 1);
    }
  }
  return bits;
}

export function bitsToBytes(bits: number[]): Uint8Array {
  const len = Math.floor(bits.length / 8);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | (bits[i * 8 + b] ? 1 : 0);
    }
    out[i] = val;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

export function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/**
 * Standard CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF).
 */
export function crc16Ccitt(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

/**
 * Hamming(7,4) encoder: maps 4 data bits [d1, d2, d3, d4] -> 7 bits [p1, p2, d1, p3, d2, d3, d4].
 */
export function hamming74EncodeBits(dataBits: number[]): number[] {
  const padded = dataBits.slice();
  while (padded.length % 4 !== 0) padded.push(0);

  const encoded: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    const d1 = padded[i];
    const d2 = padded[i + 1];
    const d3 = padded[i + 2];
    const d4 = padded[i + 3];
    const p1 = d1 ^ d2 ^ d4;
    const p2 = d1 ^ d3 ^ d4;
    const p3 = d2 ^ d3 ^ d4;
    encoded.push(p1, p2, d1, p3, d2, d3, d4);
  }
  return encoded;
}

/**
 * Hamming(7,4) decoder with single-bit syndrome error correction per 7-bit codeword.
 */
export function hamming74DecodeBits(encodedBits: number[]): {
  dataBits: number[];
  correctedCount: number;
} {
  const dataBits: number[] = [];
  let correctedCount = 0;
  const blocks = Math.floor(encodedBits.length / 7);

  for (let i = 0; i < blocks; i++) {
    const c = encodedBits.slice(i * 7, i * 7 + 7);
    const p1 = c[0];
    const p2 = c[1];
    const d1 = c[2];
    const p3 = c[3];
    const d2 = c[4];
    const d3 = c[5];
    const d4 = c[6];

    const s1 = p1 ^ d1 ^ d2 ^ d4;
    const s2 = p2 ^ d1 ^ d3 ^ d4;
    const s3 = p3 ^ d2 ^ d3 ^ d4;
    const syndrome = s1 + s2 * 2 + s3 * 4;

    if (syndrome >= 1 && syndrome <= 7) {
      c[syndrome - 1] ^= 1;
      correctedCount += 1;
    }

    dataBits.push(c[2], c[4], c[5], c[6]);
  }

  return { dataBits, correctedCount };
}

/**
 * Builds a framed binary packet:
 * [SYNC:1][VER:1][SRC:1][DST:1][SEQ:1][TTL:1][FLAGS:1][LEN:1][PAYLOAD:LEN][CRC16:2]
 */
export function buildPacketFrame(params: {
  srcId: number;
  dstId: number;
  seq: number;
  ttl: number;
  encrypted: boolean;
  fecEnabled: boolean;
  payload: Uint8Array;
}): { frameBytes: Uint8Array; crc: number; txBits: number[]; rawBits: number[] } {
  if (params.payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }

  const header = new Uint8Array(8);
  header[0] = PACKET_SYNC;
  header[1] = PACKET_VERSION;
  header[2] = params.srcId & 0xff;
  header[3] = params.dstId & 0xff;
  header[4] = params.seq & 0xff;
  header[5] = params.ttl & 0xff;
  header[6] = (params.encrypted ? 0x01 : 0x00) | (params.fecEnabled ? 0x02 : 0x00);
  header[7] = params.payload.length & 0xff;

  const body = new Uint8Array(header.length + params.payload.length);
  body.set(header, 0);
  body.set(params.payload, header.length);

  const crc = crc16Ccitt(body);
  const frameBytes = new Uint8Array(body.length + 2);
  frameBytes.set(body, 0);
  frameBytes[body.length] = (crc >> 8) & 0xff;
  frameBytes[body.length + 1] = crc & 0xff;

  const rawBits = bytesToBits(frameBytes);
  const txBits = params.fecEnabled ? hamming74EncodeBits(rawBits) : rawBits;

  return { frameBytes, crc, txBits, rawBits };
}

/**
 * Decodes received channel bits back into a structured packet with CRC check.
 */
export function parsePacketFrame(
  rxChannelBits: number[],
  fecEnabled: boolean
): DecodedPacket {
  let rawBits = rxChannelBits;
  let fecCorrectedBits = 0;

  if (fecEnabled) {
    const decoded = hamming74DecodeBits(rxChannelBits);
    rawBits = decoded.dataBits;
    fecCorrectedBits = decoded.correctedCount;
  }

  const frameBytes = bitsToBytes(rawBits);
  if (frameBytes.length < 10) {
    return {
      header: {
        sync: frameBytes[0] ?? 0,
        version: frameBytes[1] ?? 0,
        srcId: 0,
        dstId: 0,
        seq: 0,
        ttl: 0,
        encrypted: false,
        fecEnabled,
        payloadLength: 0,
      },
      payload: new Uint8Array(0),
      receivedCrc: 0,
      computedCrc: 0xffff,
      crcValid: false,
      fecCorrectedBits,
      rawFrameBytes: frameBytes,
    };
  }

  const flags = frameBytes[6];
  const declaredLen = frameBytes[7];
  const safeLen = Math.min(declaredLen, Math.max(0, frameBytes.length - 10));
  const payload = frameBytes.slice(8, 8 + safeLen);
  const bodyEnd = 8 + safeLen;
  const body = frameBytes.slice(0, bodyEnd);
  const receivedCrc =
    bodyEnd + 1 < frameBytes.length
      ? (frameBytes[bodyEnd] << 8) | frameBytes[bodyEnd + 1]
      : 0;
  const computedCrc = crc16Ccitt(body);
  const headerValid =
    frameBytes[0] === PACKET_SYNC &&
    frameBytes[1] === PACKET_VERSION &&
    declaredLen === safeLen &&
    frameBytes.length >= 10 + safeLen;

  return {
    header: {
      sync: frameBytes[0],
      version: frameBytes[1],
      srcId: frameBytes[2],
      dstId: frameBytes[3],
      seq: frameBytes[4],
      ttl: frameBytes[5],
      encrypted: (flags & 0x01) !== 0,
      fecEnabled: (flags & 0x02) !== 0,
      payloadLength: declaredLen,
    },
    payload,
    receivedCrc,
    computedCrc,
    crcValid: headerValid && receivedCrc === computedCrc,
    fecCorrectedBits,
    rawFrameBytes: frameBytes,
  };
}

export function computeBitErrorRate(txBits: number[], rxBits: number[]): {
  bitErrors: number;
  totalBits: number;
  ber: number;
} {
  const totalBits = Math.min(txBits.length, rxBits.length);
  if (totalBits === 0) {
    return { bitErrors: 0, totalBits: 0, ber: 1 };
  }
  let bitErrors = 0;
  for (let i = 0; i < totalBits; i++) {
    if (txBits[i] !== rxBits[i]) bitErrors++;
  }
  return {
    bitErrors,
    totalBits,
    ber: bitErrors / totalBits,
  };
}
