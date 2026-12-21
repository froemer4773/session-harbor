// Einstellungen der App (nicht eines Hosts, nicht der Person). Noch gibt es keine; Platz für spätere Optionen.
export function Settings() {
  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Einstellungen</h1>
      </header>
      <section className="card glass" aria-label="App-Einstellungen">
        <h2>App</h2>
        <p className="muted">
          Hier liegen später Einstellungen für die ganze App. Host-Einstellungen stehen beim jeweiligen Host, Passkeys
          und Abmelden im <a href="#/profil">Profil</a>.
        </p>
      </section>
    </>
  );
}
