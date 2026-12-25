import { clearAll } from "./dockerJobsStore";
import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HostScreen } from "./HostScreen";
import { HostsScreen } from "./HostsScreen";
import { LanguageProvider, useT } from "./LanguageContext";
import { Login } from "./Login";
import { Profile } from "./Profile";
import { Settings } from "./Settings";
import { Shell } from "./Shell";
import { TerminalScreen } from "./TerminalScreen";
import { useRoute } from "./router";
import { HostsProvider } from "./useHosts";
import { SessionsProvider } from "./useSessions";
import { guardSheetHistory } from "./useSheetHistory";
import "./styles.css";

type Auth = "laden" | "abgemeldet" | { username: string };

function Home({ username, onLogout, onRenamed }: { username: string; onLogout: () => void; onRenamed: (name: string) => void }) {
  const route = useRoute();
  // Zuletzt geöffnetes Terminal: Der Eintrag „Terminal“ in der Navigation führt dorthin zurück.
  const [lastTerminal, setLastTerminal] = useState<number | null>(null);

  useEffect(() => {
    if (route.name === "terminal" && route.id !== null) setLastTerminal(route.id);
  }, [route]);

  // false: keine Verbindung. Dann gilt die Sitzung auf dem Server weiter (das Cookie lässt sich nur dort löschen), also
  // bleibt die Person angemeldet und bekommt eine Meldung.
  async function logout(): Promise<boolean> {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      return false;
    }
    window.location.hash = "";
    onLogout();
    return true;
  }

  let screen;
  switch (route.name) {
    case "terminal":
      screen = <TerminalScreen id={route.id} onUnauthorized={onLogout} />;
      break;
    case "einstellungen":
      screen = <Settings onUnauthorized={onLogout} />;
      break;
    case "profil":
      screen = <Profile username={username} onLogout={logout} onUnauthorized={onLogout} onRenamed={onRenamed} />;
      break;
    case "host":
      screen = <HostScreen id={route.id} tab={route.tab} onUnauthorized={onLogout} />;
      break;
    default:
      screen = <HostsScreen add={route.name === "hosts" && route.add === true} onUnauthorized={onLogout} />;
  }

  return (
    <SessionsProvider onUnauthorized={onLogout}>
      <HostsProvider onUnauthorized={onLogout}>
        <Shell route={route} username={username} lastTerminal={lastTerminal}>
          {screen}
        </Shell>
      </HostsProvider>
    </SessionsProvider>
  );
}

function App() {
  const t = useT();
  const [auth, setAuth] = useState<Auth>("laden");

  useEffect(() => {
    fetch("/api/auth/me")
      .then(async (r) => (r.ok ? setAuth((await r.json()) as { username: string }) : setAuth("abgemeldet")))
      .catch(() => setAuth("abgemeldet"));
  }, []);

  if (auth === "laden") return <p className="boot muted">{t("boot.loading")}</p>;
  if (auth === "abgemeldet") return <Login onLogin={(username) => setAuth({ username })} />;
  return <Home username={auth.username} onLogout={() => {
    // Der eine Ort, an dem der angemeldete Zustand endet (Abmelden und 401): Einmal-Passwörter und Aufträge verwerfen.
    clearAll();
    setAuth("abgemeldet");
  }} onRenamed={(username) => setAuth({ username })} />;
}

guardSheetHistory();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
);
