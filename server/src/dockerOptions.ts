// Freitext-Optionen für `docker run` ohne Shell zerlegen und prüfen.
// Das Ergebnis geht später als Argumentliste (execFile, nie Shell) an docker.

export type FlagArity = "bool" | "value";

// Quelle: `docker run --help` von Docker 29.x (jede Option, lange und kurze Form).
// Neue Flags einer späteren Docker-Version müssen hier von Hand ergänzt werden;
// alles, was nicht in der Tabelle steht, wird abgelehnt (auch Abkürzungen wie --na).
export const DOCKER_RUN_FLAGS: Record<string, FlagArity> = {
  "--add-host": "value",
  "--annotation": "value",
  "-a": "value",
  "--attach": "value",
  "--blkio-weight": "value",
  "--blkio-weight-device": "value",
  "--cap-add": "value",
  "--cap-drop": "value",
  "--cgroup-parent": "value",
  "--cgroupns": "value",
  "--cidfile": "value",
  "--cpu-period": "value",
  "--cpu-quota": "value",
  "--cpu-rt-period": "value",
  "--cpu-rt-runtime": "value",
  "-c": "value",
  "--cpu-shares": "value",
  "--cpus": "value",
  "--cpuset-cpus": "value",
  "--cpuset-mems": "value",
  "-d": "bool",
  "--detach": "bool",
  "--detach-keys": "value",
  "--device": "value",
  "--device-cgroup-rule": "value",
  "--device-read-bps": "value",
  "--device-read-iops": "value",
  "--device-write-bps": "value",
  "--device-write-iops": "value",
  "--dns": "value",
  "--dns-option": "value",
  "--dns-search": "value",
  "--domainname": "value",
  "--entrypoint": "value",
  "-e": "value",
  "--env": "value",
  "--env-file": "value",
  "--expose": "value",
  "--gpus": "value",
  "--group-add": "value",
  "--health-cmd": "value",
  "--health-interval": "value",
  "--health-retries": "value",
  "--health-start-interval": "value",
  "--health-start-period": "value",
  "--health-timeout": "value",
  "--help": "bool",
  "-h": "value",
  "--hostname": "value",
  "--init": "bool",
  "-i": "bool",
  "--interactive": "bool",
  "--ip": "value",
  "--ip6": "value",
  "--ipc": "value",
  "--isolation": "value",
  "-l": "value",
  "--label": "value",
  "--label-file": "value",
  "--link": "value",
  "--link-local-ip": "value",
  "--log-driver": "value",
  "--log-opt": "value",
  "--mac-address": "value",
  "-m": "value",
  "--memory": "value",
  "--memory-reservation": "value",
  "--memory-swap": "value",
  "--memory-swappiness": "value",
  "--mount": "value",
  "--name": "value",
  "--network": "value",
  "--net": "value",
  "--network-alias": "value",
  "--net-alias": "value",
  "--no-healthcheck": "bool",
  "--oom-kill-disable": "bool",
  "--oom-score-adj": "value",
  "--pid": "value",
  "--pids-limit": "value",
  "--platform": "value",
  "--privileged": "bool",
  "-p": "value",
  "--publish": "value",
  "-P": "bool",
  "--publish-all": "bool",
  "--pull": "value",
  "-q": "bool",
  "--quiet": "bool",
  "--read-only": "bool",
  "--restart": "value",
  "--rm": "bool",
  "--runtime": "value",
  "--security-opt": "value",
  "--shm-size": "value",
  "--sig-proxy": "bool",
  "--stop-signal": "value",
  "--stop-timeout": "value",
  "--storage-opt": "value",
  "--sysctl": "value",
  "--tmpfs": "value",
  "-t": "bool",
  "--tty": "bool",
  "--ulimit": "value",
  "--umask": "value",
  "--use-api-socket": "bool",
  "-u": "value",
  "--user": "value",
  "--userns": "value",
  "--uts": "value",
  "-v": "value",
  "--volume": "value",
  "--volume-driver": "value",
  "--volumes-from": "value",
  "-w": "value",
  "--workdir": "value",
};

// Die App setzt diese Optionen selbst oder darf sie nicht zulassen (in jeder Schreibweise).
const BLOCKED = new Set([
  "--name",
  "-d",
  "--detach",
  "--rm",
  "-i",
  "--interactive",
  "-t",
  "--tty",
  "--restart",
  "-p",
  "--publish",
  "-P",
  "--publish-all",
  "-e",
  "--env",
  "--env-file",
  "-l",
  "--label",
  "--label-file",
  "--cidfile",
]);

// Fail-closed: Nur ausdrücklich eingetragene Flags gelten als harmlos, jedes andere
// erlaubte Flag (auch jedes neu in die Tabelle aufgenommene) ist `dangerous`.
// Nicht offensichtliche Entscheidungen:
// - --cap-drop, --group-add, --entrypoint, --user: wirken nur innerhalb des Containers
//   und geben keinen Zugriff auf den Host.
// - --device-*-bps/-iops: begrenzen nur, binden kein Gerät ein (das tut --device).
// - --log-driver/--log-opt, --storage-opt, --sysctl: nur Einstellungen des Containers
//   (sysctl wirkt im eigenen Namensraum; Namensräume des Hosts gibt es nur über --pid/--ipc/--uts).
// - --link, --isolation, --runtime, --gpus, --volumes-from, --volume-driver, --device,
//   --security-opt, --cap-add, -v, --mount, --privileged, --use-api-socket: nicht harmlos.
const HARMLESS = new Set([
  "--add-host",
  "--annotation",
  "-a",
  "--attach",
  "--blkio-weight",
  "--blkio-weight-device",
  "--cap-drop",
  "--cpu-period",
  "--cpu-quota",
  "--cpu-rt-period",
  "--cpu-rt-runtime",
  "-c",
  "--cpu-shares",
  "--cpus",
  "--cpuset-cpus",
  "--cpuset-mems",
  "--device-read-bps",
  "--device-read-iops",
  "--device-write-bps",
  "--device-write-iops",
  "--dns",
  "--dns-option",
  "--dns-search",
  "--domainname",
  "--entrypoint",
  "--expose",
  "--group-add",
  "--health-cmd",
  "--health-interval",
  "--health-retries",
  "--health-start-interval",
  "--health-start-period",
  "--health-timeout",
  "--help",
  "-h",
  "--hostname",
  "--init",
  "--ip",
  "--ip6",
  "--link-local-ip",
  "--log-driver",
  "--log-opt",
  "--mac-address",
  "-m",
  "--memory",
  "--memory-reservation",
  "--memory-swap",
  "--memory-swappiness",
  "--network-alias",
  "--net-alias",
  "--no-healthcheck",
  "--oom-kill-disable",
  "--oom-score-adj",
  "--pids-limit",
  "--platform",
  "--pull",
  "-q",
  "--quiet",
  "--read-only",
  "--shm-size",
  "--sig-proxy",
  "--stop-signal",
  "--stop-timeout",
  "--storage-opt",
  "--sysctl",
  "--tmpfs",
  "--ulimit",
  "--umask",
  "-u",
  "--user",
  "-w",
  "--workdir",
]);

// Nur mit einem einfachen Namen harmlos; `host`, CSV-Formen (`name=host,...`) und
// `container:ID` (teilt den Namensraum eines anderen Containers) sind gefährlich.
const SIMPLE_VALUE_ONLY = new Set(["--network", "--net", "--userns", "--cgroupns", "--cgroup-parent"]);
const SIMPLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const BOOL_VALUES = new Set(["true", "false", "1", "0", "t", "f", "T", "F", "TRUE", "FALSE", "True", "False"]);

export type ParseResult =
  | { ok: true; args: string[]; dangerous: boolean }
  | { ok: false; code: "docker.badOption"; params: { token: string } };

// Zerlegt ohne Shell: Leerraum trennt, '…' und "…" gruppieren, kein Escape-Zeichen.
function tokenize(text: string): string[] | null {
  const tokens: string[] = [];
  let cur = "";
  let has = false;
  let quote: string | null = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) tokens.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) return null;
  if (has) tokens.push(cur);
  return tokens;
}

function bad(token: string): ParseResult {
  return { ok: false, code: "docker.badOption", params: { token } };
}

export function parseExtraOptions(text: string): ParseResult {
  const tokens = tokenize(text);
  if (!tokens) return bad(text.trim().slice(0, 80));
  const args: string[] = [];
  let dangerous = false;

  // Prüft ein Flag samt Wert; liefert false bei Verstoß.
  const note = (flag: string, value: string | null): boolean => {
    if (BLOCKED.has(flag)) return false;
    if (SIMPLE_VALUE_ONLY.has(flag)) {
      // Wert noch nicht bekannt (Kurzform-Prüfung vor dem Wert): später mit Wert erneut geprüft
      if (value !== null && (!SIMPLE_NAME.test(value) || value.toLowerCase() === "host")) dangerous = true;
    } else if (!HARMLESS.has(flag)) dangerous = true;
    if (value !== null && value.includes("docker.sock")) dangerous = true;
    return true;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const flag = eq === -1 ? tok : tok.slice(0, eq);
      const inline = eq === -1 ? null : tok.slice(eq + 1);
      if (!Object.hasOwn(DOCKER_RUN_FLAGS, flag)) return bad(tok);
      if (DOCKER_RUN_FLAGS[flag] === "bool") {
        if (inline !== null && !BOOL_VALUES.has(inline)) return bad(tok);
        if (!note(flag, null)) return bad(tok);
        args.push(tok);
      } else if (inline !== null) {
        if (!note(flag, inline)) return bad(tok);
        args.push(tok);
      } else {
        if (i + 1 >= tokens.length) return bad(tok);
        const value = tokens[++i];
        if (!note(flag, value)) return bad(tok);
        args.push(tok, value);
      }
    } else if (tok.startsWith("-") && tok.length > 1) {
      // Kurzformen wie bei pflag: Bool-Buchstaben dürfen kombiniert werden,
      // ein Wert-Buchstabe nimmt den Rest (oder das nächste Token) als Wert.
      let consumed = false;
      for (let j = 1; j < tok.length; j++) {
        const flag = `-${tok[j]}`;
        if (!Object.hasOwn(DOCKER_RUN_FLAGS, flag)) return bad(tok);
        if (!note(flag, null)) return bad(tok);
        if (DOCKER_RUN_FLAGS[flag] === "bool") continue;
        let value = tok.slice(j + 1);
        if (value.startsWith("=")) value = value.slice(1);
        if (tok.slice(j + 1) === "") {
          if (i + 1 >= tokens.length) return bad(tok);
          value = tokens[++i];
          args.push(tok, value);
        } else {
          args.push(tok);
        }
        if (!note(flag, value)) return bad(tok);
        consumed = true;
        break;
      }
      if (!consumed) args.push(tok);
    } else {
      return bad(tok);
    }
  }
  return { ok: true, args, dangerous };
}
