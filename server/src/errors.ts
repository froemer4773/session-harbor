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
): FastifyReply {
  const body: { error: string; code: string; params?: Record<string, string | number> } = { error: message, code };
  if (params && Object.keys(params).length > 0) body.params = params;
  return reply.code(status).send(body);
}
