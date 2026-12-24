import { en } from "./locales/en";
import { t, type Key, type Params } from "./i18n";

export type ErrorBody = { error?: unknown; code?: unknown; params?: Params };
export type ErrorInfo = { code: string | undefined; text: string };

function isKnown(key: string): key is Key {
  return key in en;
}

/** Bekannter Code → übersetzter Text, sonst der englische `error`-Text, sonst „Error {status}“. */
export function describeError(status: number, body: ErrorBody | undefined): ErrorInfo {
  const code = typeof body?.code === "string" ? body.code : undefined;
  if (code !== undefined) {
    const key = "err." + code;
    const params = body?.params && typeof body.params === "object" && !Array.isArray(body.params) ? body.params : undefined;
    // Mit `params.reason` zuerst der Text zum Grund (z. B. err.docker.notUsable.dockerPermission), sonst der allgemeine.
    const reasonKey = typeof params?.reason === "string" ? `${key}.${params.reason}` : undefined;
    if (reasonKey !== undefined && isKnown(reasonKey)) return { code, text: t(reasonKey, params) };
    if (isKnown(key)) return { code, text: t(key, params) };
  }
  const message = body?.error;
  return { code, text: typeof message === "string" && message !== "" ? message : t("err.unknown", { status }) };
}

export async function readError(res: Response): Promise<ErrorInfo> {
  let body: ErrorBody | undefined;
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as ErrorBody;
  } catch {
    // Kein JSON (z. B. Proxy-Fehlerseite): nur der Status zählt.
  }
  return describeError(res.status, body);
}

/** Übersetzter Text zu einem Code der Form `bereich.name`; unbekannt oder ohne Code: der mitgelieferte englische Text. */
export function codeText(code: string | undefined, fallback: string): string {
  const key = "err." + code;
  return code !== undefined && isKnown(key) ? t(key) : fallback;
}

/** Hinweis der Host-Prüfung: bekannter hintCode → übersetzter Text, sonst der englische hint, sonst nichts. */
export function hintText(hintCode: string | undefined, hint: string | undefined): string | undefined {
  const key = "host.hint." + hintCode;
  if (hintCode !== undefined && isKnown(key)) return t(key);
  return hint;
}
