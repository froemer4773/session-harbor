import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { usePasswordLogin } from "./authConfig";
import { Ico } from "./BtnIcon";
import type { ReauthHooks } from "./dockerApi";
import { useT } from "./LanguageContext";

// Bestätigung vor heiklen Docker-Aktionen: Mit Passwort-Anmeldung fragt ein kleines Formular nach dem Passwort,
// sonst bestätigt das Gerät per Passkey. Gemeinsam für die Vorlagen (Einstellungen) und den Reiter „Docker“.
export function useReauthPrompt(onUnauthorized: () => void, setMsg: (m: string) => void): { hooks: ReauthHooks; prompt: ReactNode; known: boolean } {
  const t = useT();
  const passwordLogin = usePasswordLogin();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const answer = useRef<((p: string | undefined) => void) | null>(null);
  // Beim Verlassen der Seite ein offenes Passwort-Versprechen auflösen, sonst bliebe der Aufruf hängen.
  useEffect(() => () => answer.current?.(undefined), []);

  const askPassword = () =>
    new Promise<string | undefined>((resolve) => {
      answer.current = resolve;
      setPassword("");
      setAsking(true);
    });
  const finishAsking = (value: string | undefined) => {
    setAsking(false);
    setPassword("");
    answer.current?.(value);
    answer.current = null;
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== "") finishAsking(password);
  };

  const hooks: ReauthHooks = { onUnauthorized, setMsg, ...(passwordLogin === false ? {} : { askPassword }) };
  const prompt = asking ? (
    <form className="docker-confirm" onSubmit={submit}>
      <label className="field">
        {t("profileName.confirmPrompt")}
        <input
          type="password"
          autoComplete="current-password"
          autoFocus
          aria-label={t("profileName.confirmPassword")}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <div className="clip-actions">
        <button className="btn btn-primary" type="submit" disabled={password === ""}>
          <Ico name="check" />
          {t("settings.docker.confirm")}
        </button>
        <button className="btn" type="button" onClick={() => finishAsking(undefined)}>
          {t("settings.docker.cancel")}
        </button>
      </div>
    </form>
  ) : null;
  return { hooks, prompt, known: passwordLogin !== null };
}
