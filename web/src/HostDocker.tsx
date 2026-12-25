import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AddHost, type AddHostPrefill } from "./AddHost";
import { Ico } from "./BtnIcon";
import {
  deploy,
  jobStatus,
  listContainers,
  loadTemplates,
  previewDeploy,
  removeContainer,
  restartContainer,
  stopContainer,
  type DeployPreview,
  type DockerContainer,
  type DockerTemplate,
  type JobView,
} from "./dockerApi";
import { addJob, generation, jobRequests, loadJobs, nextSecret, pendingSecrets, saveJobs } from "./dockerJobsStore";
import { canManage, describePorts, sshTarget } from "./dockerView";
import { useT } from "./LanguageContext";
import { LogoTile } from "./LogoTile";
import { Sheet } from "./Sheet";
import type { HostEntry } from "./useHosts";
import { useReauthPrompt } from "./useReauthPrompt";
import { codeText } from "./errors";

// Reiter „Docker“ eines Hosts: Vorlage deployen, von SessionHarbor angelegte Container verwalten, fremde nur anzeigen.
// Alles aus Docker (Namen, Images, Status) wird nur als Text ausgegeben, nie als HTML.

const LIST_MS = 5000;
const JOB_MS = 2000;
const LINES_SHOWN = 20;

interface JobRef {
  jobId: string;
  templateId: string;
}

export function HostDocker({ host, onUnauthorized }: { host: HostEntry; onUnauthorized: () => void }) {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const hostId = host.id;

  const [templates, setTemplates] = useState<DockerTemplate[] | null>(null);
  const [containers, setContainers] = useState<DockerContainer[] | null>(null);
  const [listError, setListError] = useState("");
  const [pick, setPick] = useState("");
  const [deploying, setDeploying] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobRef[]>(() => loadJobs(hostId));
  // Einmal-Passwörter liegen im Modulspeicher (auch wenn der Reiter inzwischen verlassen wurde); gezeigt wird je Host eines nach dem anderen.
  const queue = useSyncExternalStore(pendingSecrets.subscribe, pendingSecrets.snapshot);
  const secret = nextSecret(queue, hostId);
  const [removing, setRemoving] = useState<DockerContainer | null>(null);
  const [busyIds, setBusyIds] = useState<string[]>([]);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState<AddHostPrefill | null>(null);
  const [note, setNote] = useState("");
  const [dialogMsg, setDialogMsg] = useState("");
  const reauth = useReauthPrompt(onUnauthorized, setDialogMsg);

  useEffect(() => {
    saveJobs(hostId, jobs);
  }, [hostId, jobs]);

  // Vorlagen einmal laden (für Auswahl, Titel und SSH-Angaben).
  useEffect(() => {
    let alive = true;
    void loadTemplates(tRef.current("hostDocker.templatesFailed")).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setTemplates(r.templates);
        setPick((p) => p || r.templates[0]?.id || "");
      } else if (r.cancelled) onUnauthorized();
      else setListError(r.message);
    });
    return () => {
      alive = false;
    };
  }, [onUnauthorized]);

  // Liste alle 5 s, nur bei sichtbarem Tab; die Komponente gibt es nur bei offenem Reiter. Bei einem Fehler bleibt die letzte Liste stehen.
  const inflight = useRef(false);
  const again = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const reload = useCallback(async () => {
    // Läuft gerade der Abruf, wird nach seinem Ende sofort noch einmal geladen (z. B. nach einer Aktion).
    if (inflight.current) {
      again.current = true;
      return;
    }
    inflight.current = true;
    try {
      const r = await listContainers(hostId, tRef.current("hostDocker.loadFailed"));
      if (r.ok) {
        setContainers(r.containers);
        setListError("");
      } else if (r.cancelled) onUnauthorized();
      else setListError(r.message);
    } finally {
      inflight.current = false;
      if (again.current && mounted.current) {
        again.current = false;
        void reload();
      }
    }
  }, [hostId, onUnauthorized]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, LIST_MS);
    const onVisible = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  const templateOf = (c: DockerContainer) => templates?.find((x) => x.id === c.templateId);
  const titleOf = (id: string) => templates?.find((x) => x.id === id)?.title ?? id;

  async function act(c: DockerContainer, run: () => ReturnType<typeof stopContainer>) {
    setBusyIds((ids) => [...ids, c.id]);
    setRowErrors((e) => ({ ...e, [c.id]: "" }));
    const r = await run();
    setBusyIds((ids) => ids.filter((x) => x !== c.id));
    if (!r.ok) {
      if (r.cancelled) onUnauthorized();
      else setRowErrors((e) => ({ ...e, [c.id]: r.code === "docker.notManaged" ? t("hostDocker.notManagedByApp") : r.message }));
    }
    await reload();
  }

  const finishJob = (jobId: string) => {
    setJobs((list) => list.filter((j) => j.jobId !== jobId));
    void reload();
  };

  const foreignHint = t("hostDocker.foreign");
  const list = containers ?? [];

  return (
    <>
      <section className="card glass" aria-label={t("hostDocker.deployTitle")}>
        <h2>{t("hostDocker.deployTitle")}</h2>
        {templates === null && !listError && <p className="muted">{t("hostDocker.loading")}</p>}
        {templates !== null && templates.length === 0 && <p className="muted">{t("hostDocker.noTemplates")}</p>}
        {templates !== null && templates.length > 0 && (
          <div className="docker-deploy-bar">
            <label className="field">
              <span>{t("hostDocker.template")}</span>
              <select value={pick} onChange={(e) => setPick(e.target.value)}>
                {templates.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn btn-primary"
              disabled={!pick}
              onClick={() => {
                setDialogMsg("");
                setDeploying(pick);
              }}
            >
              <Ico name="play" />
              {t("hostDocker.deploy")}
            </button>
          </div>
        )}
        {jobs.length > 0 && (
          <ul className="session-list docker-jobs">
            {jobs.map((j) => (
              <JobRow
                key={j.jobId}
                hostId={hostId}
                job={j}
                title={titleOf(j.templateId)}
                onUnauthorized={onUnauthorized}
                onGone={(message) => {
                  setNote(message);
                  finishJob(j.jobId);
                }}
                onFinished={() => void reload()}
                onDismiss={() => finishJob(j.jobId)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="card glass" aria-label={t("hostDocker.containers")}>
        <h2>{t("hostDocker.containers")}</h2>
        {listError && (
          <p className="docker-hint" role="alert">
            {listError}
          </p>
        )}
        {note && <p className="muted small">{note}</p>}
        {containers === null && !listError && <p className="muted">{t("hostDocker.loading")}</p>}
        {containers !== null && list.length === 0 && <p className="muted">{t("hostDocker.empty")}</p>}
        {list.length > 0 && (
          <ul className="session-list">
            {list.map((c) => {
              const managed = canManage(c);
              const tpl = templateOf(c);
              const running = c.state === "running";
              const busy = busyIds.includes(c.id);
              const ports = describePorts(c);
              const target = managed && tpl?.sshKeyUser ? sshTarget(c, tpl, host.kind === "ssh" ? host.address : undefined) : undefined;
              return (
                <li key={c.id} className={"session-row docker-row-item" + (running ? "" : " is-stopped")}>
                  <div className="session-main">
                    {managed && <LogoTile size={22} />}
                    <div className="session-info">
                      <div className="session-name">{c.name}</div>
                      <div className="session-meta">
                        {c.image}
                        {c.status && ` · ${c.status}`}
                        {ports && ` · ${ports}`}
                      </div>
                      {managed && c.templateId && <div className="session-meta">{t("hostDocker.fromTemplate", { template: titleOf(c.templateId) })}</div>}
                      {!managed && <div className="session-meta">{foreignHint}</div>}
                    </div>
                    <span className={"status " + (running ? "on" : "off")}>{running ? t("hostDocker.running") : t("hostDocker.stopped")}</span>
                  </div>
                  {managed && (
                    <div className="session-actions">
                      {running && (
                        <button className="btn" disabled={busy} onClick={() => void act(c, () => stopContainer(hostId, c.id, t("hostDocker.actionFailed")))}>
                          <Ico name="stop" />
                          {t("hostDocker.stop")}
                        </button>
                      )}
                      <button className="btn" disabled={busy} onClick={() => void act(c, () => restartContainer(hostId, c.id, t("hostDocker.actionFailed")))}>
                        <Ico name="restart" />
                        {t("hostDocker.restart")}
                      </button>
                      {target && (
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => setAdding({ name: c.name, address: target.address, port: target.port, username: tpl?.sshKeyUser })}
                        >
                          <Ico name="plus" />
                          {t("hostDocker.addAsHost")}
                        </button>
                      )}
                      <button
                        className="btn btn-danger"
                        disabled={busy}
                        onClick={() => {
                          setDialogMsg("");
                          setRemoving(c);
                        }}
                      >
                        <Ico name="trash" />
                        {t("hostDocker.remove")}
                      </button>
                    </div>
                  )}
                  {rowErrors[c.id] && (
                    <p className="docker-hint" role="alert">
                      {rowErrors[c.id]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {deploying !== null && (
        <DeployDialog
          hostId={hostId}
          template={templates?.find((x) => x.id === deploying)}
          msg={dialogMsg}
          setMsg={setDialogMsg}
          prompt={reauth.prompt}
          hooks={reauth.hooks}
          known={reauth.known}
          onUnauthorized={onUnauthorized}
          onCancel={() => {
            reauth.cancel();
            setDeploying(null);
          }}
          onStarted={(jobId) => {
            const templateId = deploying;
            setDeploying(null);
            setJobs((list) => [...list, { jobId, templateId }]);
          }}
        />
      )}

      {removing && (
        <RemoveDialog
          container={removing}
          msg={dialogMsg}
          prompt={reauth.prompt}
          known={reauth.known}
          onCancel={() => {
            reauth.cancel();
            setRemoving(null);
          }}
          onRemove={async (withImage) => {
            setDialogMsg("");
            const r = await removeContainer(hostId, removing.id, withImage, t("hostDocker.removeFailed"), reauth.hooks);
            if (r.ok) {
              setRemoving(null);
              setNote(withImage && r.imageKept ? t("hostDocker.imageKept") : "");
              await reload();
            } else if (!r.cancelled) setDialogMsg(r.code === "docker.notManaged" ? t("hostDocker.notManagedByApp") : r.message);
          }}
        />
      )}

      {secret && <SecretDialog key={secret.jobId} secret={secret} onClose={() => pendingSecrets.remove(secret)} />}

      {adding && (
        <Sheet label={t("hostDocker.addAsHost")} className="docker-add-sheet">
          <AddHost prefill={adding} onClose={() => setAdding(null)} onUnauthorized={onUnauthorized} />
        </Sheet>
      )}
    </>
  );
}

function DeployDialog({
  hostId,
  template,
  msg,
  setMsg,
  prompt,
  hooks,
  known,
  onUnauthorized,
  onCancel,
  onStarted,
}: {
  hostId: string;
  template: DockerTemplate | undefined;
  msg: string;
  setMsg: (m: string) => void;
  prompt: ReactNode;
  hooks: ReturnType<typeof useReauthPrompt>["hooks"];
  known: boolean;
  onUnauthorized: () => void;
  onCancel: () => void;
  onStarted: (jobId: string) => void;
}) {
  const t = useT();
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!template) return;
    let alive = true;
    void previewDeploy(hostId, template.id, t("hostDocker.previewFailed")).then((r) => {
      if (!alive) return;
      if (r.ok) setPreview(r);
      else if (r.cancelled) onUnauthorized();
      else setMsg(r.message);
    });
    return () => {
      alive = false;
    };
    // Die Vorschau gilt für diese Vorlage auf diesem Host; Sprachwechsel lädt sie nicht neu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, template?.id]);

  async function confirm() {
    if (!template) return;
    if (!known) return setMsg(t("settings.docker.waitConfig"));
    setBusy(true);
    setMsg("");
    const startedAt = generation();
    const r = await deploy(hostId, template.id, t("hostDocker.deployFailed"), hooks);
    setBusy(false);
    if (r.ok) {
      // Sofort in den Speicher, nicht erst über den Zustand: Wer den Reiter während der Anfrage verlässt, verliert die ID sonst.
      // Nach Abmelden/401 (andere Generation) wird nichts mehr eingetragen.
      if (generation() !== startedAt) return;
      addJob(hostId, { jobId: r.jobId, templateId: template.id });
      onStarted(r.jobId);
    }
    else if (!r.cancelled) setMsg(r.message);
  }

  const title = template?.title ?? "";
  return (
    <Sheet label={t("hostDocker.deployDialog", { title })} className="docker-sheet">
      <h3>{t("hostDocker.deployDialog", { title })}</h3>
      {!preview && !msg && <p className="muted">{t("hostDocker.loading")}</p>}
      {preview && (
        <>
          <p className="muted small">{t("hostDocker.commandIntro")}</p>
          <pre className="docker-cmd">{preview.command}</pre>
          {preview.dangerous && (
            <p className="docker-warn" role="alert">
              {t("hostDocker.dangerous")}
            </p>
          )}
          {preview.exposed && <p className="docker-note">{t("hostDocker.exposed")}</p>}
          {template?.passwordUser && <p className="docker-note">{t("hostDocker.passwordUser", { user: template.passwordUser })}</p>}
        </>
      )}
      {prompt}
      {msg && (
        <p className="docker-hint" role="alert">
          {msg}
        </p>
      )}
      <div className="clip-actions">
        <button className="btn btn-primary" disabled={!preview || busy} onClick={() => void confirm()}>
          <Ico name="check" />
          {t("hostDocker.deployConfirm")}
        </button>
        <button className="btn" onClick={onCancel}>
          {t("settings.docker.cancel")}
        </button>
      </div>
    </Sheet>
  );
}

function RemoveDialog({
  container,
  msg,
  prompt,
  known,
  onCancel,
  onRemove,
}: {
  container: DockerContainer;
  msg: string;
  prompt: ReactNode;
  known: boolean;
  onCancel: () => void;
  onRemove: (withImage: boolean) => Promise<void>;
}) {
  const t = useT();
  const [withImage, setWithImage] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet label={t("hostDocker.removeTitle", { name: container.name })} className="docker-sheet">
      <h3>{t("hostDocker.removeTitle", { name: container.name })}</h3>
      <p className="muted">{t("hostDocker.removeText")}</p>
      <label className="docker-check">
        <input type="checkbox" checked={withImage} onChange={(e) => setWithImage(e.target.checked)} />
        <span>{t("hostDocker.withImage")}</span>
      </label>
      {prompt}
      {msg && (
        <p className="docker-hint" role="alert">
          {msg}
        </p>
      )}
      <div className="clip-actions">
        <button
          className="btn btn-danger"
          disabled={busy || !known}
          onClick={() => {
            setBusy(true);
            void onRemove(withImage).finally(() => setBusy(false));
          }}
        >
          <Ico name="trash" />
          {t("hostDocker.removeConfirm")}
        </button>
        <button className="btn" onClick={onCancel}>
          {t("settings.docker.cancel")}
        </button>
      </div>
    </Sheet>
  );
}

function SecretDialog({ secret, onClose }: { secret: { user: string; password: string }; onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret.password);
      setNote(t("clipboard.copied"));
    } catch {
      setNote(t("clipboard.copyManual"));
    }
  }
  return (
    <Sheet label={t("hostDocker.secretTitle")} className="docker-sheet">
      <h3>{t("hostDocker.secretTitle")}</h3>
      <p className="docker-note">{t("hostDocker.secretOnce")}</p>
      <dl className="docker-secret">
        <dt>{t("hostDocker.secretUser")}</dt>
        <dd>
          <code>{secret.user}</code>
        </dd>
        <dt>{t("hostDocker.secretPassword")}</dt>
        <dd>
          <code>{secret.password}</code>
        </dd>
      </dl>
      {note && <p className="muted small">{note}</p>}
      <div className="clip-actions">
        <button className="btn btn-primary" onClick={() => void copy()}>
          <Ico name="copy" />
          {t("hostDocker.copy")}
        </button>
        <button className="btn" onClick={onClose}>
          {t("hostDocker.secretClose")}
        </button>
      </div>
    </Sheet>
  );
}

const STATE_KEY = {
  building: "hostDocker.job.building",
  starting: "hostDocker.job.starting",
  configuring: "hostDocker.job.configuring",
  done: "hostDocker.job.done",
  error: "hostDocker.job.error",
} as const;

// Eine Auftragszeile: fragt den Stand alle 2 s ab, bis er fertig ist oder fehlschlägt.
function JobRow({
  hostId,
  job,
  title,
  onUnauthorized,
  onGone,
  onFinished,
  onDismiss,
}: {
  hostId: string;
  job: JobRef;
  title: string;
  onUnauthorized: () => void;
  onGone: (message: string) => void;
  onFinished: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [view, setView] = useState<JobView | null>(null);
  const [fail, setFail] = useState("");
  const latest = useRef({ onUnauthorized, onGone, onFinished });
  latest.current = { onUnauthorized, onGone, onFinished };
  const failedText = useRef(t("hostDocker.jobFailed"));
  failedText.current = t("hostDocker.jobFailed");

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      // Nie zwei Abfragen für denselben Auftrag gleichzeitig: erst eine noch laufende alte Anfrage abwarten.
      await jobRequests.get(job.jobId);
      if (!alive) return;
      const startedAt = generation();
      const request = jobStatus(hostId, job.jobId, failedText.current);
      jobRequests.set(job.jobId, request);
      const r = await request;
      if (jobRequests.get(job.jobId) === request) jobRequests.delete(job.jobId);
      // Das Einmal-Passwort kommt nur beim ersten Abruf: es geht immer in den Modulspeicher, auch wenn der Reiter inzwischen verlassen wurde.
      if (r.ok && r.job.secret) pendingSecrets.addIf(startedAt, { hostId, jobId: job.jobId, templateId: job.templateId, user: r.job.secret.user, password: r.job.secret.password });
      if (!alive) return;
      let again = true;
      if (r.ok) {
        setView(r.job);
        setFail("");
        if (r.job.state === "done" || r.job.state === "error") {
          again = false;
          latest.current.onFinished();
        }
      } else if (r.cancelled) {
        again = false;
        latest.current.onUnauthorized();
      } else {
        setFail(r.message);
        // Auftrag unbekannt (nach 10 Minuten vergessen): nicht weiter fragen.
        if (r.code === "docker.jobNotFound") {
          again = false;
          latest.current.onGone(r.message);
        }
      }
      if (again) timer = setTimeout(() => void poll(), JOB_MS);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [hostId, job.jobId]);

  const state = view?.state ?? "building";
  const finished = state === "done" || state === "error" || (fail !== "" && view === null);
  const lines = (view?.lines ?? []).slice(-LINES_SHOWN);
  return (
    <li className="session-row docker-job">
      <div className="session-main">
        <div className="session-info">
          <div className="session-name">{title}</div>
          <div className="session-meta" role="status">
            {state === "error" ? t(STATE_KEY.error, { error: codeText(view?.code, view?.code ?? "") }) : t(STATE_KEY[state])}
          </div>
        </div>
        {finished && (
          <button className="btn btn-ghost" onClick={onDismiss}>
            <Ico name="close" />
            {t("hostDocker.dismiss")}
          </button>
        )}
      </div>
      {fail && (
        <p className="docker-hint" role="alert">
          {fail}
        </p>
      )}
      {lines.length > 0 && <pre className="docker-log">{lines.join("\n")}</pre>}
    </li>
  );
}
