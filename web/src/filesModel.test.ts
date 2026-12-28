import { describe, expect, it } from "vitest";
import {
  ARCHIVE_URL_MAX,
  MAX_ARCHIVE_ENTRIES,
  archiveUrl,
  archiveUrlFits,
  canMoveInto,
  conflicts,
  crumbs,
  downloadUrl,
  formatSize,
  joinPath,
  nextFreeName,
  parentPath,
  showsZipHint,
  type FileEntry,
} from "./filesModel";
import {
  EMPTY_QUEUE,
  jumpToStart,
  MAX_PARALLEL_UPLOADS,
  activeUploads,
  uploadsForDisplay,
  archiveRequest,
  canMoveAllInto,
  chunked,
  filesAvailable,
  isPlainName,
  mayHaveStored,
  closeSteps,
  navPop,
  navTo,
  openNav,
  sheetDepth,
  sheetEntry,
  staleSteps,
  nameSummary,
  pruneSelection,
  queueReducer,
  startable,
  takenNames,
  toggleAll,
  toggleSelected,
  uploadOutcome,
  type QueueAction,
  type SheetNav,
  type UploadQueue,
} from "./filesModel";
import { t } from "./i18n";
import { UPLOAD_CONTENT_TYPE, applyUploadHeaders, startDownload, uploadFile } from "./filesApi";

const entry = (name: string): FileEntry => ({ name, type: "file", size: 1, mtime: 0 });

describe("Pfade", () => {
  it("joinPath und parentPath", () => {
    expect(joinPath("", "a")).toBe("a");
    expect(joinPath("a/b", "c.txt")).toBe("a/b/c.txt");
    expect(parentPath("a/b")).toBe("a");
    expect(parentPath("a")).toBe("");
    expect(parentPath("")).toBe("");
  });
  it("crumbs", () => {
    expect(crumbs("")).toEqual([{ label: "", path: "" }]);
    expect(crumbs("a/b")).toEqual([
      { label: "", path: "" },
      { label: "a", path: "a" },
      { label: "b", path: "a/b" },
    ]);
  });
});

describe("formatSize", () => {
  it("rundet in 1024er Schritten", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatSize(3 * 1024 ** 3)).toBe("3.0 GB");
  });
});

describe("nextFreeName", () => {
  it("zählt hoch", () => {
    expect(nextFreeName("a.txt", new Set(["a.txt"]))).toBe("a (2).txt");
    expect(nextFreeName("a.txt", new Set(["a.txt", "a (2).txt"]))).toBe("a (3).txt");
  });
  it("ohne Endung und bei versteckten Dateien", () => {
    expect(nextFreeName("a", new Set(["a"]))).toBe("a (2)");
    expect(nextFreeName(".env", new Set([".env"]))).toBe(".env (2)");
  });
  it("freier Name bleibt", () => {
    expect(nextFreeName("b.txt", new Set(["a.txt"]))).toBe("b.txt");
  });
});

describe("conflicts", () => {
  it("liefert vorhandene Namen", () => {
    expect(conflicts(["a", "b", "c"], [entry("b"), entry("c"), entry("d")])).toEqual(["b", "c"]);
    expect(conflicts(["x"], [])).toEqual([]);
  });
});

describe("canMoveInto", () => {
  it("nicht in sich selbst oder Unterordner", () => {
    expect(canMoveInto("a", "a")).toBe(false);
    expect(canMoveInto("a", "a/b")).toBe(false);
    expect(canMoveInto("a", "ab")).toBe(true);
    expect(canMoveInto("a/b", "")).toBe(true);
    expect(canMoveInto("a", "")).toBe(true);
  });
});

describe("URLs", () => {
  it("downloadUrl kodiert Sonderzeichen", () => {
    const u = downloadUrl("/api/sessions/3/files", "a b/50%#x.txt");
    expect(u).toBe("/api/sessions/3/files/download?path=a%20b%2F50%25%23x.txt");
    expect(new URL(u, "http://x").searchParams.get("path")).toBe("a b/50%#x.txt");
  });
  it("downloadUrl hängt an die Basis eines Hosts an", () => {
    expect(downloadUrl("/api/hosts/pi/files", "etc/hosts")).toBe("/api/hosts/pi/files/download?path=etc%2Fhosts");
  });
  it("archiveUrl wiederholt path", () => {
    const u = archiveUrl("/api/sessions/3/files", ["a", "b/ü"]);
    expect(u).toBe("/api/sessions/3/files/archive?path=a&path=b%2F%C3%BC");
    expect(new URL(u, "http://x").searchParams.getAll("path")).toEqual(["a", "b/ü"]);
  });
  it("archiveUrlFits prüft die Länge mit Umlauten", () => {
    expect(MAX_ARCHIVE_ENTRIES).toBe(100);
    expect(archiveUrlFits(archiveUrl("/api/sessions/1/files", ["a", "b"]))).toBe(true);
    const lang = Array.from({ length: 100 }, (_, i) => `äöüßÄÖÜ-ordner/äöüäöüäöüäöü-${i}.txt`);
    const url = archiveUrl("/api/sessions/1/files", lang);
    expect(url.length).toBeGreaterThan(ARCHIVE_URL_MAX);
    expect(archiveUrlFits(url)).toBe(false);
  });
});

describe("Upload", () => {
  it("setzt den Inhaltstyp ausdrücklich", () => {
    const set: [string, string][] = [];
    applyUploadHeaders({ setRequestHeader: (k, v) => set.push([k, v]) });
    expect(set).toEqual([["Content-Type", "application/octet-stream"]]);
    expect(UPLOAD_CONTENT_TYPE).toBe("application/octet-stream");
  });

  class FakeXhr {
    static last: FakeXhr;
    headers: Record<string, string> = {};
    method = "";
    url = "";
    status = 0;
    responseText = "";
    upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    body: unknown;
    aborted = false;
    constructor() {
      FakeXhr.last = this;
    }
    open(m: string, u: string) {
      this.method = m;
      this.url = u;
    }
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    send(b: unknown) {
      this.body = b;
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
  }

  const withFake = async (fn: () => Promise<void>) => {
    const old = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;
    try {
      await fn();
    } finally {
      (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = old;
    }
  };

  it("sendet PUT mit Inhaltstyp, Fortschritt und Erfolg", async () => {
    await withFake(async () => {
      const seen: number[] = [];
      const p = uploadFile("/api/sessions/7/files", "a b", new Blob(["x"]) as File & { name: string }, { overwrite: true, onProgress: (n) => seen.push(n) });
      const x = FakeXhr.last;
      expect(x.method).toBe("PUT");
      expect(x.url).toContain("/api/sessions/7/files/upload?path=a%20b&name=");
      expect(x.url).toContain("overwrite=1");
      expect(x.headers["Content-Type"]).toBe("application/octet-stream");
      x.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
      x.status = 200;
      x.onload?.();
      expect(await p).toEqual({ ok: true });
      expect(seen).toEqual([0.25]);
    });
  });

  it("liefert Fehlertext, Code und Status", async () => {
    await withFake(async () => {
      const p = uploadFile("/api/sessions/7/files", "", new Blob(["x"]) as File & { name: string }, {});
      const x = FakeXhr.last;
      x.status = 409;
      x.responseText = JSON.stringify({ error: "A file or folder with this name already exists.", code: "files.exists" });
      x.onload?.();
      const r = await p;
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe("files.exists");
        expect(r.status).toBe(409);
        expect(r.message.length).toBeGreaterThan(0);
      }
    });
  });

  it("bricht über AbortSignal ab", async () => {
    await withFake(async () => {
      const ac = new AbortController();
      const p = uploadFile("/api/sessions/7/files", "", new Blob(["x"]) as File & { name: string }, { signal: ac.signal });
      ac.abort();
      const r = await p;
      expect(r.ok).toBe(false);
      expect(FakeXhr.last.aborted).toBe(true);
    });
  });
});

describe("filesAvailable", () => {
  it("geht auf diesem Pi, auch bei beendeter Session", () => {
    expect(filesAvailable({ hostId: "pi", status: "läuft" })).toEqual({ ok: true });
    expect(filesAvailable({ hostId: "pi", status: "beendet" })).toEqual({ ok: true });
  });
  it("geht auch auf Fremdhosts, solange der Host erreichbar ist", () => {
    expect(filesAvailable({ hostId: "3", status: "läuft" })).toEqual({ ok: true });
    expect(filesAvailable({ hostId: "3", status: "beendet" })).toEqual({ ok: true });
  });
  it("nennt einen nicht erreichbaren Host zuerst", () => {
    expect(filesAvailable({ hostId: "3", status: "unbekannt" })).toEqual({ ok: false, reason: "files.hostUnavailable" });
    expect(filesAvailable({ hostId: "pi", status: "unbekannt" })).toEqual({ ok: false, reason: "files.hostUnavailable" });
  });
});

describe("Auswahl", () => {
  const liste = [entry("a"), entry("b")];
  it("schaltet einzelne Einträge um, ohne die alte Menge zu ändern", () => {
    const alt = new Set(["a"]);
    expect([...toggleSelected(alt, "b")]).toEqual(["a", "b"]);
    expect([...toggleSelected(alt, "a")]).toEqual([]);
    expect([...alt]).toEqual(["a"]);
  });
  it("wählt alle aus, und keinen, wenn schon alle ausgewählt sind", () => {
    expect([...toggleAll(new Set(["a"]), liste)]).toEqual(["a", "b"]);
    expect([...toggleAll(new Set(["a", "b"]), liste)]).toEqual([]);
  });
  it("vergisst verschwundene Einträge", () => {
    expect([...pruneSelection(new Set(["a", "weg"]), liste)]).toEqual(["a"]);
  });
});

describe("archiveRequest", () => {
  it("liefert die Adresse", () => {
    expect(archiveRequest("/api/sessions/1/files", ["a", "b"])).toBe(archiveUrl("/api/sessions/1/files", ["a", "b"]));
  });
  it("lehnt zu viele Einträge und zu lange Adressen ab", () => {
    const viele = Array.from({ length: MAX_ARCHIVE_ENTRIES + 1 }, (_, i) => `f${i}`);
    expect(archiveRequest("/api/sessions/1/files", viele.slice(1))).not.toBeNull();
    expect(archiveRequest("/api/sessions/1/files", viele)).toBeNull();
    expect(archiveRequest("/api/sessions/1/files", ["x".repeat(ARCHIVE_URL_MAX)])).toBeNull();
  });
});

describe("Verschieben, Löschen und Namen", () => {
  it("canMoveAllInto verlangt ein gültiges, anderes Ziel für alle", () => {
    expect(canMoveAllInto(["x/a", "x/b"], "")).toBe(true);
    expect(canMoveAllInto(["x/a", "x/b"], "x/a")).toBe(false);
    expect(canMoveAllInto(["x/a", "x/b"], "x/b/c")).toBe(false);
    expect(canMoveAllInto(["x/a"], "x")).toBe(false); // liegt schon dort
  });
  it("nameSummary nennt die ersten fünf", () => {
    expect(nameSummary(["1", "2"])).toEqual({ shown: ["1", "2"], more: 0 });
    expect(nameSummary(["1", "2", "3", "4", "5", "6", "7"])).toEqual({ shown: ["1", "2", "3", "4", "5"], more: 2 });
  });
  it("chunked teilt in Blöcke", () => {
    expect(chunked([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunked([], 2)).toEqual([]);
  });
  it("isPlainName lehnt Pfade und leere Namen ab", () => {
    expect(isPlainName("a b.txt")).toBe(true);
    expect(isPlainName(".env")).toBe(true);
    for (const n of ["", ".", "..", "a/b", "a\\b"]) expect(isPlainName(n), n).toBe(false);
  });
});

describe("Upload-Warteschlange", () => {
  const datei = (name: string) => new File(["x"], name);
  const spiele = (...actions: QueueAction[]): UploadQueue => actions.reduce(queueReducer, EMPTY_QUEUE);
  const add = (names: string[], existing: string[] = [], dir = ""): QueueAction => ({ type: "add", dir, files: names.map(datei), existing });
  const zustand = (q: UploadQueue) => q.items.map((i) => i.status);

  it("nimmt Dateien auf und hält Konflikte gleich an", () => {
    const q = spiele(add(["a", "b"], ["b"], "ordner"), add(["c"]));
    expect(q.items.map((i) => [i.id, i.dir, i.name, i.status])).toEqual([
      [1, "ordner", "a", "queued"],
      [2, "ordner", "b", "conflict"],
      [3, "", "c", "queued"],
    ]);
  });

  it("startet höchstens zwei gleichzeitig und rückt nach", () => {
    expect(MAX_PARALLEL_UPLOADS).toBe(2);
    let q = spiele(add(["a", "b", "c"]));
    expect(startable(q).map((i) => i.id)).toEqual([1, 2]);
    q = queueReducer(q, { type: "start", id: 1 });
    expect(startable(q).map((i) => i.id)).toEqual([2]);
    q = queueReducer(q, { type: "start", id: 2 });
    expect(startable(q)).toEqual([]);
    q = queueReducer(q, { type: "finish", id: 1, outcome: { status: "done" } });
    expect(startable(q).map((i) => i.id)).toEqual([3]);
  });

  it("merkt Fortschritt nur während der Übertragung", () => {
    let q = spiele(add(["a"]), { type: "progress", id: 1, progress: 0.5 });
    expect(q.items[0]!.progress).toBe(0);
    q = queueReducer(queueReducer(q, { type: "start", id: 1 }), { type: "progress", id: 1, progress: 0.5 });
    expect(q.items[0]!.progress).toBe(0.5);
    q = queueReducer(q, { type: "finish", id: 1, outcome: { status: "done" } });
    expect(q.items[0]).toMatchObject({ status: "done", progress: 1 });
  });

  it("Fehler und Abbruch lassen sich wiederholen", () => {
    let q = spiele(add(["a", "b"]), { type: "start", id: 1 }, { type: "finish", id: 1, outcome: { status: "failed", message: "voll" } }, { type: "cancel", id: 2 });
    expect(q.items[0]).toMatchObject({ status: "failed", message: "voll" });
    expect(q.items[1]!.status).toBe("aborted");
    q = queueReducer(queueReducer(q, { type: "retry", id: 1 }), { type: "retry", id: 2 });
    expect(q.items[0]).toMatchObject({ status: "queued", message: null, progress: 0 });
    expect(q.items[1]!.status).toBe("queued");
  });

  it("cancel lässt eine laufende Übertragung stehen, das Ende meldet der Aufruf", () => {
    const q = spiele(add(["a"]), { type: "start", id: 1 }, { type: "cancel", id: 1 });
    expect(q.items[0]!.status).toBe("uploading");
    expect(queueReducer(q, { type: "finish", id: 1, outcome: { status: "aborted" } }).items[0]!.status).toBe("aborted");
  });

  it("löst Namenskonflikte: überschreiben, umbenennen, überspringen", () => {
    const q = spiele(
      add(["a", "b", "c"], ["a", "b", "c"]),
      { type: "overwrite", id: 1 },
      { type: "rename", id: 2, name: "b (2)" },
      { type: "skip", id: 3 },
    );
    expect(q.items.map((i) => [i.name, i.status, i.overwrite])).toEqual([
      ["a", "queued", true],
      ["b (2)", "queued", false],
      ["c", "skipped", false],
    ]);
  });

  it("takenNames kennt Liste und Warteschlange desselben Ordners", () => {
    const q = spiele(add(["a.txt"], [], "x"), add(["b.txt"], [], "y"), add(["c.txt"], [], "x"), { type: "cancel", id: 3 });
    const taken = takenNames(q, "x", [entry("z")]);
    expect([...taken].sort()).toEqual(["a.txt", "z"]);
    expect(nextFreeName("a.txt", taken)).toBe("a (2).txt");
  });

  it("zählt offene und entfernt beendete Einträge", () => {
    const q = spiele(add(["a", "b", "c"], ["c"]), { type: "start", id: 1 }, { type: "finish", id: 1, outcome: { status: "done" } });
    expect(activeUploads(q)).toBe(2);
    expect(zustand(queueReducer(q, { type: "clear" }))).toEqual(["queued", "conflict"]);
  });

  it("neue Dateien räumen fertige weg, Fehler bleiben zum Wiederholen stehen", () => {
    const q = spiele(
      add(["a", "b"]),
      { type: "start", id: 1 },
      { type: "finish", id: 1, outcome: { status: "done" } },
      { type: "start", id: 2 },
      { type: "finish", id: 2, outcome: { status: "failed", message: null } },
      add(["c"]),
    );
    expect(q.items.map((i) => [i.id, i.status])).toEqual([[2, "failed"], [3, "queued"]]);
  });

  it("zeigt Unerledigtes vor Fertigem", () => {
    const q = spiele(add(["a", "b", "c"]), { type: "start", id: 1 }, { type: "finish", id: 1, outcome: { status: "done" } });
    expect(uploadsForDisplay(q).map((i) => i.id)).toEqual([2, 3, 1]);
  });
});

describe("uploadOutcome", () => {
  const netz = { ok: false as const, message: "Error 0" };
  it("unterscheidet Abbruch und Netzwerkfehler", () => {
    expect(uploadOutcome(netz, true, false)).toEqual({ status: "aborted" });
    expect(uploadOutcome(netz, false, false)).toEqual({ status: "failed", message: null });
  });
  it("Erfolg zählt auch nach einem zu späten Abbruch", () => {
    expect(uploadOutcome({ ok: true }, true, false)).toEqual({ status: "done" });
  });
  it("vorhandener Name wird zum Konflikt, andere Serverfehler behalten ihren Text", () => {
    const exists = { ok: false as const, message: "gibt es", code: "files.exists", status: 409 };
    expect(uploadOutcome(exists, false, false)).toEqual({ status: "conflict" });
    expect(uploadOutcome(exists, false, true)).toEqual({ status: "failed", message: "gibt es" });
    expect(uploadOutcome({ ok: false, message: "zu groß", code: "files.tooLarge", status: 413 }, false, false)).toEqual({ status: "failed", message: "zu groß" });
  });
});

describe("mayHaveStored", () => {
  it("nach Erfolg, Abbruch und Netzwerkfehler kann die Datei auf dem Server liegen", () => {
    expect(mayHaveStored({ status: "done" })).toBe(true);
    expect(mayHaveStored({ status: "aborted" })).toBe(true);
    expect(mayHaveStored({ status: "failed", message: null })).toBe(true);
  });
  it("nach einer Ablehnung des Servers nicht", () => {
    expect(mayHaveStored({ status: "conflict" })).toBe(false);
    expect(mayHaveStored({ status: "failed", message: "zu groß" })).toBe(false);
  });
});

describe("startDownload", () => {
  const spiele = async (antwort: () => Promise<Response>, vorher?: (c: AbortController) => void) => {
    const controller = new AbortController();
    const fehler: string[] = [];
    const begonnen: { url: string; probeBeendet: boolean }[] = [];
    vorher?.(controller);
    await startDownload("/x", (m) => fehler.push(m), {
      controller,
      fetch: antwort,
      begin: (url) => begonnen.push({ url, probeBeendet: controller.signal.aborted }),
    });
    return { fehler, begonnen };
  };

  it("beendet die Probe und startet dann den Download", async () => {
    expect(await spiele(async () => new Response("inhalt"))).toEqual({ fehler: [], begonnen: [{ url: "/x", probeBeendet: true }] });
  });
  it("zeigt den Grund des Servers und lädt nichts herunter", async () => {
    const zuGross = async () => new Response(JSON.stringify({ error: "x", code: "files.tooLarge" }), { status: 413 });
    expect(await spiele(zuGross)).toEqual({ fehler: [t("err.files.tooLarge")], begonnen: [] });
  });
  it("meldet eine fehlende Verbindung", async () => {
    expect(await spiele(() => Promise.reject(new TypeError("Failed to fetch")))).toEqual({ fehler: [t("files.offline")], begonnen: [] });
  });
  it("bleibt still, wenn das Blatt während der Probe geschlossen wurde", async () => {
    expect(await spiele(() => Promise.reject(new Error("aborted")), (c) => c.abort())).toEqual({ fehler: [], begonnen: [] });
    expect(await spiele(async () => new Response("inhalt"), (c) => c.abort())).toEqual({ fehler: [], begonnen: [] });
  });
});

describe("Verlauf des Blatts (Zurück-Taste)", () => {
  const frei = { busy: false, dialog: false, uploads: false };
  const e = (path: string) => sheetEntry("s", path);
  /** Blatt, das ruhig in `path` steht. */
  const in_ = (path: string): SheetNav => ({ sheet: "s", path, at: path, target: null });
  const pop = (path: string, popped: unknown, ctx = {}) => navPop(in_(path), popped, { ...frei, ...ctx });

  it("ein Eintrag für das Blatt und einer je Unterordner", () => {
    expect([sheetDepth(""), sheetDepth("a"), sheetDepth("a/b")]).toEqual([1, 2, 3]);
    expect(e("a/b")).toEqual({ filesSheet: true, sheet: "s", path: "a/b" });
    expect(openNav("s")).toEqual(in_(""));
  });

  it("abwärts legt einen Eintrag an, aufwärts geht mehrere Schritte zurück", () => {
    expect(navTo(in_("a"), "a/b")).toEqual({ nav: in_("a/b"), push: ["a/b"], go: 0 });
    expect(navTo(in_("a/b"), "")).toEqual({ nav: { sheet: "s", path: "", at: "a/b", target: "" }, push: [], go: -2 });
    expect(navTo(in_("a"), "a")).toEqual({ nav: in_("a"), push: [], go: 0 });
  });

  it("Doppelklick in der Pfadleiste geht nur einmal zurück", () => {
    const eins = navTo(in_("a/b"), "");
    const zwei = navTo(eins.nav, "");
    expect(zwei).toEqual({ nav: eins.nav, push: [], go: 0 });
    expect(navPop(zwei.nav, e(""), frei)).toEqual({ nav: in_(""), push: [], go: 0, action: "ignore" });
  });

  it("ein zweites Ziel wartet auf die Ankunft und rechnet von dort", () => {
    // Erst nach a, vor der Ankunft weiter zur Wurzel.
    const hoch = navTo(navTo(in_("a/b"), "a").nav, "");
    expect(hoch.go).toBe(0);
    expect(navPop(hoch.nav, e("a"), frei)).toMatchObject({ action: "ignore", go: -1, push: [], nav: { path: "", target: "" } });
    // Erst zur Wurzel, vor der Ankunft in einen anderen Zweig.
    const quer = navTo(navTo(in_("a/b"), "").nav, "c/d");
    expect(quer).toMatchObject({ go: 0, push: [] });
    expect(navPop(quer.nav, e(""), frei)).toEqual({ nav: in_("c/d"), push: ["c", "c/d"], go: 0, action: "ignore" });
  });

  it("Schließen nach einem Klick in der Pfadleiste wartet die Ankunft ab", () => {
    expect(closeSteps(in_("a/b"), e("a/b"))).toBe(3);
    expect(closeSteps(navTo(in_("a/b"), "").nav, e("a/b"))).toBe(0);
    // Bei der Ankunft ist das Blatt zu: Nur der Eintrag, auf dem der Browser jetzt steht, ist noch übrig.
    expect(staleSteps(e(""), null)).toBe(1);
    // Schon woanders (Zurück hat geschlossen, andere Seite)
    expect(closeSteps(in_(""), null)).toBe(0);
  });

  it("zeigt den Ordner des Eintrags, auch vorwärts", () => {
    expect(pop("a/b", e("a"))).toEqual({ action: "show", nav: in_("a"), push: [], go: 0 });
    expect(pop("a/b", e(""))).toMatchObject({ action: "show", nav: in_("") });
    expect(pop("", e("a"))).toMatchObject({ action: "show", nav: in_("a") });
  });

  it("vor dem ersten Eintrag schließt es, bei Uploads erst nach Rückfrage", () => {
    expect(pop("", null)).toMatchObject({ action: "close", go: 0 });
    expect(pop("", { filesSheet: "x" })).toMatchObject({ action: "close" });
    expect(pop("", sheetEntry("alt", "a"))).toMatchObject({ action: "close" });
    expect(pop("", null, { uploads: true })).toMatchObject({ action: "confirm", go: 1 });
    // Mehrere Einträge auf einmal (langes Drücken auf Zurück)
    expect(pop("a/b", null, { uploads: true })).toMatchObject({ action: "confirm", go: 3 });
  });

  it("Uploads stören das Wechseln des Ordners nicht", () => {
    expect(pop("a", e(""), { uploads: true })).toMatchObject({ action: "show", nav: in_("") });
  });

  it("während einer laufenden Aktion bleibt alles stehen, auch bei mehrfachem Zurück", () => {
    const ctx = { busy: true, dialog: true, uploads: true };
    expect(pop("a/b", null, ctx)).toMatchObject({ action: "stay", go: 3 });
    const eins = pop("a/b", e("a"), ctx);
    expect(eins).toEqual({ action: "stay", push: [], go: 1, nav: { sheet: "s", path: "a/b", at: "a", target: "a/b" } });
    const da = navPop(eins.nav, e("a/b"), { ...frei, ...ctx });
    expect(da).toEqual({ action: "ignore", push: [], go: 0, nav: in_("a/b") });
    expect(navPop(da.nav, e("a"), { ...frei, ...ctx })).toMatchObject({ action: "stay", go: 1 });
  });

  it("eine offene Rückfrage (auch ein Namenskonflikt) geht zuerst zu, der Ordner bleibt", () => {
    expect(pop("a", e(""), { dialog: true })).toMatchObject({ action: "dismiss", go: 1, nav: { path: "a" } });
    expect(pop("a", null, { dialog: true, uploads: true })).toMatchObject({ action: "dismiss", go: 2, nav: { path: "a" } });
    expect(pop("a", e("a/b"), { dialog: true })).toMatchObject({ action: "dismiss", go: -1, nav: { path: "a" } });
  });

  it("Zurück während eines eigenen Sprungs", () => {
    const { nav } = navTo(in_("a/b"), "a");
    // Erst kommt der Sprung an, dann das Zurück der Person.
    const da = navPop(nav, e("a"), frei);
    expect(da).toMatchObject({ action: "ignore", go: 0 });
    expect(navPop(da.nav, e(""), frei)).toMatchObject({ action: "show", nav: in_("") });
    // Der Browser fasst beides zusammen: gilt als Zurück, nichts bleibt offen.
    expect(navPop(nav, e(""), frei)).toEqual({ action: "show", nav: in_(""), push: [], go: 0 });
    expect(navPop(nav, null, { ...frei, uploads: true })).toMatchObject({ action: "confirm", go: 2 });
  });

  it("staleSteps führt aus Einträgen heraus, zu denen kein Blatt offen ist", () => {
    expect(staleSteps(sheetEntry("alt", "a/b"), null)).toBe(3);
    expect(staleSteps(sheetEntry("alt", ""), "s")).toBe(1);
    expect(staleSteps(e("a"), "s")).toBe(0);
    expect(staleSteps(null, null)).toBe(0);
  });
});

describe("showsZipHint", () => {
  it("zeigt den Hinweis nur für Sessions auf Fremdhosts, nicht für den Pi", () => {
    expect(showsZipHint("3", "pi")).toBe(true);
    expect(showsZipHint("pi", "pi")).toBe(false);
  });
});

describe("Host-Dateien: Ablauf der Bestätigung und Startordner", () => {
  const file = new File(["x"], "a");
  const add = () => queueReducer(EMPTY_QUEUE, { type: "add", dir: "", files: [file], existing: [] });

  it("ein an der Bestätigung gescheiterter Upload wartet wieder", () => {
    const outcome = uploadOutcome({ ok: false, message: "x", code: "common.reauth", status: 403 }, false, false);
    expect(outcome).toEqual({ status: "queued" });
    const running = queueReducer(add(), { type: "start", id: 1 });
    expect(queueReducer(running, { type: "finish", id: 1, outcome }).items[0]).toMatchObject({ status: "queued", progress: 0 });
  });

  it("solange die Abfrage offen ist, startet nichts", () => {
    expect(startable(add(), true)).toEqual([]);
    expect(startable(add())).toHaveLength(1);
  });

  it("springt nur ins Home, solange niemand etwas getan hat", () => {
    const idle = { alive: true, dir: "", dialog: false };
    expect(jumpToStart(idle)).toBe(true);
    expect(jumpToStart({ ...idle, alive: false })).toBe(false);
    expect(jumpToStart({ ...idle, dir: "etc" })).toBe(false);
    expect(jumpToStart({ ...idle, dialog: true })).toBe(false);
  });
});
