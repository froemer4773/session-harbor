import { describe, expect, it } from "vitest";
import { DOCKER_RUN_FLAGS, parseExtraOptions } from "./dockerOptions.js";

function ok(text: string) {
  const r = parseExtraOptions(text);
  if (!r.ok) throw new Error(`unerwartet abgelehnt: ${text} (${r.params.token})`);
  return r;
}

describe("parseExtraOptions", () => {
  it("leerer Text ergibt keine Argumente", () => {
    expect(parseExtraOptions("")).toEqual({ ok: true, args: [], dangerous: false });
    expect(parseExtraOptions("   \t ")).toEqual({ ok: true, args: [], dangerous: false });
  });

  it("zerlegt die Standardvorlage pi-os und stuft sie als gefährlich ein", () => {
    const r = ok(
      "--privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock",
    );
    expect(r.args).toEqual([
      "--privileged",
      "--cgroupns=host",
      "-v",
      "/sys/fs/cgroup:/sys/fs/cgroup:rw",
      "--tmpfs",
      "/run",
      "--tmpfs",
      "/run/lock",
    ]);
    expect(r.dangerous).toBe(true);
  });

  it("harmlose Grenzen sind nicht gefährlich", () => {
    const r = ok("--memory 512m --cpus=1.5");
    expect(r.args).toEqual(["--memory", "512m", "--cpus=1.5"]);
    expect(r.dangerous).toBe(false);
  });

  it("Anführungszeichen gruppieren ohne Escape", () => {
    expect(ok('--hostname "a b"').args).toEqual(["--hostname", "a b"]);
    expect(ok("--hostname 'a b'").args).toEqual(["--hostname", "a b"]);
  });

  it("nicht geschlossenes Anführungszeichen ist ein Fehler", () => {
    expect(parseExtraOptions('--hostname "a').ok).toBe(false);
    expect(parseExtraOptions("--hostname 'a").ok).toBe(false);
  });

  it("Shell-Zeichen sind gewöhnlicher Text", () => {
    const r = ok("--hostname 'x;$(id)'");
    expect(r.args).toEqual(["--hostname", "x;$(id)"]);
    expect(ok("--hostname a|b>c").args).toEqual(["--hostname", "a|b>c"]);
  });

  it("nach einem Wert-Flag ist das nächste Token der Wert, auch mit Minus", () => {
    expect(ok("--entrypoint -x").args).toEqual(["--entrypoint", "-x"]);
  });

  it("Wert-Flag ohne Wert ist ein Fehler", () => {
    expect(parseExtraOptions("--memory").ok).toBe(false);
    expect(parseExtraOptions("-v").ok).toBe(false);
  });

  it("kurze Formen: getrennt, angehängt und mit =", () => {
    expect(ok("-m 512m").args).toEqual(["-m", "512m"]);
    expect(ok("-m512m").args).toEqual(["-m512m"]);
    expect(ok("-u 1000:1000 -w /app -h box").dangerous).toBe(false);
  });

  it("kombinierte Bool-Kurzflags nur, wenn jeder Buchstabe bool ist", () => {
    expect(ok("-q").args).toEqual(["-q"]);
    expect(parseExtraOptions("-qz").ok).toBe(false);
    // Bool gefolgt von Wert-Flag mit angehängtem Wert ist erlaubt (wie pflag)
    expect(ok("-qm512m").args).toEqual(["-qm512m"]);
  });

  it("Bool-Flags: --init ist bool, --pull nimmt einen Wert", () => {
    expect(ok("--init").args).toEqual(["--init"]);
    expect(parseExtraOptions("--init yes").ok).toBe(false);
    expect(ok("--pull never").args).toEqual(["--pull", "never"]);
    expect(parseExtraOptions("--pull").ok).toBe(false);
    expect(ok("--sig-proxy=false").args).toEqual(["--sig-proxy=false"]);
    expect(parseExtraOptions("--init=maybe").ok).toBe(false);
  });

  const gesperrt = [
    "--label=com.sessionharbor.managed=false",
    "--label x=y",
    "-lx=y",
    "-l x=y",
    "--label-file f",
    "--name=x",
    "--name x",
    "--rm",
    "--rm=true",
    "--rm=false",
    "-d",
    "--detach",
    "-it",
    "-i",
    "-t",
    "--interactive",
    "--tty",
    "-qd",
    "--restart always",
    "--restart=always",
    "-p 80:80",
    "-p80:80",
    "--publish 80:80",
    "-P",
    "--publish-all",
    "-e A=B",
    "-eA=B",
    "--env A=B",
    "--env=A=B",
    "--env-file f",
    "--cidfile x",
    "--cidfile=x",
  ];
  for (const text of gesperrt) {
    it(`gesperrt: ${text}`, () => {
      expect(parseExtraOptions(text).ok).toBe(false);
    });
  }

  it("Abkürzungen und andere Schreibweisen sind unbekannte Flags", () => {
    for (const text of ["--na=x", "--Name=x", "--NAME x", "--nam x", "--priv", "--rm-", "-N x"]) {
      expect(parseExtraOptions(text).ok, text).toBe(false);
    }
  });

  it("unbekannte Flags und lose Wörter werden abgelehnt", () => {
    expect(parseExtraOptions("--bogus").ok).toBe(false);
    expect(parseExtraOptions("nginx").ok).toBe(false);
    expect(parseExtraOptions("--memory 512m evil").ok).toBe(false);
    expect(parseExtraOptions("--").ok).toBe(false);
    expect(parseExtraOptions("-").ok).toBe(false);
  });

  it("der Fehler nennt das Token", () => {
    expect(parseExtraOptions("--memory 512m evil")).toEqual({
      ok: false,
      code: "docker.badOption",
      params: { token: "evil" },
    });
  });

  it("gefährlich: Docker-Socket, Volumes, Mounts, Capabilities, Geräte", () => {
    expect(ok("-v/var/run/docker.sock:/s").dangerous).toBe(true);
    expect(ok("--hostname docker.sock").dangerous).toBe(true);
    expect(ok("--volume /a:/b").dangerous).toBe(true);
    expect(ok("--mount type=tmpfs,destination=/x").dangerous).toBe(true);
    expect(ok("--cap-add SYS_ADMIN").dangerous).toBe(true);
    expect(ok("--device /dev/fuse").dangerous).toBe(true);
    expect(ok("--security-opt seccomp=unconfined").dangerous).toBe(true);
    expect(ok("--privileged").dangerous).toBe(true);
    expect(ok("--pid host").dangerous).toBe(true);
    expect(ok("--ipc=host").dangerous).toBe(true);
    expect(ok("--uts host").dangerous).toBe(true);
    expect(ok("--use-api-socket").dangerous).toBe(true);
  });

  it("fail-closed: nicht ausdrücklich harmlose Flags sind gefährlich", () => {
    expect(ok("--volumes-from x").dangerous).toBe(true);
    expect(ok("--gpus all").dangerous).toBe(true);
    expect(ok("--runtime nvidia").dangerous).toBe(true);
    expect(ok("--volume-driver d").dangerous).toBe(true);
    expect(ok("--link a:b").dangerous).toBe(true);
    expect(ok("--memory 512m --cpus=1.5").dangerous).toBe(false);
  });

  it("Netzwerk: nur ein einfacher Name ist harmlos", () => {
    expect(ok("--network name=host").dangerous).toBe(true);
    expect(ok("--network=name=host,alias=x").dangerous).toBe(true);
    expect(ok("--network container:abc").dangerous).toBe(true);
    expect(ok("--network HOST").dangerous).toBe(true);
    expect(ok("--network mynet").dangerous).toBe(false);
    expect(ok("--cgroup-parent /x").dangerous).toBe(true);
    expect(ok("--userns container:x").dangerous).toBe(true);
  });

  it("Quote-Splicing ergibt dasselbe Token und wird als gesperrt abgelehnt", () => {
    expect(parseExtraOptions('--na"me"=x').ok).toBe(false);
  });

  it("-m=512m: das = nach dem Kurzflag wird wie bei pflag entfernt, harmlos", () => {
    const r = ok("-m=512m");
    expect(r.args).toEqual(["-m=512m"]);
    expect(r.dangerous).toBe(false);
  });

  it("gefährlich nur bei Wert host: network, net, userns, cgroupns", () => {
    expect(ok("--network host").dangerous).toBe(true);
    expect(ok("--network=host").dangerous).toBe(true);
    expect(ok("--net host").dangerous).toBe(true);
    expect(ok("--network mynet").dangerous).toBe(false);
    expect(ok("--userns host").dangerous).toBe(true);
    expect(ok("--userns=private").dangerous).toBe(false);
    expect(ok("--cgroupns private").dangerous).toBe(false);
  });
});

describe("DOCKER_RUN_FLAGS", () => {
  it("enthält die Aritäten mit Stolperfallen", () => {
    expect(DOCKER_RUN_FLAGS["--pull"]).toBe("value");
    expect(DOCKER_RUN_FLAGS["--init"]).toBe("bool");
    expect(DOCKER_RUN_FLAGS["--privileged"]).toBe("bool");
    expect(DOCKER_RUN_FLAGS["-v"]).toBe("value");
    expect(DOCKER_RUN_FLAGS["-h"]).toBe("value");
    expect(DOCKER_RUN_FLAGS["-q"]).toBe("bool");
  });
});
