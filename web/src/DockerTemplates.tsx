import { useEffect, useRef, useState, type FormEvent } from "react";
import { usePasswordLogin } from "./authConfig";
import { useT } from "./LanguageContext";
import { Ico } from "./BtnIcon";
import { loadTemplates, resetTemplates, saveTemplates } from "./dockerApi";
import {
  emptyTemplate,
  ENV_MAX,
  fromTemplate,
  PORTS_MAX,
  removePort,
  slugify,
  TEMPLATES_MAX,
  toPayload,
  validateDraft,
  validateList,
  type TemplateDraft,
} from "./dockerTemplateEdit";

// Docker-Vorlagen pflegen (Einstellungen): Liste, je Vorlage ein Formular mit allen Feldern. Gespeichert wird die ganze
// Liste (Bestätigung per Passkey bzw. Passwort vor dem Speichern und Zurücksetzen).
export function DockerTemplates({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useT();
  const [saved, setSaved] = useState<TemplateDraft[] | null>(null);
  const [draft, setDraft] = useState<TemplateDraft[]>([]);
  const [defaults, setDefaults] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [msg, setMsg] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  // Mit Passwort-Anmeldung wird das Passwort vor dem Speichern und Zurücksetzen abgefragt (sonst per Passkey bestätigt).
  const passwordLogin = usePasswordLogin();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const answer = useRef<((p: string | undefined) => void) | null>(null);
  // Beim Verlassen der Seite ein offenes Passwort-Versprechen auflösen, sonst bliebe der Aufruf hängen.
  useEffect(() => () => answer.current?.(undefined), []);

  useEffect(() => {
    let alive = true;
    void loadTemplates(t("settings.docker.loadFailed")).then((r) => {
      if (!alive) return;
      if (r.ok) {
        const list = r.templates.map(fromTemplate);
        setSaved(list);
        setDraft(list);
        setDefaults(r.defaults);
      } else {
        setMsg(r.message);
        setIsError(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [t]);

  const changed = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);
  const listError = validateList(draft);
  // Welcher Bestätigungsweg gilt, steht erst nach der Antwort von /api/auth/config fest.
  const authKnown = () => {
    if (passwordLogin !== null) return true;
    setIsError(true);
    setMsg(t("settings.docker.waitConfig"));
    return false;
  };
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
  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    if (password !== "") finishAsking(password);
  };
  const hooks = {
    onUnauthorized,
    setMsg: (m: string) => {
      setIsError(true);
      setMsg(m);
    },
    ...(passwordLogin === false ? {} : { askPassword }),
  };

  const update = (i: number, next: TemplateDraft) => setDraft(draft.map((d, k) => (k === i ? next : d)));

  function apply(list: TemplateDraft[], isDefaults: boolean, message: string) {
    setSaved(list);
    setDraft(list);
    setDefaults(isDefaults);
    setOpen(null);
    setConfirmReset(false);
    setIsError(false);
    setMsg(message);
  }

  async function save() {
    if (!authKnown()) return;
    setBusy(true);
    setMsg("");
    const r = await saveTemplates(toPayload(draft), t("settings.docker.saveFailed"), hooks);
    setBusy(false);
    if (r.ok) apply(r.templates.map(fromTemplate), r.defaults, t("settings.docker.saved"));
    else if (!r.cancelled) {
      setIsError(true);
      setMsg(r.message);
    }
  }

  async function reset() {
    if (!authKnown()) return;
    setBusy(true);
    setMsg("");
    const r = await resetTemplates(t("settings.docker.resetFailed"), hooks);
    setBusy(false);
    if (r.ok) apply(r.templates.map(fromTemplate), r.defaults, t("settings.docker.resetDone"));
    else {
      setConfirmReset(false);
      if (!r.cancelled) {
        setIsError(true);
        setMsg(r.message);
      }
    }
  }

  return (
    <section className="card glass" aria-label={t("settings.docker.title")}>
      <h2>{t("settings.docker.title")}</h2>
      <p className="muted">{t("settings.docker.intro")}</p>
      {saved === null && !msg && <p className="muted">{t("settings.docker.loading")}</p>}
      {saved !== null && (
        <div className="docker-list">
          <div className="clip-actions">
            <button className="btn btn-primary" disabled={busy || !changed || listError !== undefined} onClick={() => void save()}>
              <Ico name="check" />{t("settings.docker.save")}
            </button>
            <button className="btn btn-ghost" disabled={busy || !changed} onClick={() => { setDraft(saved); setOpen(null); setMsg(""); }}>
              <Ico name="undo" />{t("settings.docker.discard")}
            </button>
          </div>
          {changed && listError && <p className="muted small">{t("settings.docker.cannotSave", { error: t(listError) })}</p>}
          {defaults && !changed && <p className="muted small">{t("settings.docker.defaultsHint")}</p>}
          {draft.length === 0 && <p className="muted">{t("settings.docker.empty")}</p>}
          {draft.map((d, i) => (
            <TemplateRow
              key={i}
              d={d}
              all={draft}
              isOpen={open === i}
              onToggle={() => setOpen(open === i ? null : i)}
              onChange={(next) => update(i, next)}
              onRemove={() => { setDraft(draft.filter((_, k) => k !== i)); setOpen(null); }}
            />
          ))}
          <div className="clip-actions">
            <button
              className="btn"
              disabled={busy || draft.length >= TEMPLATES_MAX}
              onClick={() => {
                setDraft([...draft, emptyTemplate()]);
                setOpen(draft.length);
              }}
            >
              <Ico name="plus" />{t("settings.docker.add")}
            </button>
            {!confirmReset && (
              <button className="btn btn-ghost" disabled={busy} onClick={() => setConfirmReset(true)}>
                <Ico name="restart" />{t("settings.docker.reset")}
              </button>
            )}
          </div>
          {asking && (
            <form className="docker-confirm" onSubmit={submitPassword}>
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
                  <Ico name="check" />{t("settings.docker.confirm")}
                </button>
                <button className="btn" type="button" onClick={() => finishAsking(undefined)}>
                  {t("settings.docker.cancel")}
                </button>
              </div>
            </form>
          )}
          {confirmReset && (
            <div className="docker-confirm" role="group" aria-label={t("settings.docker.reset")}>
              <p>{t("settings.docker.resetConfirm")}</p>
              <div className="clip-actions">
                <button className="btn btn-danger" disabled={busy} onClick={() => void reset()}>
                  <Ico name="restart" />{t("settings.docker.resetYes")}
                </button>
                <button className="btn" disabled={busy} onClick={() => setConfirmReset(false)}>
                  {t("settings.docker.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {msg && <p role={isError ? "alert" : "status"} className={isError ? "form-error" : "muted"}>{msg}</p>}
    </section>
  );
}

function TemplateRow(props: {
  d: TemplateDraft;
  all: TemplateDraft[];
  isOpen: boolean;
  onToggle: () => void;
  onChange: (d: TemplateDraft) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { d, all, isOpen, onToggle, onChange, onRemove } = props;
  const error = validateDraft(d, all);
  const source = d.kind === "image" ? t("settings.docker.sourceImage", { image: d.image.trim() || "…" }) : t("settings.docker.sourceDockerfile");
  const extra = d.extraOptions.trim() !== "";
  const exposed = d.ports.some((p) => p.bind === "all");
  const set = (patch: Partial<TemplateDraft>) => onChange({ ...d, ...patch });

  // Solange id und Container-Name noch dem Vorschlag aus dem Titel entsprechen, ziehen sie beim Tippen mit.
  const setTitle = (title: string) => {
    const before = slugify(d.title);
    set({
      title,
      ...(d.id === before ? { id: slugify(title) } : {}),
      ...(d.containerName === before ? { containerName: slugify(title) } : {}),
    });
  };

  return (
    <div className="docker-tpl">
      <div className="docker-row">
        <div className="docker-row-main">
          <strong>{d.title.trim() || t("settings.docker.newTitle")}</strong>
          <small className="muted">{source}</small>
          <span className="docker-hints">
            {extra && <span className="chip bad">{t("settings.docker.hintExtra")}</span>}
            {exposed && <span className="chip bad">{t("settings.docker.hintExposed")}</span>}
          </span>
          {error && !isOpen && <small className="form-error">{t(error)}</small>}
        </div>
        <button className="btn" aria-expanded={isOpen} onClick={onToggle}>
          {isOpen ? t("settings.docker.close") : t("settings.docker.edit")}
        </button>
      </div>
      {isOpen && (
        <div className="docker-form">
          <label className="field">
            {t("settings.docker.fTitle")}
            <input type="text" value={d.title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            {t("settings.docker.fId")}
            <input type="text" value={d.id} maxLength={32} spellCheck={false} autoCapitalize="off" onChange={(e) => set({ id: e.target.value })} />
            <small className="muted">{t("settings.docker.fIdHint")}</small>
          </label>
          <label className="field">
            {t("settings.docker.fContainerName")}
            <input type="text" value={d.containerName} maxLength={63} spellCheck={false} autoCapitalize="off" onChange={(e) => set({ containerName: e.target.value })} />
          </label>
          <label className="field">
            {t("settings.docker.fSource")}
            <select className="input" value={d.kind} onChange={(e) => set({ kind: e.target.value === "dockerfile" ? "dockerfile" : "image" })}>
              <option value="image">{t("settings.docker.sourceImageOpt")}</option>
              <option value="dockerfile">{t("settings.docker.sourceDockerfileOpt")}</option>
            </select>
          </label>
          {d.kind === "image" ? (
            <label className="field">
              {t("settings.docker.fImage")}
              <input type="text" value={d.image} maxLength={200} spellCheck={false} autoCapitalize="off" onChange={(e) => set({ image: e.target.value })} />
            </label>
          ) : (
            <label className="field">
              {t("settings.docker.fDockerfile")}
              <textarea
                className="input docker-dockerfile"
                value={d.dockerfile}
                rows={10}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => set({ dockerfile: e.target.value })}
              />
            </label>
          )}

          <fieldset className="docker-group">
            <legend>{t("settings.docker.ports")}</legend>
            {d.ports.length === 0 && <p className="muted small">{t("settings.docker.portsNone")}</p>}
            {d.ports.map((p, k) => (
              <div className="docker-port" key={k}>
                <label className="field">
                  {t("settings.docker.portContainer")}
                  <input
                    type="text"
                    inputMode="numeric"
                    value={p.containerPort}
                    maxLength={5}
                    onChange={(e) => set({ ports: d.ports.map((x, j) => (j === k ? { ...x, containerPort: e.target.value } : x)) })}
                  />
                </label>
                <label className="field">
                  {t("settings.docker.portLabel")}
                  <input type="text" value={p.label} maxLength={40} onChange={(e) => set({ ports: d.ports.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} />
                </label>
                <label className="field">
                  {t("settings.docker.portBind")}
                  <select
                    className="input"
                    value={p.bind}
                    onChange={(e) => set({ ports: d.ports.map((x, j) => (j === k ? { ...x, bind: e.target.value === "all" ? "all" : "local" } : x)) })}
                  >
                    <option value="local">{t("settings.docker.bindLocal")}</option>
                    <option value="all">{t("settings.docker.bindAll")}</option>
                  </select>
                </label>
                <button className="btn btn-danger" aria-label={t("settings.docker.removePort")} title={t("settings.docker.removePort")} onClick={() => onChange(removePort(d, k))}>
                  <Ico name="trash" />
                </button>
              </div>
            ))}
            <button className="btn" disabled={d.ports.length >= PORTS_MAX} onClick={() => set({ ports: [...d.ports, { containerPort: "", label: "", bind: "local" }] })}>
              <Ico name="plus" />{t("settings.docker.addPort")}
            </button>
          </fieldset>

          <fieldset className="docker-group">
            <legend>{t("settings.docker.env")}</legend>
            {d.env.map((e, k) => (
              <div className="docker-env" key={k}>
                <label className="field">
                  {t("settings.docker.envName")}
                  <input type="text" value={e.name} spellCheck={false} autoCapitalize="off" onChange={(ev) => set({ env: d.env.map((x, j) => (j === k ? { ...x, name: ev.target.value } : x)) })} />
                </label>
                <label className="field">
                  {t("settings.docker.envValue")}
                  <input type="text" value={e.value} spellCheck={false} autoCapitalize="off" onChange={(ev) => set({ env: d.env.map((x, j) => (j === k ? { ...x, value: ev.target.value } : x)) })} />
                </label>
                <button className="btn btn-danger" aria-label={t("settings.docker.removeEnv")} title={t("settings.docker.removeEnv")} onClick={() => set({ env: d.env.filter((_, j) => j !== k) })}>
                  <Ico name="trash" />
                </button>
              </div>
            ))}
            <button className="btn" disabled={d.env.length >= ENV_MAX} onClick={() => set({ env: [...d.env, { name: "", value: "" }] })}>
              <Ico name="plus" />{t("settings.docker.addEnv")}
            </button>
            <p className="muted small">{t("settings.docker.envHint")}</p>
          </fieldset>

          <label className="field">
            {t("settings.docker.restart")}
            <select className="input" value={d.restart} onChange={(e) => set({ restart: e.target.value === "no" ? "no" : "unless-stopped" })}>
              <option value="unless-stopped">{t("settings.docker.restartAlways")}</option>
              <option value="no">{t("settings.docker.restartNo")}</option>
            </select>
          </label>

          <label className="field">
            {t("settings.docker.sshKeyUser")}
            <input type="text" value={d.sshKeyUser} maxLength={32} spellCheck={false} autoCapitalize="off" onChange={(e) => set({ sshKeyUser: e.target.value })} />
            <small className="muted">{t("settings.docker.sshKeyUserHint")}</small>
          </label>
          <label className="field">
            {t("settings.docker.passwordUser")}
            <input type="text" value={d.passwordUser} maxLength={32} spellCheck={false} autoCapitalize="off" onChange={(e) => set({ passwordUser: e.target.value })} />
            <small className="muted">{t("settings.docker.passwordUserHint")}</small>
          </label>
          <label className="field">
            {t("settings.docker.sshPort")}
            <select className="input" value={d.sshPortIndex} onChange={(e) => set({ sshPortIndex: e.target.value })}>
              <option value="">{t("settings.docker.sshPortNone")}</option>
              {d.ports.map((p, k) => (
                <option key={k} value={String(k)}>
                  {t("settings.docker.sshPortOption", { n: k + 1, port: p.containerPort || "?" })}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            {t("settings.docker.extra")}
            <input type="text" value={d.extraOptions} maxLength={1000} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => set({ extraOptions: e.target.value })} />
            <small className="docker-warn">{t("settings.docker.extraWarn")}</small>
          </label>

          {error && <p role="alert" className="form-error">{t(error)}</p>}
          <div className="clip-actions">
            <button className="btn btn-danger" onClick={onRemove}>
              <Ico name="trash" />{t("settings.docker.remove")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
