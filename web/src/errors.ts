import { en } from "./locales/en";
import { t, type Key, type Params } from "./i18n";

export type ErrorBody = { error?: string; code?: string; params?: Params };
export type ErrorInfo = { code: string | undefined; text: string };

function isKnown(key: string): key is Key {
  return key in en;
}

/** Bekannter Code → übersetzter Text, sonst der englische `error`-Text, sonst „Error {status}“. */
export function describeError(status: number, body: ErrorBody | undefined): ErrorInfo {
  let code = body?.code;
  // Übergang: auth.ts antwortet noch ohne Code. Task 4 stellt es um und entfernt diese Zeile.
  if (code === undefined && body?.error === "unauthorized") code = "common.unauthorized";
  if (code !== undefined) {
    const key = "err." + code;
    if (isKnown(key)) return { code, text: t(key, body?.params) };
  }
  const message = body?.error;
  return { code, text: typeof message === "string" && message !== "" ? message : t("err.unknown", { status }) };
}

export async function readError(res: Response): Promise<ErrorInfo> {
  let body: ErrorBody | undefined;
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object") body = parsed as ErrorBody;
  } catch {
    // Kein JSON (z. B. Proxy-Fehlerseite): nur der Status zählt.
  }
  return describeError(res.status, body);
}
