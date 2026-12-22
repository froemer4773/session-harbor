import { useT } from "./LanguageContext";

// Einstellungen der App (nicht eines Hosts, nicht der Person). Noch gibt es keine; Platz für spätere Optionen.
export function Settings() {
  const t = useT();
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
    </>
  );
}
