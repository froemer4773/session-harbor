import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createAnswerSlot } from "./answerSlot";
import { usePasswordLogin } from "./authConfig";
import { Ico } from "./BtnIcon";
import type { ReauthHooks } from "./dockerApi";
import { useT } from "./LanguageContext";

// Bestätigung vor heiklen Docker-Aktionen: Mit Passwort-Anmeldung fragt ein kleines Formular nach dem Passwort,
// sonst bestätigt das Gerät per Passkey. Gemeinsam für die Vorlagen (Einstellungen) und den Reiter „Docker“.
export function useReauthPrompt(onUnauthorized: () => void, setMsg: (m: string) => void): { hooks: ReauthHooks; prompt: ReactNode; known: boolean; cancel: () => void } {
  const t = useT();
  const passwordLogin = usePasswordLogin();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const slot = useMemo(() => createAnswerSlot<string>(), []);
  // Beim Verlassen der Seite ein offenes Passwort-Versprechen auflösen, sonst bliebe der Aufruf hängen.
  useEffect(() => () => slot.cancel(), [slot]);

  const askPassword = () => {
    const p = slot.ask();
    setPassword("");
    setAsking(true);
    return p;
  };
  const finishAsking = (value: string | undefined) => {
    setAsking(false);
    setPassword("");
    slot.resolve(value);
  };
  // Für „Abbrechen“ des umgebenden Dialogs: löst eine offene Abfrage mit „abgebrochen“ auf und schließt sie.
  const cancel = () => finishAsking(undefined);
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
  return { hooks, prompt, known: passwordLogin !== null, cancel };
}
