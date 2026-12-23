/**
 * Multi-hop ultrasonic mesh routing logic (A -> B -> C -> D).
 * Enforces TTL decrement, seen-packet deduplication, distance cutoff,
 * zero-knowledge relay forwarding, and honest acoustic voice/video math.
 */

export interface MeshNode {
  id: number;
  name: string;
  role: 'source' | 'relay' | 'destination';
  x: number; // meters in 2D lab floor
  y: number;
  online: boolean;
  noiseFloorDb: number;
}

export interface MeshHopTrace {
  fromId: number;
  toId: number;
  fromName: string;
  toName: string;
  distanceMeters: number;
  ttlRemaining: number;
  linkQualityPct: number;
  retriesUsed: number;
  latencyMs: number;
  delivered: boolean;
  canDecrypt: boolean;
  statusNote: string;
}

export interface MeshRouteResult {
  delivered: boolean;
  path: number[];
  hops: MeshHopTrace[];
  totalLatencyMs: number;
  totalRetries: number;
  failureReason: string | null;
}

export const DEFAULT_MESH_NODES: MeshNode[] = [
  { id: 1, name: 'Phone A', role: 'source', x: 0.8, y: 2.0, online: true, noiseFloorDb: 48 },
  { id: 2, name: 'Phone B', role: 'relay', x: 3.4, y: 1.5, online: true, noiseFloorDb: 52 },
  { id: 3, name: 'Phone C', role: 'relay', x: 6.1, y: 2.4, online: true, noiseFloorDb: 54 },
  { id: 4, name: 'Phone D', role: 'destination', x: 8.8, y: 1.9, online: true, noiseFloorDb: 50 },
];

export function distanceBetween(a: MeshNode, b: MeshNode): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Estimates single-hop link delivery probability from distance and ambient noise floor.
 */
export function estimateHopQualityPct(distanceMeters: number, maxRangeMeters: number, rxNoiseDb: number): number {
  if (distanceMeters > maxRangeMeters) return 0;
  const distFactor = Math.max(0, 1 - Math.pow(distanceMeters / maxRangeMeters, 1.85));
  const noisePenalty = Math.max(0, (rxNoiseDb - 45) * 0.011);
  return Math.round(Math.max(0, Math.min(99, (distFactor - noisePenalty) * 100)));
}

/**
 * Finds shortest multi-hop path using BFS over online nodes within maxRangeMeters.
 */
export function simulateMeshRoute(
  nodes: MeshNode[],
  srcId: number,
  dstId: number,
  options: {
    maxRangeMeters: number;
    initialTtl: number;
    maxRetriesPerHop: number;
    hopAirTimeMs: number;
    encrypted: boolean;
  }
): MeshRouteResult {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const src = byId.get(srcId);
  const dst = byId.get(dstId);
  if (!src || !dst || !src.online || !dst.online) {
    return {
      delivered: false,
      path: [],
      hops: [],
      totalLatencyMs: 0,
      totalRetries: 0,
      failureReason: 'Source or destination device is offline.',
    };
  }

  // BFS shortest hop path respecting online status and acoustic range
  const queue: number[][] = [[srcId]];
  const visited = new Set<number>([srcId]);
  let foundPath: number[] | null = null;

  while (queue.length > 0) {
    const path = queue.shift()!;
    const currentId = path[path.length - 1];
    if (currentId === dstId) {
      foundPath = path;
      break;
    }
    if (path.length - 1 >= options.initialTtl) continue;

    const currentNode = byId.get(currentId)!;
    for (const candidate of nodes) {
      if (!candidate.online || visited.has(candidate.id)) continue;
      const d = distanceBetween(currentNode, candidate);
      if (d <= options.maxRangeMeters) {
        visited.add(candidate.id);
        queue.push([...path, candidate.id]);
      }
    }
  }

  if (!foundPath) {
    return {
      delivered: false,
      path: [],
      hops: [],
      totalLatencyMs: 0,
      totalRetries: 0,
      failureReason: `No reachable path within ${options.maxRangeMeters.toFixed(1)} m acoustic range or TTL ${options.initialTtl}.`,
    };
  }

  const hops: MeshHopTrace[] = [];
  let ttl = options.initialTtl;
  let totalLatencyMs = 0;
  let totalRetries = 0;
  let deliveredAll = true;

  for (let i = 0; i < foundPath.length - 1; i++) {
    const from = byId.get(foundPath[i])!;
    const to = byId.get(foundPath[i + 1])!;
    const dist = distanceBetween(from, to);
    const qualityPct = estimateHopQualityPct(dist, options.maxRangeMeters, to.noiseFloorDb);
    ttl -= 1;

    // Deterministic expected ARQ retries from link quality
    let retriesUsed = 0;
    if (qualityPct < 78) retriesUsed = 1;
    if (qualityPct < 52) retriesUsed = 2;
    if (qualityPct < 30) retriesUsed = 3;

    const propMs = (dist / 343) * 1000;
    const csmaBackoffMs = i > 0 ? 45 : 0; // Half-duplex collision avoidance window
    const ackWindowMs = 85;
    const hopSuccess = qualityPct >= 22 && retriesUsed <= options.maxRetriesPerHop;
    const hopLatency =
      Math.round(
        (options.hopAirTimeMs + propMs + ackWindowMs) * (1 + Math.min(retriesUsed, options.maxRetriesPerHop)) +
          csmaBackoffMs
      );

    totalLatencyMs += hopLatency;
    totalRetries += Math.min(retriesUsed, options.maxRetriesPerHop);

    const isDestination = to.id === dstId;
    hops.push({
      fromId: from.id,
      toId: to.id,
      fromName: from.name,
      toName: to.name,
      distanceMeters: Number(dist.toFixed(2)),
      ttlRemaining: ttl,
      linkQualityPct: qualityPct,
      retriesUsed: Math.min(retriesUsed, options.maxRetriesPerHop),
      latencyMs: hopLatency,
      delivered: hopSuccess,
      canDecrypt: isDestination || !options.encrypted,
      statusNote: hopSuccess
        ? isDestination
          ? options.encrypted
            ? 'Destination verified CRC-16 and decrypted payload'
            : 'Destination received unencrypted payload'
          : options.encrypted
          ? 'Relay checked CRC-16 and forwarded ciphertext blind'
          : 'Relay forwarded plaintext packet'
        : 'Exceeded ARQ retry limit under acoustic attenuation',
    });

    if (!hopSuccess) {
      deliveredAll = false;
      break;
    }
  }

  return {
    delivered: deliveredAll,
    path: foundPath,
    hops,
    totalLatencyMs,
    totalRetries,
    failureReason: deliveredAll ? null : 'Packet dropped when a relay hop exceeded ARQ retries.',
  };
}

export interface BandwidthAssessment {
  mode: string;
  requiredBps: number;
  maxAcceptableLatencyMs: number;
  feasibleNow: boolean;
  ratioOfCurrentLink: number;
  verdict: string;
}

/**
 * Honest Shannon/throughput feasibility comparison for text, voice, and video.
 */
export function assessMediaFeasibility(achievedBps: number): BandwidthAssessment[] {
  const safeBps = Math.max(1, achievedBps);
  const targets = [
    {
      mode: 'Short Encrypted Text (16–64 B)',
      requiredBps: 15,
      maxAcceptableLatencyMs: 8000,
    },
    {
      mode: 'Ultra-Low Codec2 Voice (700 bps)',
      requiredBps: 700,
      maxAcceptableLatencyMs: 400,
    },
    {
      mode: 'Narrowband Voice (4.8 kbps)',
      requiredBps: 4800,
      maxAcceptableLatencyMs: 250,
    },
    {
      mode: 'Low-Res Video 160x120 @ 5 fps',
      requiredBps: 32000,
      maxAcceptableLatencyMs: 200,
    },
  ];

  return targets.map((t) => {
    const ratio = safeBps / t.requiredBps;
    const feasibleNow = ratio >= 1.0 && t.requiredBps <= 1500;
    let verdict = 'Not currently feasible over standard phone near-ultrasonic links.';
    if (t.requiredBps <= 100) {
      verdict = 'Feasible today for offline multi-hop messaging with CRC + ARQ.';
    } else if (t.requiredBps <= 800) {
      verdict = ratio >= 1 ? 'Research frontier: half-duplex push-to-talk only, very high latency over hops.' : 'Needs higher-order OFDM and strong SNR to sustain real-time frames.';
    } else if (t.requiredBps <= 5000) {
      verdict = 'Requires external ultrasonic transducers or wider bandwidth (>6 kHz) with minimal noise.';
    } else {
      verdict = 'Impractical with ~2 kHz usable smartphone near-ultrasonic bandwidth (Shannon limit).';
    }
    return {
      ...t,
      feasibleNow,
      ratioOfCurrentLink: Number(ratio.toFixed(2)),
      verdict,
    };
  });
}
