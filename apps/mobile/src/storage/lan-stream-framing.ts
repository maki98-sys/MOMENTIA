import type { LanSecureEnvelope } from './lan-secure-channel';

const MAX_FRAME_BYTES = 384 * 1024;
const MAX_BUFFER_BYTES = 4 * (MAX_FRAME_BYTES + 4);
const HEADER_BYTES = 4;

export type LanStreamFrameErrorCode =
  | 'FRAME_TOO_LARGE'
  | 'INVALID_FRAME_LENGTH'
  | 'INVALID_FRAME_JSON'
  | 'INVALID_FRAME_ENVELOPE'
  | 'DECODER_CLOSED';

export class LanStreamFrameError extends Error {
  constructor(public readonly code: LanStreamFrameErrorCode, message: string) {
    super(message);
    this.name = 'LanStreamFrameError';
  }
}

function concatenate(left: Uint8Array, right: Uint8Array): Uint8Array {
  const result = new Uint8Array(left.length + right.length);
  result.set(left, 0);
  result.set(right, left.length);
  return result;
}

function isEnvelope(value: unknown): value is LanSecureEnvelope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return candidate.version === 1
    && typeof candidate.from === 'string'
    && typeof candidate.to === 'string'
    && typeof candidate.sequence === 'string'
    && typeof candidate.ciphertext === 'string';
}

/**
 * Adds a four-byte unsigned big-endian length prefix to one encrypted envelope.
 * The returned bytes are suitable for a TCP byte stream; they are not plaintext.
 */
export function encodeLanStreamFrame(envelope: LanSecureEnvelope): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify(envelope));
  if (payload.length === 0 || payload.length > MAX_FRAME_BYTES) {
    throw new LanStreamFrameError('FRAME_TOO_LARGE', 'El frame LAN excede el límite permitido.');
  }
  const framed = new Uint8Array(HEADER_BYTES + payload.length);
  new DataView(framed.buffer).setUint32(0, payload.length, false);
  framed.set(payload, HEADER_BYTES);
  return framed;
}

/**
 * Incremental TCP stream decoder. It handles fragmented headers/payloads and
 * multiple frames in a single socket data event. Any malformed frame poisons
 * the decoder; callers must close the socket rather than attempt resynchronization.
 */
export class LanStreamFrameDecoder {
  private buffer: Uint8Array = new Uint8Array(0);
  private closed = false;
  private failed = false;

  push(chunk: Uint8Array): LanSecureEnvelope[] {
    if (this.closed || this.failed) {
      throw new LanStreamFrameError('DECODER_CLOSED', 'El decodificador del canal LAN está cerrado.');
    }
    if (!(chunk instanceof Uint8Array)) {
      this.failed = true;
      throw new LanStreamFrameError('INVALID_FRAME_LENGTH', 'Los datos recibidos del canal LAN no son bytes.');
    }
    if (chunk.length === 0) return [];
    if (this.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
      this.failed = true;
      this.buffer.fill(0);
      this.buffer = new Uint8Array(0);
      throw new LanStreamFrameError('FRAME_TOO_LARGE', 'El búfer TCP LAN excede el límite permitido.');
    }

    this.buffer = concatenate(this.buffer, chunk);
    const frames: LanSecureEnvelope[] = [];
    let offset = 0;

    while (this.buffer.length - offset >= HEADER_BYTES) {
      const length = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset + offset,
        HEADER_BYTES,
      ).getUint32(0, false);
      if (length < 1 || length > MAX_FRAME_BYTES) {
        this.fail();
        throw new LanStreamFrameError('INVALID_FRAME_LENGTH', 'La longitud del frame TCP LAN no es válida.');
      }
      if (this.buffer.length - offset - HEADER_BYTES < length) break;

      const start = offset + HEADER_BYTES;
      const end = start + length;
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(this.buffer.subarray(start, end)));
      } catch {
        this.fail();
        throw new LanStreamFrameError('INVALID_FRAME_JSON', 'El frame TCP LAN no contiene JSON UTF-8 válido.');
      }
      if (!isEnvelope(decoded)) {
        this.fail();
        throw new LanStreamFrameError('INVALID_FRAME_ENVELOPE', 'El frame TCP LAN no tiene la estructura cifrada esperada.');
      }
      frames.push(decoded);
      offset = end;
    }

    if (offset > 0) this.buffer = this.buffer.slice(offset);
    return frames;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer.fill(0);
    this.buffer = new Uint8Array(0);
  }

  private fail(): void {
    this.failed = true;
    this.buffer.fill(0);
    this.buffer = new Uint8Array(0);
  }
}
