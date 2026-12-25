import { useState } from "react";
import { usePasswordLogin } from "./authConfig";
import { useT } from "./LanguageContext";
import { LanguageSwitch } from "./LanguageSwitch";
import { Passkeys } from "./Passkeys";
import { PasswordForm } from "./PasswordForm";
import { ProfileName } from "./ProfileName";
import { Ico } from "./BtnIcon";

// Profil: gehört zur angemeldeten Person, nicht zu einem Host.
export function Profile({
  username,
  onLogout,
  onUnauthorized,
  onRenamed,
}: {
  username: string;
  onLogout: () => Promise<boolean>;
  onUnauthorized: () => void;
  onRenamed: (name: string) => void;
}) {
  const t = useT();
  const passwordLogin = usePasswordLogin();
  const [logoutError, setLogoutError] = useState("");
  async function logout() {
    setLogoutError("");
    if (!(await onLogout())) setLogoutError(t("app.noConnection"));
  }
  return (
    <>
      <header className="page-head">
        <h1 className="page-title">{t("profile.title")}</h1>
      </header>
      <div className="settings-grid">
        <section className="card glass" aria-label={t("profile.account")}>
          <h2>{t("profile.account")}</h2>
          <p>{t("profile.signedInAs", { username })}</p>
          <ProfileName username={username} onRenamed={onRenamed} onUnauthorized={onUnauthorized} />
          <button className="btn btn-danger" onClick={() => void logout()}>
            <Ico name="logout" />{t("profile.logout")}
          </button>
          {logoutError && <p className="form-error" role="alert">{logoutError}</p>}
        </section>
        <section className="card glass" aria-label={t("lang.label")}>
          <h2>{t("lang.label")}</h2>
          <LanguageSwitch />
        </section>
        {passwordLogin === false ? (
          <section className="card glass" aria-label={t("profile.password")}>
            <h2>{t("profile.password")}</h2>
            <p>{t("profile.passwordOff")}</p>
            <p className="muted small">
              {t("profile.passwordFallback")} <code>npm run login-mode -w server -- password</code>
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
