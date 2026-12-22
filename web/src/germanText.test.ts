import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Entfernt //- und /* */-Kommentare, lässt Zeichenketten unberührt (auch "http://…" und "/api/*").
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i] as string;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (c === '"' || c === "'" || c === "`") {
      // Anführungszeichen und Backtick: bis zum schließenden Zeichen. Ein Apostroph im JSX-Text
      // (englisch) endet am Zeilenende, damit die Prüfung nicht aus dem Tritt gerät.
      let j = i + 1;
      while (j < source.length && source[j] !== c && (c === "`" || source[j] !== "\n")) {
        if (source[j] === "\\") j++;
        j++;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const UMLAUTE = /[äöüÄÖÜß]/;
// Ganze Wörter, Groß-/Kleinschreibung wie angegeben; „Passwort“ trifft nicht passwordLogin oder Passwörter.
const WOERTER = /\b(?:Abbrechen|Speichern|Löschen|Anmelden|Passwort|Fehler|Sitzung|Hinweis|nicht|wird)\b/;

// Schnittstellenwerte, die der Server so liefert und die nie angezeigt werden (angezeigt wird der Text
// aus dem Wörterbuch): der Sessionstatus `läuft` und die Anmeldezustände der Host-Prüfung
// (`login.state`: `nicht angemeldet`, `nicht prüfbar`, `nicht installiert`; `angemeldet` fällt nicht auf).
// Nur diese genauen, vollständig in Anführungszeichen stehenden Literale sind ausgenommen.
const SCHNITTSTELLENWERTE = /"(?:läuft|nicht angemeldet|nicht prüfbar|nicht installiert)"/g;

/** Gibt die Zeilen zurück, die deutschen Text (Umlaut oder Wortliste) enthalten; Kommentare zählen nicht. */
export function findGermanText(source: string): string[] {
  return stripComments(source)
    .replace(SCHNITTSTELLENWERTE, '""')
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => UMLAUTE.test(l) || WOERTER.test(l));
}

// Dateien, deren sichtbare Texte schon aus den Wörterbüchern kommen (Pfade relativ zu web/src).
const MIGRIERT = [
  "Login.tsx",
  "Setup.tsx",
  "Profile.tsx",
  "main.tsx",
  "LanguageContext.tsx",
  "LanguageSwitch.tsx",
  "Passkeys.tsx",
  "PasswordForm.tsx",
  "ProfileName.tsx",
  "authConfig.ts",
  "Shell.tsx",
  "router.ts",
  "HostsScreen.tsx",
  "HostScreen.tsx",
  "useHosts.tsx",
  "useSessions.tsx",
  "SessionRow.tsx",
  "NewSessionForm.tsx",
  "Settings.tsx",
  "Backup.tsx",
  "Host.tsx",
  "HostStatus.tsx",
  "AddHost.tsx",
  "EditHost.tsx",
  "SshKeyHint.tsx",
  "HostSessions.tsx",
  "HostShell.tsx",
  "TerminalCore.tsx",
  "TerminalView.tsx",
  "TerminalScreen.tsx",
];

describe("findGermanText", () => {
  it("findet deutsche Zeichenketten und JSX-Text", () => {
    expect(findGermanText(`const a = "Löschen";`)).toHaveLength(1);
    expect(findGermanText(`<p>Passwort ändern</p>`)).toHaveLength(1);
  });

  it("ignoriert Kommentare, Bezeichner und englischen Text", () => {
    expect(findGermanText(`// Passwort\n/* Fehler\n nicht */\nconst x = 1;`)).toEqual([]);
    expect(findGermanText(`const passwordLogin = usePasswordLogin();`)).toEqual([]);
    expect(findGermanText(`const a = "Delete"; const url = "http://example.com/*";`)).toEqual([]);
  });

  it("nimmt nur den Schnittstellenwert läuft aus", () => {
    expect(findGermanText(`const r = s.status === "läuft";`)).toEqual([]);
    expect(findGermanText(`const a = "● läuft";`)).toHaveLength(1);
  });

  it("nimmt die Anmeldezustände der Host-Prüfung nur als genaue Literale aus", () => {
    expect(findGermanText(`case "nicht angemeldet":\ncase "nicht prüfbar":\ncase "nicht installiert":`)).toEqual([]);
    expect(findGermanText(`const a = "✗ nicht angemeldet";`)).toHaveLength(1);
    expect(findGermanText(`const a = "nicht prüfbar (Zeitüberschreitung)";`)).toHaveLength(1);
    expect(findGermanText(`const a = "– nicht installiert";`)).toHaveLength(1);
  });
});

describe("migrierte Dateien enthalten keinen deutschen Text", () => {
  for (const file of MIGRIERT) {
    it(file, () => {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(findGermanText(source)).toEqual([]);
    });
  }
});
