import { usePasswordLogin } from "./authConfig";
import { Passkeys } from "./Passkeys";
import { PasswordForm } from "./PasswordForm";
import { ProfileName } from "./ProfileName";

// Profil: gehört zur angemeldeten Person, nicht zu einem Host.
export function Profile({
  username,
  onLogout,
  onUnauthorized,
  onRenamed,
}: {
  username: string;
  onLogout: () => void;
  onUnauthorized: () => void;
  onRenamed: (name: string) => void;
}) {
  const passwordLogin = usePasswordLogin();
  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Profil</h1>
      </header>
      <div className="settings-grid">
        <section className="card glass" aria-label="Konto">
          <h2>Konto</h2>
          <p>Angemeldet als {username}.</p>
          <ProfileName username={username} onRenamed={onRenamed} onUnauthorized={onUnauthorized} />
          <button className="btn btn-danger" onClick={onLogout}>
            Abmelden
          </button>
        </section>
        {passwordLogin === false ? (
          <section className="card glass" aria-label="Passwort">
            <h2>Passwort</h2>
            <p>Die Anmeldung mit Passwort ist abgeschaltet, in der App geht nur noch der Passkey.</p>
            <p className="muted small">
              Als Fallback lässt sie sich auf dem Pi wieder einschalten: <code>npm run login-mode -w server -- password</code>
            </p>
          </section>
        ) : (
          passwordLogin === true && <PasswordForm onUnauthorized={onUnauthorized} />
        )}
        <Passkeys onUnauthorized={onUnauthorized} />
      </div>
    </>
  );
}
