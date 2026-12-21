import { useEffect, useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { call } from "./api";
import { describeWebAuthnError } from "./Passkeys";

export type AuthConfig = { passwordLogin: boolean; setupRequired: boolean };

// Ohne Anmeldung abrufbar: ob es eine Passwort-Anmeldung gibt (im Modus „nur Passkey“ nicht) und ob noch kein Benutzer
// existiert (Ersteinrichtung). Bis die Antwort da ist, ist der Wert null.
export function useAuthConfig(): AuthConfig | null {
  const [value, setValue] = useState<AuthConfig | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/auth/config")
      .then((r): Promise<Partial<AuthConfig>> => (r.ok ? (r.json() as Promise<Partial<AuthConfig>>) : Promise.resolve({})))
      // Bei einem Fehler lieber das Passwortfeld zeigen: im Modus „passkey“ lehnt der Server es ohnehin ab.
      .catch((): Partial<AuthConfig> => ({}))
      .then((c) => alive && setValue({ passwordLogin: c.passwordLogin ?? true, setupRequired: c.setupRequired ?? false }));
    return () => {
      alive = false;
    };
  }, []);
  return value;
}

// Ob die App eine Passwort-Anmeldung anbietet. Im Modus „nur Passkey“ gibt es kein Passwortfeld und keine
// Passwort-Abfragen. Bis die Antwort da ist, steht der Wert auf null.
export function usePasswordLogin(): boolean | null {
  return useAuthConfig()?.passwordLogin ?? null;
}

export type ConfirmResult = { ok: true } | { ok: false; unauthorized?: boolean; message: string };

// Bestätigt die Person erneut per Passkey (Gerätesperre oder Fingerabdruck); gilt dann 5 Minuten.
export async function confirmWithPasskey(): Promise<ConfirmResult> {
  try {
    const optRes = await call("POST", "/api/auth/reauth/passkey/options", {});
    if (optRes.status === 401) return { ok: false, unauthorized: true, message: "Nicht angemeldet." };
    if (optRes.status === 409) return { ok: false, message: "Es ist noch kein Passkey angelegt." };
    if (!optRes.ok) return { ok: false, message: "Die Bestätigung ist gerade nicht möglich." };
    const { challengeId, options } = (await optRes.json()) as { challengeId: string; options: never };
    const response = await startAuthentication({ optionsJSON: options });
    const res = await call("POST", "/api/auth/reauth/passkey/verify", { challengeId, response });
    if (res.ok) return { ok: true };
    if (res.status === 429) return { ok: false, message: "Zu viele Versuche, bitte später erneut versuchen." };
    return { ok: false, message: "Dieser Passkey wurde nicht akzeptiert." };
  } catch (err) {
    return { ok: false, message: describeWebAuthnError(err, "Die Bestätigung hat nicht geklappt.") };
  }
}

// Im Modus „nur Passkey“ verlangt der Server vor dem Verwalten eine Passkey-Bestätigung (403 „reauth“).
// Dann einmal bestätigen lassen und die Anfrage wiederholen. undefined = Person hat abgebrochen.
export async function withReauth(send: () => Promise<Response>, onUnauthorized: () => void, setMsg: (m: string) => void) {
  let res = await send();
  if (res.status !== 403) return res;
  const c = await confirmWithPasskey();
  if (!c.ok) {
    if (c.unauthorized) onUnauthorized();
    else setMsg(c.message);
    return undefined;
  }
  res = await send();
  return res;
}
