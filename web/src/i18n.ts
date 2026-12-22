import { de } from "./locales/de";
import { en } from "./locales/en";

export type Lang = "en" | "de";
export type Choice = Lang | "auto";
export type Params = Record<string, string | number>;
export type Key = keyof typeof en;
export type Translate = (key: Key, params?: Params) => string;

const STORAGE_KEY = "lang";
const LANGS: readonly Lang[] = ["en", "de"];
const dictionaries: Record<Lang, Record<Key, string>> = { en, de };

function isLang(v: unknown): v is Lang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

/** Gespeicherte Wahl, sonst erste unterstützte Browsersprache (nur Hauptteil), sonst Englisch. */
export function detectLanguage(saved: string | null, browser: readonly string[]): Lang {
  if (isLang(saved)) return saved;
  for (const entry of browser) {
    const main = entry.split(/[-_]/)[0]?.toLowerCase();
    if (isLang(main)) return main;
  }
  return "en";
}

export function readChoice(storage: Pick<Storage, "getItem"> | undefined): Choice {
  try {
    const v = storage?.getItem(STORAGE_KEY);
    return isLang(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

export function writeChoice(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, choice: Choice): void {
  try {
    if (choice === "auto") storage?.removeItem(STORAGE_KEY);
    else storage?.setItem(STORAGE_KEY, choice);
  } catch {
    // Speicher gesperrt (z. B. privater Modus): die Wahl gilt nur bis zum Neuladen.
  }
}

/** Ersetzt {name}; ein fehlender Wert lässt den Platzhalter stehen. */
export function interpolate(template: string, params?: Params): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params?.[name];
    return v === undefined ? whole : String(v);
  });
}

export function translate(lang: Lang, key: Key, params?: Params): string {
  return interpolate(dictionaries[lang][key] ?? en[key] ?? key, params);
}

// Modulzustand: wird beim ersten Zugriff aus localStorage und navigator gelesen
// und funktioniert auch ohne Browser (Vitest in Node).
let choice: Choice | undefined;
let lang: Lang | undefined;
const listeners = new Set<() => void>();

function storage(): Storage | undefined {
  try {
    return typeof window !== "undefined" && typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

function resolve(c: Choice): Lang {
  return c === "auto" ? detectLanguage(null, browserLanguages()) : c;
}

function init(): void {
  if (choice !== undefined) return;
  choice = readChoice(storage());
  lang = resolve(choice);
}

export function getChoice(): Choice {
  init();
  return choice as Choice;
}

export function getLang(): Lang {
  init();
  return lang as Lang;
}

export function setChoice(c: Choice): void {
  choice = c;
  lang = resolve(c);
  writeChoice(storage(), c);
  for (const fn of [...listeners]) fn();
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Für Code außerhalb von Komponenten. */
export function t(key: Key, params?: Params): string {
  return translate(getLang(), key, params);
}

export function intlLocale(): string {
  return getLang();
}
