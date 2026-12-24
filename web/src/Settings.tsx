import { intlLocale } from "./i18n";
import { useT } from "./LanguageContext";
import { useInstall } from "./install";
import { PaletteEditor } from "./PaletteEditor";
import { DockerTemplates } from "./DockerTemplates";
import { APP_VERSION, useServerVersion } from "./version";
import { Ico } from "./BtnIcon";

// Einstellungen der App (nicht eines Hosts, nicht der Person). Noch gibt es keine; Platz für spätere Optionen.
export function Settings({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useT();
  const server = useServerVersion();
  const { state: installState, install } = useInstall();
  const known = (c: string) => c !== "" && c !== "unknown";
  const built = APP_VERSION.builtAt ? new Date(APP_VERSION.builtAt).toLocaleString(intlLocale()) : t("settings.unknownVersion");
  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{t("settings.title")}</h1>
      </header>
      <section className="card glass" aria-label={t("settings.aria")}>
        <h2>{t("settings.app")}</h2>
        <p className="muted">
          {t("settings.intro")} <a href="#/profil">{t("settings.profileLink")}</a>.
        </p>
      </section>
      <section className="card glass" aria-label={t("settings.install.title")}>
        <h2>{t("settings.install.title")}</h2>
        {installState === "installed" ? (
          <p className="muted">{t("settings.install.done")}</p>
        ) : (
          <>
            <p className="muted">{t("settings.install.text")}</p>
            {installState === "available" ? (
              <button className="btn btn-primary install-button" onClick={() => void install()}>
                <Ico name="download" />{t("settings.install.button")}
              </button>
            ) : (
              <p className="muted small">{t("settings.install.hint")}</p>
            )}
          </>
        )}
      </section>
      <PaletteEditor />
      <DockerTemplates onUnauthorized={onUnauthorized} />
      <section className="card glass" aria-label={t("settings.about")}>
        <h2>{t("settings.about")}</h2>
        <dl className="about-list">
          <dt>{t("settings.version")}</dt>
          <dd>{APP_VERSION.version}</dd>
          <dt>{t("settings.commit")}</dt>
          <dd>{known(APP_VERSION.commit) ? APP_VERSION.commit : t("settings.unknownVersion")}</dd>
          <dt>{t("settings.built")}</dt>
          <dd>{built}</dd>
          {server && server.commit !== APP_VERSION.commit && (
            <>
              <dt>{t("settings.serverVersion")}</dt>
              <dd>
                {server.version} ({known(server.commit) ? server.commit : t("settings.unknownVersion")})
              </dd>
            </>
          )}
        </dl>
      </section>
    </>
  );
}
