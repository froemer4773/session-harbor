import { defineConfig } from "vitest/config";

// NODE_ENV=test erzwingen: Ist die Shell auf "production" gesetzt, schaltet app.ts den Fastify-Logger ein, und die
// WebSocket-Tests (injectWS, kein echtes Socket) scheitern beim Schreiben der Anfrage ins Log.
export default defineConfig({ test: { env: { NODE_ENV: "test" } } });
