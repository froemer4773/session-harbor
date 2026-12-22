import { Choice } from "./i18n";
import { useLanguage, useT } from "./LanguageContext";

// Die Sprachnamen selbst werden nie übersetzt; nur „Automatisch“ hängt an der Sprache.
export function LanguageSwitch() {
  const { choice, setChoice } = useLanguage();
  const t = useT();
  return (
    <select
      className="input lang-switch"
      value={choice}
      onChange={(e) => setChoice(e.target.value as Choice)}
      aria-label={t("lang.label")}
      title={t("lang.label")}
    >
      <option value="auto">{t("lang.auto")}</option>
      <option value="en">English</option>
      <option value="de">Deutsch</option>
    </select>
  );
}
