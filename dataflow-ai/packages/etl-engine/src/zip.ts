import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

/**
 * Minimal ZIP reader for XLSX streaming: reads the central directory (a few KB) and streams single
 * entries from disk, inflating on the fly. Nothing is held in memory beyond one stream buffer.
 *
 * Decompression protection: the declared uncompressed sizes are checked against limits before
 * anything is inflated, and every entry is cut off if it inflates beyond what it declared.
 */
export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const MB = 1024 * 1024;
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
/** Total uncompressed size allowed for one workbook (XLSX_MAX_UNCOMPRESSED_MB, default 2048). */
export const XLSX_MAX_UNCOMPRESSED_BYTES = num(process.env.XLSX_MAX_UNCOMPRESSED_MB, 2048) * MB;
/** Largest plausible compression ratio for a real workbook (XLSX_MAX_COMPRESSION_RATIO, default 200). */
export const XLSX_MAX_COMPRESSION_RATIO = num(process.env.XLSX_MAX_COMPRESSION_RATIO, 200);

export class UnsafeArchiveError extends Error {}

export function readZipDirectory(path: string): ZipEntry[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new UnsafeArchiveError('Not a valid XLSX (ZIP) file: end of central directory not found');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new UnsafeArchiveError('ZIP64 workbooks are not supported');
    const cd = Buffer.alloc(cdSize);
    readSync(fd, cd, 0, cdSize, cdOffset);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new UnsafeArchiveError('Corrupt ZIP central directory');
      const flags = cd.readUInt16LE(p + 8);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      if (flags & 1) throw new UnsafeArchiveError('Encrypted workbooks are not supported');
      entries.push({
        name: cd.toString('utf8', p + 46, p + 46 + nameLen),
        method: cd.readUInt16LE(p + 10),
        compressedSize: cd.readUInt32LE(p + 20),
        uncompressedSize: cd.readUInt32LE(p + 24),
        localHeaderOffset: cd.readUInt32LE(p + 42),
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Rejects archives whose declared content is implausibly large or compressed (zip bombs). */
export function assertSafeArchive(entries: ZipEntry[]) {
  let total = 0;
  let compressed = 0;
  for (const e of entries) {
    total += e.uncompressedSize;
    compressed += e.compressedSize;
    if (e.method !== 0 && e.method !== 8) throw new UnsafeArchiveError(`Unsupported compression method ${e.method} in ${e.name}`);
  }
  if (total > XLSX_MAX_UNCOMPRESSED_BYTES)
    throw new UnsafeArchiveError(`Workbook expands to ${Math.round(total / MB)} MB, over the ${Math.round(XLSX_MAX_UNCOMPRESSED_BYTES / MB)} MB limit`);
  if (total > 100 * MB && total / Math.max(1, compressed) > XLSX_MAX_COMPRESSION_RATIO)
    throw new UnsafeArchiveError(`Workbook compression ratio ${Math.round(total / Math.max(1, compressed))}:1 looks like a decompression bomb`);
}

/** Streams one entry's uncompressed bytes from disk. Errors if it inflates beyond its declared size. */
export function openZipEntry(path: string, entry: ZipEntry): Readable {
  const fd = openSync(path, 'r');
  const head = Buffer.alloc(30);
  try {
    readSync(fd, head, 0, 30, entry.localHeaderOffset);
  } finally {
    closeSync(fd);
  }
  if (head.readUInt32LE(0) !== 0x04034b50) throw new UnsafeArchiveError(`Corrupt local header for ${entry.name}`);
  const start = entry.localHeaderOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const raw = createReadStream(path, { start, end: start + Math.max(0, entry.compressedSize - 1), highWaterMark: 256 * 1024 });
  if (entry.compressedSize === 0) {
    raw.destroy();
    return Readable.from([]);
  }
  let seen = 0;
  const limit = entry.uncompressedSize;
  const guard = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) cb(new UnsafeArchiveError(`${entry.name} inflates beyond its declared size (decompression bomb?)`));
      else cb(null, chunk);
    },
  });
  const inflated = entry.method === 8 ? raw.pipe(createInflateRaw()) : raw;
  inflated.on('error', (e: Error) => guard.destroy(e));
  raw.on('error', (e) => guard.destroy(e));
  return inflated.pipe(guard);
}
