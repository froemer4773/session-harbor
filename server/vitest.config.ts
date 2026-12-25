import { defineConfig } from "vitest/config";

// NODE_ENV=test erzwingen: Ist die Shell auf "production" gesetzt, schaltet app.ts den Fastify-Logger ein, und die
// WebSocket-Tests (injectWS, kein echtes Socket) scheitern beim Schreiben der Anfrage ins Log.
// testTimeout: Auf dem Pi überschreitet `unbrauchbare Antworten ergeben nicht prüfbar` die Vorgabe von 5 s; `npm test -- --testTimeout`
// erreicht den Server nicht (die Kette im Root-package.json reicht Argumente nur an den letzten Befehl).
export default defineConfig({ test: { env: { NODE_ENV: "test" }, testTimeout: 30_000 } });
