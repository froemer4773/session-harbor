// Merkt sich laufende Docker-Aufträge (ohne Geheimnisse, in sessionStorage, damit ein Neuladen die Abfrage fortsetzt)
// und fertige Einmal-Passwörter (nur im Arbeitsspeicher dieses Moduls, nie in Storage, Cookies oder Log).

export interface StoredJob {
  hostId: string;
  jobId: string;
  templateId: string;
}

export interface PendingSecret {
  hostId: string;
  jobId: string;
  templateId: string;
  user: string;
  password: string;
}

export const JOBS_MAX = 20;
export const SECRETS_MAX = 20;
const KEY = "sh.dockerJobs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length >= 1 && v.length <= max;

/** Liest die gespeicherten Aufträge streng: nur Typ, Länge und UUID-Muster der Auftrags-ID zählen, alles andere fällt weg. */
export function parseJobs(raw: string | null): StoredJob[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: StoredJob[] = [];
  for (const e of data) {
    if (out.length >= JOBS_MAX) break;
    if (!e || typeof e !== "object") continue;
    const { hostId, jobId, templateId } = e as Record<string, unknown>;
    if (text(hostId, 40) && text(jobId, 36) && UUID.test(jobId) && text(templateId, 40)) out.push({ hostId, jobId, templateId });
  }
  return out;
}

/** Schreibt nur die drei Felder, nie mehr. */
export const serializeJobs = (jobs: StoredJob[]): string =>
  JSON.stringify(jobs.slice(0, JOBS_MAX).map((j) => ({ hostId: j.hostId, jobId: j.jobId, templateId: j.templateId })));

export function loadJobs(hostId: string): StoredJob[] {
  try {
    return parseJobs(sessionStorage.getItem(KEY)).filter((j) => j.hostId === hostId);
  } catch {
    return [];
  }
}

export function saveJobs(hostId: string, jobs: { jobId: string; templateId: string }[]): void {
  try {
    const others = parseJobs(sessionStorage.getItem(KEY)).filter((j) => j.hostId !== hostId);
    sessionStorage.setItem(KEY, serializeJobs([...others, ...jobs.map((j) => ({ hostId, ...j }))]));
  } catch {
    // Storage nicht verfügbar: dann geht nur das Wiederaufnehmen nach dem Neuladen verloren.
  }
}

/** Hängt einen neuen Auftrag sofort an die gespeicherten an (ohne den Zustand einer Komponente, die inzwischen weg sein kann). */
export function addJob(hostId: string, job: { jobId: string; templateId: string }): void {
  const mine = loadJobs(hostId).filter((j) => j.jobId !== job.jobId);
  saveJobs(hostId, [...mine, job].slice(-JOBS_MAX));
}

// --- Warteschlange der Einmal-Passwörter ---

export const addSecret = (q: PendingSecret[], s: PendingSecret): PendingSecret[] => [...q, s].slice(-SECRETS_MAX);
export const nextSecret = (q: PendingSecret[], hostId: string): PendingSecret | undefined => q.find((s) => s.hostId === hostId);
export const removeSecret = (q: PendingSecret[], s: PendingSecret): PendingSecret[] => q.filter((x) => x !== s);

let queue: PendingSecret[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

// Erzeugungszähler: `clearAll` erhöht ihn. Eine Abfrage merkt sich den Stand beim Start und trägt nur ein, wenn er gleich ist.
let gen = 0;
export const generation = () => gen;

export const pendingSecrets = {
  add(s: PendingSecret) {
    queue = addSecret(queue, s);
    emit();
  },
  /** Trägt nur ein, wenn seit dem Start der Abfrage nicht abgemeldet wurde. */
  addIf(startedAt: number, s: PendingSecret): boolean {
    if (startedAt !== gen) return false;
    this.add(s);
    return true;
  },
  remove(s: PendingSecret) {
    queue = removeSecret(queue, s);
    emit();
  },
  snapshot: () => queue,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

// Laufende Abfragen je Auftrag: ein neuer Abfrager wartet auf die alte Anfrage, damit es nie zwei gleichzeitig gibt.
export const jobRequests = new Map<string, Promise<unknown>>();

/** Abmelden/401: alles verwerfen (Passwörter, Aufträge, laufende Anfragen) und spätere Ergebnisse alter Abfragen ignorieren. */
export function clearAll(): void {
  gen++;
  queue = [];
  jobRequests.clear();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage nicht verfügbar
  }
  emit();
}

/** Host entfernt: seine Passwörter und Aufträge vergessen. */
export function forgetHost(hostId: string): void {
  queue = queue.filter((s) => s.hostId !== hostId);
  saveJobs(hostId, []);
  emit();
}
