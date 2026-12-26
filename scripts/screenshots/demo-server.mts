// Demo-Server für die Screenshots der README: die echte App (buildApp) mit erfundenen Daten und Attrappen
// für tmux, ssh und das Terminal. Es läuft nichts Echtes, es werden keine echten Hosts, Namen oder Adressen gezeigt.
// Start (im Repo-Ordner, nach `npm run build`):  npx tsx scripts/screenshots/demo-server.mts [PORT]
// Danach:  node scripts/screenshots/take.mjs
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "../../server/src/app.js";
import { openDb } from "../../server/src/db.js";
import { upsertUser } from "../../server/src/users.js";
import { FakeDocker, FakePty, FakeSsh, FakeTmux, tempClaudeConfig } from "../../server/src/testSupport.js";
import type { HostDeps } from "../../server/src/host.js";

const PORT = Number(process.argv[2] ?? 3199);
export const DEMO_USER = "demo";
export const DEMO_PASSWORD = "demo-passwort-123";

const root = mkdtempSync(path.join(tmpdir(), "session-harbor-demo-"));
const projectsDir = path.join(root, "tmux_projects");
mkdirSync(projectsDir);
// „claude“ als Attrappe, damit die Host-Anzeige „installiert“ sagt.
const claudeBin = path.join(root, "claude");
writeFileSync(claudeBin, "#!/bin/sh\necho '2.1.355 (Claude Code)'\n");
chmodSync(claudeBin, 0o755);

const db = openDb(":memory:");
await upsertUser(db, DEMO_USER, DEMO_PASSWORD);

// Dieser Rechner: tmux und Claude Code da, Login gespeichert.
const host: HostDeps = {
  claudeBin,
  projectsDir,
  findExecutable: (name) => (name === "tmux" ? "/usr/bin/tmux" : name === "docker" ? "/usr/bin/docker" : undefined),
  user: () => ({ name: "demo", home: "/home/demo" }),
  hardware: () => ({ model: "Raspberry Pi 4 Model B", os: "Debian GNU/Linux 12 (bookworm)", cores: 4, memMb: 3906 }),
  run: async (file, args) => {
    if (args[0] === "-V") return { stdout: "tmux 3.8\n" };
    if (file.endsWith("docker")) return { stdout: args[0] === "info" ? "27.5.1\n" : "Docker version 27.5.1, build 9f9e405\n" };
    if (args[0] === "--version") return { stdout: "2.1.355 (Claude Code)\n" };
    return { stdout: JSON.stringify({ loggedIn: true, loginExpiresAt: "2027-06-30T00:00:00Z" }) };
  },
};

// Zweiter Rechner (Adresse aus dem Dokumentationsbereich 192.0.2.0/24): erreichbar, tmux und Claude Code installiert.
const remoteNames = new Set<string>();
const ssh = new FakeSsh();
ssh.handler = (command) => {
  const ok = (stdout = "") => ({ stdout, stderr: "", code: 0 });
  if (command === "sh -s") {
    return ok(
      "USER=demo\nHOME=/home/demo\nCLAUDE_PATH=/home/demo/.local/bin/claude\nPROJ_PATH=/home/demo/tmux_projects\nTMUX_PATH=/usr/bin/tmux\nTMUX_V=tmux 3.8\nCLAUDE=1\nCLAUDE_V=2.1.355 (Claude Code)\nAUTH_BEGIN\n" +
        '{"loggedIn":true,"loginExpiresAt":"2027-06-30T00:00:00Z"}\nAUTH_END\nPROJ_EXISTS=1\nHW_OS=Debian GNU/Linux 12 (bookworm)\nHW_CORES=8\nHW_MEM_KB=16384000\n',
    );
  }
  if (command.startsWith("printf")) return ok("/home/demo");
  if (command.startsWith("mkdir") || command.startsWith("test -d")) return ok();
  if (command.startsWith("tmux list-sessions")) return remoteNames.size ? ok([...remoteNames].join("\n") + "\n") : { stdout: "", stderr: "no server running", code: 1 };
  const name = /-[st] '=?([^']+)'/.exec(command)?.[1];
  if (command.startsWith("tmux new-session") && name) {
    remoteNames.add(name);
    return ok();
  }
  if (command.startsWith("tmux kill-session") && name) {
    remoteNames.delete(name);
    return ok();
  }
  return { stdout: "", stderr: "unbekannt", code: 127 };
};

// Der Bildschirm einer Claude Code Session (erfundenes Beispiel; Farben wie in einem Terminal). Er passt sich der
// Terminalbreite an, damit er am Handy nicht umbricht.
const C = (n: number, s: string) => `\x1b[38;5;${n}m${s}\x1b[0m`;
function screen(cols: number): string {
  const rule = C(240, " " + "─".repeat(Math.max(10, cols - 3)));
  const lines =
    cols >= 70
      ? [
          "",
          C(180, " ● ") + "Ich lege den Gutschein-Code im Warenkorb an. Zuerst sehe ich mir die Struktur an.",
          "",
          C(114, " ●") + " Read(src/cart/Cart.tsx)",
          C(245, "   ⎿  Gelesen: 148 Zeilen"),
          C(114, " ●") + " Read(src/cart/pricing.ts)",
          C(245, "   ⎿  Gelesen: 62 Zeilen"),
          "",
          C(180, " ● ") + "Ich ergänze eine Funktion " + C(81, "applyVoucher()") + " und ein Eingabefeld im Warenkorb.",
          "",
          C(114, " ●") + " Update(src/cart/pricing.ts)",
          C(245, "   ⎿  Hinzugefügt: 24 Zeilen, entfernt: 3 Zeilen"),
          C(245, "      41  ") + C(114, "+ export function applyVoucher(total: number, code: string) {"),
          C(245, "      42  ") + C(114, "+   const voucher = VOUCHERS[code.trim().toUpperCase()];"),
          C(245, "      43  ") + C(114, "+   return voucher ? Math.max(0, total - voucher.amount) : total;"),
          C(245, "      44  ") + C(114, "+ }"),
          "",
          C(114, " ●") + " Bash(npm test -- pricing)",
          C(245, "   ⎿  Tests: 9 bestanden, 0 fehlgeschlagen"),
          "",
          C(180, " ● ") + "Fertig. Der Gutschein-Code wirkt im Warenkorb, die Tests laufen durch.",
          "",
          rule,
          " >" + C(245, " Zeig mir bitte noch, wie ungültige Codes angezeigt werden"),
          rule,
          C(245, "   ? für Kurzbefehle" + " ".repeat(Math.max(2, cols - 56)) + "Bearbeitungen: fragen"),
        ]
      : [
          "",
          C(180, " ● ") + "Ich lege den Gutschein-Code",
          "   im Warenkorb an.",
          "",
          C(114, " ●") + " Read(src/cart/Cart.tsx)",
          C(245, "   ⎿  Gelesen: 148 Zeilen"),
          "",
          C(114, " ●") + " Update(src/cart/pricing.ts)",
          C(245, "   ⎿  +24 Zeilen, −3 Zeilen"),
          C(245, "    41 ") + C(114, "+ function applyVoucher("),
          C(245, "    42 ") + C(114, "+   const v = VOUCHERS[code];"),
          C(245, "    43 ") + C(114, "+   return v ? total - v : total"),
          "",
          C(114, " ●") + " Bash(npm test -- pricing)",
          C(245, "   ⎿  Tests: 9 bestanden"),
          "",
          C(180, " ● ") + "Fertig. Der Code wirkt",
          "   im Warenkorb.",
          "",
          rule,
          " >" + C(245, " Zeig mir ungültige Codes"),
          rule,
          C(245, "   ? für Kurzbefehle"),
        ];
  return "\x1b[2J\x1b[H" + lines.join("\r\n") + "\r\n";
}

// Pty-Attrappe, die den Bildschirm beim Verbinden und bei jeder Größenänderung neu zeichnet.
class DemoPty extends FakePty {
  override resize(cols: number, rows: number) {
    super.resize(cols, rows);
    this.emit(screen(cols));
  }
}

// Docker-Attrappe für den Reiter „Docker“: ein fremder Container (ohne Knöpfe) und ein von der App angelegter.
const docker = new FakeDocker();
// Bauausgabe wie von Docker, damit die Auftragskarte im Bild echt aussieht.
docker.build = async (tag, _dockerfile, onLine) => {
  onLine(`Successfully tagged ${tag}`);
};
docker.seed({ name: "postgres-dev", image: "postgres:16", status: "Up 3 days", ports: [{ container: 5432, host: 5432, proto: "tcp", bind: "127.0.0.1" }] });
docker.seed({
  name: "sh-client-host", image: "sessionharbor/client-host:latest", status: "Up 2 hours", managed: true, templateId: "client-host",
  ports: [{ container: 22, host: 32773, proto: "tcp", bind: "0.0.0.0" }],
});

const app = await buildApp({
  db,
  docker: () => docker,
  sessions: { tmux: new FakeTmux(), projectsDir, claudeBin, claudeConfigFile: tempClaudeConfig() },
  host,
  ssh,
  spawnPty: async (file, args, size) => {
    const p = new DemoPty(file, args, size);
    setTimeout(() => p.emit(screen(size.cols)), 400);
    return p;
  },
});
await app.ready();

// Beispieldaten über die echte Schnittstelle anlegen (Anmeldung per Passwort).
const HEADERS = { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` };
const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: HEADERS, payload: { username: DEMO_USER, password: DEMO_PASSWORD } });
const cookie = `sid=${login.cookies[0]!.value}`;
const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, headers: { ...HEADERS, cookie }, payload: payload as object });

db.prepare("INSERT INTO hosts (name, address, port, username, known_hosts, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "build-server",
  "192.0.2.20",
  22,
  "demo",
  ssh.keys.map((k) => k.line).join("\n"),
  Date.now(),
);
const pi = (name: string, autostart = true) => post("/api/sessions", { name, folder: name, autostart, resume: true, hostId: "pi" });
for (const r of [await pi("webshop"), await pi("blog"), await pi("api-tests", false)]) {
  if (r.statusCode !== 201) throw new Error("Session konnte nicht angelegt werden: " + r.body);
}
// Ein paar erfundene Dateien im Projekt „webshop“, damit der Datei-Explorer etwas zeigt.
const shop = path.join(projectsDir, "webshop");
mkdirSync(path.join(shop, "src"), { recursive: true });
mkdirSync(path.join(shop, "public"), { recursive: true });
mkdirSync(path.join(shop, "docs"), { recursive: true });
writeFileSync(path.join(shop, "package.json"), '{ "name": "webshop", "private": true }\n');
writeFileSync(path.join(shop, "README.md"), "# Webshop\n\nDemo-Projekt.\n".repeat(40));
writeFileSync(path.join(shop, "notes.txt"), "Gutschein-Codes testen\n");
writeFileSync(path.join(shop, "screenshot.png"), Buffer.alloc(48_000, 1));
writeFileSync(path.join(shop, "export.csv"), "id,preis\n1,9.90\n".repeat(900));
// „api-tests“ ist beendet, damit die Liste beide Zustände zeigt.
await post("/api/sessions/3/stop", {});
const r2 = await post("/api/sessions", { name: "nightly-build", folder: "nightly-build", autostart: true, resume: true, hostId: "1" });
if (r2.statusCode !== 201) throw new Error("Session auf dem zweiten Host: " + r2.body);

await app.listen({ host: "127.0.0.1", port: PORT });
console.log(`Demo läuft auf http://localhost:${PORT} (Benutzer ${DEMO_USER}, Passwort ${DEMO_PASSWORD})`);
