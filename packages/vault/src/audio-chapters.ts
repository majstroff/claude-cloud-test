/**
 * Чтение глав, записанных внутри аудиофайла, без сторонних программ:
 *   • m4b / m4a / mp4 — главы Nero (moov/udta/chpl) и главы QuickTime
 *     (текстовая дорожка, на которую ссылается tref/chap);
 *   • mp3 — кадры CHAP в теге ID3v2.
 * Файл читается кусками: весь файл (до 4 ГБ) в память не загружается.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface AudioChapter {
  /** Начало главы в секундах. */
  start: number;
  title: string;
}

type Handle = fs.FileHandle;

async function readAt(h: Handle, pos: number, len: number): Promise<Buffer> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await h.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

/** Главы из аудиофайла по абсолютному пути; пустой список, если глав нет. */
export async function readAudioChapters(abs: string): Promise<AudioChapter[]> {
  const ext = path.extname(abs).slice(1).toLowerCase();
  const h = await fs.open(abs, 'r');
  try {
    const head = await readAt(h, 0, 12);
    let out: AudioChapter[] = [];
    if (head.subarray(0, 3).toString('latin1') === 'ID3') out = await id3Chapters(h);
    else if (head.subarray(4, 8).toString('latin1') === 'ftyp' || ['m4b', 'm4a', 'mp4', 'm4v', 'mov', 'aac'].includes(ext)) out = await mp4Chapters(h);
    return normalize(out);
  } finally {
    await h.close();
  }
}

function normalize(list: AudioChapter[]): AudioChapter[] {
  const seen = new Set<number>();
  return list
    .filter((c) => Number.isFinite(c.start) && c.start >= 0)
    .map((c) => ({ start: Math.round(c.start), title: c.title.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() }))
    .sort((a, b) => a.start - b.start)
    .filter((c) => (seen.has(c.start) ? false : (seen.add(c.start), true)))
    .map((c, i) => ({ start: c.start, title: c.title || `Глава ${i + 1}` }));
}

// ---------- MP4 / M4B ----------

interface Atom {
  type: string;
  /** Начало содержимого (после заголовка) внутри буфера. */
  start: number;
  end: number;
}

function atoms(buf: Buffer, from = 0, to = buf.length): Atom[] {
  const out: Atom[] = [];
  let p = from;
  while (p + 8 <= to) {
    let size = buf.readUInt32BE(p);
    const type = buf.subarray(p + 4, p + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > to) break;
      size = Number(buf.readBigUInt64BE(p + 8));
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) break;
    out.push({ type, start: p + hdr, end: p + size });
    p += size;
  }
  return out;
}

function child(buf: Buffer, a: Atom | undefined, type: string, skip = 0): Atom | undefined {
  if (!a) return undefined;
  return atoms(buf, a.start + skip, a.end).find((x) => x.type === type);
}

/** Находит moov среди атомов верхнего уровня (он может быть и в конце файла) и читает его целиком. */
async function readMoov(h: Handle): Promise<Buffer | null> {
  const { size: fileSize } = await h.stat();
  let p = 0;
  while (p + 8 <= fileSize) {
    const hdr = await readAt(h, p, 16);
    if (hdr.length < 8) break;
    let size = hdr.readUInt32BE(0);
    const type = hdr.subarray(4, 8).toString('latin1');
    let hl = 8;
    if (size === 1 && hdr.length >= 16) {
      size = Number(hdr.readBigUInt64BE(8));
      hl = 16;
    } else if (size === 0) size = fileSize - p;
    if (size < hl) break;
    if (type === 'moov') {
      if (size > 256 * 1024 ** 2) return null;
      return readAt(h, p + hl, size - hl);
    }
    p += size;
  }
  return null;
}

async function mp4Chapters(h: Handle): Promise<AudioChapter[]> {
  const moov = await readMoov(h);
  if (!moov) return [];
  const root: Atom = { type: 'moov', start: 0, end: moov.length };
  const top = atoms(moov);
  const traks = top.filter((a) => a.type === 'trak');

  // Главы QuickTime: дорожка, на которую ссылается tref/chap.
  const chapIds = new Set<number>();
  for (const t of traks) {
    const chap = child(moov, child(moov, t, 'tref'), 'chap');
    if (chap) for (let p = chap.start; p + 4 <= chap.end; p += 4) chapIds.add(moov.readUInt32BE(p));
  }
  for (const t of traks) {
    const tkhd = child(moov, t, 'tkhd');
    if (!tkhd) continue;
    const id = moov.readUInt32BE(tkhd.start + (moov[tkhd.start] === 1 ? 20 : 12));
    if (!chapIds.has(id)) continue;
    const list = await qtTextTrack(h, moov, t);
    if (list.length) return list;
  }

  // Главы Nero: moov/udta/chpl.
  const chpl = child(moov, child(moov, root, 'udta'), 'chpl');
  if (chpl) {
    const version = moov[chpl.start]!;
    let p = chpl.start + 4 + (version ? 4 : 0);
    const count = moov[p++]!;
    const out: AudioChapter[] = [];
    for (let i = 0; i < count && p + 9 <= chpl.end; i++) {
      const start = Number(moov.readBigUInt64BE(p)) / 1e7;
      const len = moov[p + 8]!;
      const title = moov.subarray(p + 9, p + 9 + len).toString('utf8');
      out.push({ start, title });
      p += 9 + len;
    }
    return out;
  }
  return [];
}

async function qtTextTrack(h: Handle, moov: Buffer, trak: Atom): Promise<AudioChapter[]> {
  const mdia = child(moov, trak, 'mdia');
  const mdhd = child(moov, mdia, 'mdhd');
  const stbl = child(moov, child(moov, mdia, 'minf'), 'stbl');
  if (!mdhd || !stbl) return [];
  const timescale = moov.readUInt32BE(mdhd.start + (moov[mdhd.start] === 1 ? 20 : 12)) || 1;
  const box = (t: string) => child(moov, stbl, t);
  const stts = box('stts');
  const stsz = box('stsz');
  const stsc = box('stsc');
  const stco = box('stco') ?? box('co64');
  if (!stts || !stsz || !stsc || !stco) return [];

  const times: number[] = [];
  let t = 0;
  for (let i = 0, n = moov.readUInt32BE(stts.start + 4), p = stts.start + 8; i < n; i++, p += 8) {
    const count = moov.readUInt32BE(p);
    const delta = moov.readUInt32BE(p + 4);
    for (let k = 0; k < count && times.length < 2000; k++, t += delta) times.push(t);
  }
  const fixed = moov.readUInt32BE(stsz.start + 4);
  const sampleCount = Math.min(moov.readUInt32BE(stsz.start + 8), times.length);
  const sizes = Array.from({ length: sampleCount }, (_, i) => (fixed ? fixed : moov.readUInt32BE(stsz.start + 12 + i * 4)));
  const co64 = stco.type === 'co64';
  const chunks = Array.from({ length: moov.readUInt32BE(stco.start + 4) }, (_, i) =>
    co64 ? Number(moov.readBigUInt64BE(stco.start + 8 + i * 8)) : moov.readUInt32BE(stco.start + 8 + i * 4),
  );
  const runs = Array.from({ length: moov.readUInt32BE(stsc.start + 4) }, (_, i) => ({
    first: moov.readUInt32BE(stsc.start + 8 + i * 12),
    per: moov.readUInt32BE(stsc.start + 12 + i * 12),
  }));

  const offsets: number[] = [];
  for (let c = 0; c < chunks.length && offsets.length < sampleCount; c++) {
    const run = [...runs].reverse().find((r) => r.first <= c + 1);
    let off = chunks[c]!;
    for (let k = 0; k < (run?.per ?? 1) && offsets.length < sampleCount; k++) {
      offsets.push(off);
      off += sizes[offsets.length - 1]!;
    }
  }
  const out: AudioChapter[] = [];
  for (let i = 0; i < offsets.length; i++) {
    const sample = await readAt(h, offsets[i]!, Math.min(sizes[i]!, 4096));
    if (sample.length < 2) continue;
    const len = Math.min(sample.readUInt16BE(0), sample.length - 2);
    const raw = sample.subarray(2, 2 + len);
    const title = raw[0] === 0xfe && raw[1] === 0xff ? utf16be(raw.subarray(2)) : raw.toString('utf8');
    out.push({ start: times[i]! / timescale, title });
  }
  return out;
}

function utf16be(b: Buffer): string {
  const swapped = Buffer.from(b.subarray(0, b.length - (b.length % 2)));
  swapped.swap16();
  return swapped.toString('utf16le');
}

// ---------- MP3: ID3v2 CHAP ----------

function syncsafe(b: Buffer, p: number): number {
  return ((b[p]! & 0x7f) << 21) | ((b[p + 1]! & 0x7f) << 14) | ((b[p + 2]! & 0x7f) << 7) | (b[p + 3]! & 0x7f);
}

function id3Text(b: Buffer): string {
  const enc = b[0];
  const body = b.subarray(1);
  let s: string;
  if (enc === 1) {
    if (body[0] === 0xfe && body[1] === 0xff) s = utf16be(body.subarray(2));
    else s = body.subarray(body[0] === 0xff && body[1] === 0xfe ? 2 : 0).toString('utf16le');
  } else if (enc === 2) s = utf16be(body);
  else if (enc === 3) s = body.toString('utf8');
  else s = body.toString('latin1');
  return s.replace(/\u0000.*$/s, '');
}

async function id3Chapters(h: Handle): Promise<AudioChapter[]> {
  const hdr = await readAt(h, 0, 10);
  const major = hdr[3]!;
  const size = syncsafe(hdr, 6);
  if (major < 3 || size > 64 * 1024 ** 2) return [];
  const tag = await readAt(h, 10, size);
  const frameSize = (b: Buffer, p: number) => (major === 4 ? syncsafe(b, p) : b.readUInt32BE(p));
  const out: AudioChapter[] = [];
  let p = hdr[5]! & 0x40 ? (major === 4 ? syncsafe(tag, 0) : tag.readUInt32BE(0) + 4) : 0;
  while (p + 10 <= tag.length) {
    const id = tag.subarray(p, p + 4).toString('latin1');
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const len = frameSize(tag, p + 4);
    const data = tag.subarray(p + 10, p + 10 + len);
    if (id === 'CHAP') {
      const z = data.indexOf(0);
      if (z >= 0 && z + 17 <= data.length) {
        const start = data.readUInt32BE(z + 1) / 1000;
        let title = '';
        for (let q = z + 17; q + 10 <= data.length; ) {
          const sid = data.subarray(q, q + 4).toString('latin1');
          const sl = frameSize(data, q + 4);
          if (sid === 'TIT2') title = id3Text(data.subarray(q + 10, q + 10 + sl));
          q += 10 + sl;
        }
        out.push({ start, title });
      }
    }
    p += 10 + len;
  }
  return out;
}
