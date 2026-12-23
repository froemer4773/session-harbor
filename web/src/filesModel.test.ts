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
  type FileEntry,
} from "./filesModel";
import { UPLOAD_CONTENT_TYPE, applyUploadHeaders, uploadFile } from "./filesApi";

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
    const u = downloadUrl(3, "a b/50%#x.txt");
    expect(u).toBe("/api/sessions/3/files/download?path=a%20b%2F50%25%23x.txt");
    expect(new URL(u, "http://x").searchParams.get("path")).toBe("a b/50%#x.txt");
  });
  it("archiveUrl wiederholt path", () => {
    const u = archiveUrl(3, ["a", "b/ü"]);
    expect(u).toBe("/api/sessions/3/files/archive?path=a&path=b%2F%C3%BC");
    expect(new URL(u, "http://x").searchParams.getAll("path")).toEqual(["a", "b/ü"]);
  });
  it("archiveUrlFits prüft die Länge mit Umlauten", () => {
    expect(MAX_ARCHIVE_ENTRIES).toBe(100);
    expect(archiveUrlFits(archiveUrl(1, ["a", "b"]))).toBe(true);
    const lang = Array.from({ length: 100 }, (_, i) => `äöüßÄÖÜ-ordner/äöüäöüäöüäöü-${i}.txt`);
    const url = archiveUrl(1, lang);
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
      const p = uploadFile(7, "a b", new Blob(["x"]) as File & { name: string }, { overwrite: true, onProgress: (n) => seen.push(n) });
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
      const p = uploadFile(7, "", new Blob(["x"]) as File & { name: string }, {});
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
      const p = uploadFile(7, "", new Blob(["x"]) as File & { name: string }, { signal: ac.signal });
      ac.abort();
      const r = await p;
      expect(r.ok).toBe(false);
      expect(FakeXhr.last.aborted).toBe(true);
    });
  });
});
