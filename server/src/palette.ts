import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { sendError } from "./errors.js";

export const PALETTE_MAX = 100;
export const LABEL_MAX = 60;
export const TEXT_MAX = 2000;

export interface PaletteEntry {
  label: string;
  text: string;
  send: boolean;
}

// Steuerzeichen außer Tabulator und Zeilenumbruch (auch ESC) würden beim Einfügen als Tastendruck wirken.
const BAD_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/** Prüft einen Eintrag. Gibt den bereinigten Eintrag zurück oder `undefined`. */
export function cleanEntry(e: { label: string; text: string; send: boolean }): PaletteEntry | undefined {
  const label = e.label.trim();
  const text = e.text.replace(/\r\n?/g, "\n");
  if (label === "" || label.length > LABEL_MAX || /[\x00-\x1f\x7f]/.test(label)) return undefined;
  if (text.trim() === "" || text.length > TEXT_MAX || BAD_CONTROL.test(text)) return undefined;
  return { label, text, send: e.send };
}

// Palette je Benutzer: eine Liste von Texten, die ein Klick in die Claude Code Session einfügt.
// Gespeichert wird die ganze Liste in der Reihenfolge der Anzeige (PUT ersetzt sie atomar).
export function registerPalette(app: FastifyInstance, db: DatabaseSync): void {
  app.get("/api/palette", async (req) => {
    const rows = db
      .prepare("SELECT label, text, send FROM palette WHERE user_id = ? ORDER BY position")
      .all(req.user!.id) as unknown as { label: string; text: string; send: number }[];
    return { entries: rows.map((r) => ({ label: r.label, text: r.text, send: r.send === 1 })) };
  });

  app.put(
    "/api/palette",
    {
      schema: {
        body: {
          type: "object",
          required: ["entries"],
          additionalProperties: false,
          properties: {
            entries: {
              type: "array",
              maxItems: PALETTE_MAX,
              items: {
                type: "object",
                required: ["label", "text", "send"],
                additionalProperties: false,
                properties: { label: { type: "string" }, text: { type: "string" }, send: { type: "boolean" } },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const input = (req.body as { entries: { label: string; text: string; send: boolean }[] }).entries;
      const entries: PaletteEntry[] = [];
      for (let i = 0; i < input.length; i++) {
        const e = cleanEntry(input[i]!);
        if (!e) {
          return sendError(
            reply,
            400,
            "palette.invalid",
            `Entry ${i + 1} is invalid (label 1–${LABEL_MAX} characters, text 1–${TEXT_MAX} characters, no control characters).`,
            { n: i + 1, labelMax: LABEL_MAX, textMax: TEXT_MAX },
          );
        }
        entries.push(e);
      }
      const userId = req.user!.id;
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM palette WHERE user_id = ?").run(userId);
        const ins = db.prepare("INSERT INTO palette (user_id, position, label, text, send) VALUES (?, ?, ?, ?, ?)");
        entries.forEach((e, i) => ins.run(userId, i, e.label, e.text, e.send ? 1 : 0));
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return { entries };
    },
  );
}
