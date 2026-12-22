import type { FastifyReply } from "fastify";

/**
 * Einheitliche Fehlerantwort: `error` ist der englische Text (Rückfall), `code` der Schlüssel
 * für die Übersetzung im Frontend (`err.<code>`), `params` füllt Platzhalter wie {name}.
 */
export function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  params?: Record<string, string | number>,
  /** Zusätzliche Felder im Körper (z. B. Merker, den das Frontend liest); überschreiben `error`, `code` und `params` nie. */
  extra?: Record<string, unknown>,
): FastifyReply {
  const body: { error: string; code: string; params?: Record<string, string | number>; [k: string]: unknown } = { ...extra, error: message, code };
  // params zuletzt: auch `extra` darf sie nicht einschleusen oder überschreiben.
  delete body.params;
  if (params && Object.keys(params).length > 0) body.params = params;
  return reply.code(status).send(body);
}
