// Prüft die SSH-Anbindung eines Fremdhosts auf dem Pi (echtes ssh, ssh-keygen, ssh-keyscan). Legt nichts in der Datenbank an.
// Aufruf: npm run ssh-check -w server -- BENUTZER ADRESSE [PORT]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataDir } from "../config.js";
import { classifyFailure, parseRemoteOutput, REMOTE_SCRIPT } from "../hosts.js";
import { isValidAddress, isValidPort, realSshDeps, SSH_USER_RE, sshArgs } from "../ssh.js";

const [username, address, portArg] = process.argv.slice(2);
const port = Number(portArg ?? 22);
if (!username || !address || !SSH_USER_RE.test(username) || !isValidAddress(address) || !isValidPort(port)) {
  console.error("Aufruf: npm run ssh-check -w server -- BENUTZER ADRESSE [PORT]");
  process.exit(2);
}

const ssh = realSshDeps(path.join(dataDir(), "ssh"));
const { keyFile, publicKey } = await ssh.ensureKey();
console.log(`Datenordner: ${dataDir()} (muss derselbe sein wie beim Dienst, siehe ~/.config/session-harbor.env)`);
console.log(`Schlüssel der App: ${keyFile}`);
console.log(`Öffentlicher Schlüssel (in ~/.ssh/authorized_keys auf dem Host eintragen):\n${publicKey}\n`);

const keys = await ssh.scanHostKeys(address, port);
assert.ok(keys.length > 0, "ssh-keyscan liefert keine Schlüssel (Dienst, Adresse, Port, Firewall?)");
const tmp = mkdtempSync(path.join(tmpdir(), "ssh-check-"));
try {
  // Unser berechneter Fingerabdruck muss mit ssh-keygen übereinstimmen.
  for (const k of keys) {
    const pub = path.join(tmp, `${k.type}.pub`);
    writeFileSync(pub, k.line.split(/\s+/).slice(1).join(" ") + "\n");
    const lf = execFileSync("ssh-keygen", ["-lf", pub], { encoding: "utf8" });
    assert.ok(lf.includes(k.fingerprint), `Fingerabdruck weicht ab: ${k.fingerprint} nicht in „${lf.trim()}“`);
    console.log(`OK: ${k.type} ${k.fingerprint} (stimmt mit ssh-keygen überein)`);
  }
  console.log("Vergleiche den Fingerabdruck auf dem Host mit: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub\n");

  const knownHostsFile = path.join(tmp, "known_hosts");
  writeFileSync(knownHostsFile, keys.map((k) => k.line).join("\n") + "\n");
  const args = sshArgs({ target: { address, port, username }, keyFile, knownHostsFile, command: ["sh", "-s"] });
  // Genau das Prüfskript und die Auswertung, die auch die App verwendet.
  const r = await ssh.run(args, { input: REMOTE_SCRIPT, timeout: 25_000 });
  if (r.code === 0) {
    const info = parseRemoteOutput(r.stdout);
    console.log(`OK: Anmeldung per Schlüssel als ${info.user.name}, Home ${info.user.home}`);
    console.log(`tmux: ${info.tmux.installed ? `installiert (${info.tmux.version ?? "?"}, ${info.tmux.path ?? "?"})` : "nicht installiert"}`);
    console.log(`Claude Code: ${info.claude.installed ? `installiert (${info.claude.version ?? "?"})` : "nicht installiert"}, Login: ${info.login.state}`);
    console.log(`Projektordner ${info.user.projectsDir}: ${info.user.projectsDirExists ? "vorhanden" : "fehlt (wird später angelegt)"}`);
  } else {
    const c = classifyFailure(r);
    console.log(`Verbindung: ${c.connection} – ${c.hint}`);
    // „auth“ heißt: Dienst und Fingerabdruck stimmen, nur der Schlüssel fehlt noch. Das ist vor der Einrichtung zu erwarten.
    if (c.connection !== "auth") process.exitCode = 1;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
