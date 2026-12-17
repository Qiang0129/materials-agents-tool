import { UPLOAD_CONFIG } from "./constants.js";

const B64_STEP = 0x8000;
const MAX_IPC_FRAMES = 256;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += B64_STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + B64_STEP));
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface ChunkFramePacket {
  frameIndex: number;
  totalFrames: number;
  base64: string;
  totalBytes?: number;
}

export function splitBytesToBase64Frames(
  bytes: Uint8Array,
  frameSizeBytes: number = UPLOAD_CONFIG.ipcFrameSizeBytes
): ChunkFramePacket[] {
  const safeFrameSize = Math.max(1024, Math.floor(frameSizeBytes));
  if (bytes.byteLength === 0) {
    return [{ frameIndex: 0, totalFrames: 1, base64: "", totalBytes: 0 }];
  }
  const totalFrames = Math.ceil(bytes.byteLength / safeFrameSize);
  const out: ChunkFramePacket[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const start = i * safeFrameSize;
    const end = Math.min(bytes.byteLength, start + safeFrameSize);
    out.push({
      frameIndex: i,
      totalFrames,
      base64: uint8ArrayToBase64(bytes.subarray(start, end)),
      totalBytes: bytes.byteLength
    });
  }
  return out;
}

interface PendingFrameGroup {
  totalFrames: number;
  expectedTotalBytes: number | null;
  receivedCount: number;
  frames: Array<Uint8Array | null>;
}

/**
 * Reassembles <= 1 MiB MV3 Port sub-frames into a single contiguous chunk Uint8Array.
 * Safe against out-of-order and duplicate frames; validates declared frame/byte counts.
 */
export class ChunkFrameAssembler {
  private readonly groups = new Map<string, PendingFrameGroup>();

  push(key: string, packet: ChunkFramePacket): { done: false } | { done: true; bytes: Uint8Array } {
    const totalFrames = Math.floor(Number(packet.totalFrames));
    const frameIndex = Math.floor(Number(packet.frameIndex));
    if (!Number.isInteger(totalFrames) || totalFrames < 1 || totalFrames > MAX_IPC_FRAMES) {
      this.groups.delete(key);
      throw new Error(`非法分片子帧总数（${String(packet.totalFrames)}）`);
    }
    if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= totalFrames) {
      this.groups.delete(key);
      throw new Error(`非法分片子帧索引（${String(packet.frameIndex)} / ${totalFrames}）`);
    }

    let decoded: Uint8Array;
    try {
      decoded = base64ToUint8Array(String(packet.base64 || ""));
    } catch {
      this.groups.delete(key);
      throw new Error(`分片子帧 ${frameIndex + 1}/${totalFrames} Base64 解码失败`);
    }

    const declaredTotalBytes =
      typeof packet.totalBytes === "number" && Number.isFinite(packet.totalBytes) && packet.totalBytes >= 0
        ? Math.floor(packet.totalBytes)
        : null;

    if (totalFrames === 1) {
      this.groups.delete(key);
      if (declaredTotalBytes !== null && decoded.byteLength !== declaredTotalBytes) {
        throw new Error(`分片字节长度不一致（收到 ${decoded.byteLength}，预期 ${declaredTotalBytes}）`);
      }
      return { done: true, bytes: decoded };
    }

    let group = this.groups.get(key);
    if (!group || group.totalFrames !== totalFrames) {
      group = {
        totalFrames,
        expectedTotalBytes: declaredTotalBytes,
        receivedCount: 0,
        frames: new Array<Uint8Array | null>(totalFrames).fill(null)
      };
      this.groups.set(key, group);
    } else if (group.expectedTotalBytes === null && declaredTotalBytes !== null) {
      group.expectedTotalBytes = declaredTotalBytes;
    }

    if (group.frames[frameIndex] === null) {
      group.frames[frameIndex] = decoded;
      group.receivedCount++;
    }

    if (group.receivedCount < group.totalFrames) {
      return { done: false };
    }

    this.groups.delete(key);
    let actualTotal = 0;
    for (const part of group.frames) {
      actualTotal += part ? part.byteLength : 0;
    }
    if (group.expectedTotalBytes !== null && actualTotal !== group.expectedTotalBytes) {
      throw new Error(`分片组装字节数不一致（收到 ${actualTotal}，预期 ${group.expectedTotalBytes}）`);
    }

    const merged = new Uint8Array(actualTotal);
    let offset = 0;
    for (const part of group.frames) {
      if (!part) continue;
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return { done: true, bytes: merged };
  }

  delete(key: string): void {
    this.groups.delete(key);
  }

  clear(): void {
    this.groups.clear();
  }

  get activeGroupCount(): number {
    return this.groups.size;
  }
}
