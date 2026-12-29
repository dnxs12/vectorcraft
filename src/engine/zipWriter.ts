// Pure-TypeScript PKZIP 2.0 archive builder (zero external dependencies).
// Generates spec-compliant `.zip` archives with CRC-32, UTF-8 filename flag (0x0800),
// DOS timestamps, and native DEFLATE compression (CompressionStream 'deflate-raw')
// for text/SVG payloads while storing already-compressed binaries (PNG, WOFF2).

export interface ZipEntryInput {
  path: string;
  data: Uint8Array | string;
  /** Default true for text/SVG; automatically skipped for .png / .woff2. */
  compress?: boolean;
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRawIfSupported(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined' || bytes.byteLength < 64) return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    await writer.write(new Uint8Array(bytes));
    await writer.close();
    const ab = await new Response(cs.readable).arrayBuffer();
    const compressed = new Uint8Array(ab);
    return compressed.byteLength < bytes.byteLength ? compressed : null;
  } catch {
    return null;
  }
}

function dosDateTime(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, d.getFullYear());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const mins = d.getMinutes();
  const secs = Math.floor(d.getSeconds() / 2);
  const dosTime = (hours << 11) | (mins << 5) | secs;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export async function buildZipArchive(entries: ZipEntryInput[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const now = new Date();
  const { dosTime, dosDate } = dosDateTime(now);

  interface PreparedEntry {
    nameBytes: Uint8Array;
    payload: Uint8Array;
    crc: number;
    uncompressedSize: number;
    compressedSize: number;
    method: 0 | 8;
    localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let offset = 0;

  for (const e of entries) {
    const cleanPath = e.path.replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanPath);
    const rawBytes = typeof e.data === 'string' ? encoder.encode(e.data) : e.data;
    const crc = crc32(rawBytes);

    const ext = cleanPath.split('.').pop()?.toLowerCase() ?? '';
    const wantCompress =
      e.compress ?? (ext !== 'png' && ext !== 'woff2' && ext !== 'jpg' && ext !== 'zip');

    let payload = rawBytes;
    let method: 0 | 8 = 0;
    if (wantCompress) {
      const deflated = await deflateRawIfSupported(rawBytes);
      if (deflated) {
        payload = deflated;
        method = 8;
      }
    }

    const localHeaderOffset = offset;
    offset += 30 + nameBytes.length + payload.length;

    prepared.push({
      nameBytes,
      payload,
      crc,
      uncompressedSize: rawBytes.length,
      compressedSize: payload.length,
      method,
      localHeaderOffset
    });
  }

  const centralDirStart = offset;
  let centralDirSize = 0;
  for (const p of prepared) {
    centralDirSize += 46 + p.nameBytes.length;
  }

  const totalSize = centralDirStart + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // 1. Write Local File Headers + Payloads
  for (const p of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true);      // Version needed to extract (2.0)
    view.setUint16(pos + 6, 0x0800, true);  // General purpose bit flag: UTF-8 filename
    view.setUint16(pos + 8, p.method, true);
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, p.crc, true);
    view.setUint32(pos + 18, p.compressedSize, true);
    view.setUint32(pos + 22, p.uncompressedSize, true);
    view.setUint16(pos + 26, p.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);      // Extra field length
    pos += 30;

    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
    out.set(p.payload, pos);
    pos += p.payload.length;
  }

  // 2. Write Central Directory Headers
  for (const p of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central file header signature
    view.setUint16(pos + 4, 20, true);      // Version made by
    view.setUint16(pos + 6, 20, true);      // Version needed
    view.setUint16(pos + 8, 0x0800, true);  // UTF-8 filename flag
    view.setUint16(pos + 10, p.method, true);
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, p.crc, true);
    view.setUint32(pos + 20, p.compressedSize, true);
    view.setUint32(pos + 24, p.uncompressedSize, true);
    view.setUint16(pos + 28, p.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);      // Extra field length
    view.setUint16(pos + 32, 0, true);      // Comment length
    view.setUint16(pos + 34, 0, true);      // Disk number start
    view.setUint16(pos + 36, 0, true);      // Internal file attributes
    view.setUint32(pos + 38, 0, true);      // External file attributes
    view.setUint32(pos + 42, p.localHeaderOffset, true);
    pos += 46;

    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
  }

  // 3. End of Central Directory Record (EOCD)
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralDirSize, true);
  view.setUint32(pos + 16, centralDirStart, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}
