import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { FilesError } from "./filesPath.js";
import { ARCHIVE_LIMITS } from "./sessionTargets.js";

// ZIP-Schreiber für den Datei-Explorer: unkomprimiert („store“), als Strom, nur 32-Bit-Felder. ZIP64 fehlt mit
// Absicht, die Obergrenze je ZIP (2 GiB) macht es unerreichbar; was nicht in die Felder passt, wird abgelehnt.

/** Geöffnete Datei: `size` ist die Größe beim Öffnen, mehr darf der Strom nicht liefern (weniger schon). */
export interface ZipSource {
  size: number;
  stream: Readable;
}

/**
 * Ein Eintrag; `name` ist der Pfad im ZIP mit „/“, bei Ordnern ohne „/“ am Ende. `mtime` in ms seit 1970.
 * `open` liefert `undefined`, wenn es die Datei nicht mehr gibt; der Eintrag entfällt dann.
 */
export type ZipItem = { name: string; mtime?: number } & (
  | { open(): Promise<ZipSource | undefined> | ZipSource | undefined }
  | { dir: true }
);

/** Höchstzahl der Einträge (Dateien und Ordner) ohne ZIP64. */
export const ZIP_MAX_ENTRIES = 0xffff;

const MAX_OFFSET = 0xffffffff;
const VERSION = 20; // 2.0: Ordner und Datenbeschreibung
const MADE_BY_UNIX = 3 << 8;
const FLAG_DESCRIPTOR = 1 << 3; // CRC und Größe stehen erst hinter den Daten
const FLAG_UTF8 = 1 << 11;
const DOS_MIN = { time: 0, date: (1 << 5) | 1 }; // 1.1.1980, der kleinste gültige Wert; auch ohne Änderungszeit
const DOS_MAX = { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 }; // 31.12.2107, 23:59:58

const tooLarge = () => new FilesError("tooLarge", "archive is too large");

/** Zeit und Datum im DOS-Format: Ortszeit (die Felder kennen keine Zone), auf 2 Sekunden genau. */
function dosTime(mtime: number | undefined): { time: number; date: number } {
  const d = new Date(mtime ?? NaN);
  const year = d.getFullYear();
  if (!(year >= 1980)) return DOS_MIN; // auch bei ungültiger Zeit (NaN)
  if (year > 2107) return DOS_MAX;
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

interface Written {
  name: Buffer;
  dir: boolean;
  time: number;
  date: number;
  flags: number;
  crc: number;
  size: number;
  offset: number;
}

/** Neuer Eintrag an der Stelle `offset`; Größe und CRC wachsen beim Lesen mit. */
function newEntry(item: ZipItem, dir: boolean, offset: number): Written {
  const name = Buffer.from(dir ? `${item.name}/` : item.name);
  return { name, dir, ...dosTime(item.mtime), flags: dir ? FLAG_UTF8 : FLAG_UTF8 | FLAG_DESCRIPTOR, crc: 0, size: 0, offset };
}

function localHeader(e: Written): Buffer {
  const h = Buffer.alloc(30); // CRC und Größen bleiben 0: Ordner haben keine, bei Dateien folgen sie hinter den Daten
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(VERSION, 4);
  h.writeUInt16LE(e.flags, 6);
  h.writeUInt16LE(e.time, 10);
  h.writeUInt16LE(e.date, 12);
  h.writeUInt16LE(e.name.length, 26);
  return Buffer.concat([h, e.name]);
}

function descriptor(e: Written): Buffer {
  const d = Buffer.alloc(16);
  d.writeUInt32LE(0x08074b50, 0);
  d.writeUInt32LE(e.crc, 4);
  d.writeUInt32LE(e.size, 8);
  d.writeUInt32LE(e.size, 12);
  return d;
}

function centralHeader(e: Written): Buffer {
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(MADE_BY_UNIX | VERSION, 4);
  h.writeUInt16LE(VERSION, 6);
  h.writeUInt16LE(e.flags, 8);
  h.writeUInt16LE(e.time, 12);
  h.writeUInt16LE(e.date, 14);
  h.writeUInt32LE(e.crc, 16);
  h.writeUInt32LE(e.size, 20);
  h.writeUInt32LE(e.size, 24);
  h.writeUInt16LE(e.name.length, 28);
  // Unix-Rechte in der oberen Hälfte (Ordner 0755, Datei 0644), unten das DOS-Kennzeichen für Ordner.
  h.writeUInt32LE(e.dir ? 0o40755 * 0x10000 + 0x10 : 0o100644 * 0x10000, 38);
  h.writeUInt32LE(e.offset, 42);
  return Buffer.concat([h, e.name]);
}

function endRecord(count: number, size: number, offset: number): Buffer {
  const h = Buffer.alloc(22);
  h.writeUInt32LE(0x06054b50, 0);
  h.writeUInt16LE(count, 8);
  h.writeUInt16LE(count, 10);
  h.writeUInt32LE(size, 12);
  h.writeUInt32LE(offset, 16);
  return h;
}

/**
 * Schreibt die Einträge der Reihe nach als ZIP; `items` wird erst beim ersten Lesen angefasst. Jede Datei wird vor ihrem
 * lokalen Kopf geöffnet. Größe und CRC ergeben sich aus den gelesenen Bytes, eine Datei darf sich also währenddessen
 * ändern. Über `maxBytes` Inhalt bricht der Strom mit `tooLarge` ab. Wird er zerstört, wird es auch die offene Quelle.
 */
export function zipStream(items: AsyncIterable<ZipItem> | Iterable<ZipItem>, maxBytes = ARCHIVE_LIMITS.maxBytes): Readable {
  let source: Readable | undefined;
  let destroyed = false;

  async function* write(): AsyncGenerator<Buffer> {
    const written: Written[] = [];
    let offset = 0;
    let total = 0;
    const emit = (buf: Buffer) => {
      offset += buf.length;
      if (offset > MAX_OFFSET) throw tooLarge();
      return buf;
    };

    for await (const item of items) {
      if (written.length >= ZIP_MAX_ENTRIES) throw tooLarge();
      if ("dir" in item) {
        const entry = newEntry(item, true, offset);
        written.push(entry);
        yield emit(localHeader(entry));
        continue;
      }

      const opened = await item.open();
      if (!opened) continue;
      source = opened.stream;
      source.on("error", () => {}); // ein Fehler vor Beginn des Lesens wäre sonst unbehandelt; das Lesen meldet ihn trotzdem
      try {
        if (destroyed) return; // währenddessen abgebrochen
        if (total + opened.size > maxBytes) throw tooLarge();
        const entry = newEntry(item, false, offset);
        written.push(entry);
        yield emit(localHeader(entry));
        for await (const chunk of source) {
          const buf = Buffer.from(chunk);
          entry.size += buf.length;
          total += buf.length;
          if (total > maxBytes) throw tooLarge();
          entry.crc = crc32(buf, entry.crc);
          yield emit(buf);
        }
        yield emit(descriptor(entry));
      } finally {
        source.destroy();
        source = undefined;
      }
    }

    const start = offset;
    for (const entry of written) yield emit(centralHeader(entry));
    yield emit(endRecord(written.length, offset - start, start));
  }

  const out = Readable.from(write(), { objectMode: false });
  // Readable.from wartet beim Zerstören auf den Generator, und der auf die Quelle: Hängt sie, muss sie zuerst weg.
  const destroy = out._destroy.bind(out);
  out._destroy = (err, done) => {
    destroyed = true;
    source?.destroy();
    destroy(err, done);
  };
  return out;
}
