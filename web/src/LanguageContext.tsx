import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { Choice, getChoice, getLang, Key, Lang, Params, setChoice, subscribe, translate } from "./i18n";

// Dünne React-Schicht über dem Modulzustand in i18n.ts. Der Provider hängt die Kinder nie neu ein
// (kein key an der Sprache), damit offene Terminals beim Umschalten verbunden bleiben.
type LanguageValue = { lang: Lang; choice: Choice; setChoice: (c: Choice) => void };

const LanguageContext = createContext<LanguageValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  const choice = useSyncExternalStore(subscribe, getChoice, getChoice);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo(() => ({ lang, choice, setChoice }), [lang, choice]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageValue {
  const v = useContext(LanguageContext);
  if (!v) throw new Error("useLanguage braucht einen LanguageProvider");
  return v;
}

export function useT(): (key: Key, params?: Params) => string {
  const { lang } = useLanguage();
  return useCallback((key: Key, params?: Params) => translate(lang, key, params), [lang]);
}
