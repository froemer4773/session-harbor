// Ein offenes Versprechen auf eine Antwort (z. B. das Passwort). Es gibt immer höchstens eines: Eine neue Abfrage oder
// `cancel()` löst ein noch offenes mit `undefined` (abgebrochen) auf, damit eine alte Abfrage nie an eine andere Aktion gerät.
export function createAnswerSlot<T>() {
  let open: ((v: T | undefined) => void) | null = null;
  const settle = (v: T | undefined) => {
    const r = open;
    open = null;
    r?.(v);
  };
  return {
    ask: () => {
      settle(undefined);
      return new Promise<T | undefined>((resolve) => {
        open = resolve;
      });
    },
    resolve: settle,
    cancel: () => settle(undefined),
    pending: () => open !== null,
  };
}
