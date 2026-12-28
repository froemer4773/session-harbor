import { useEffect, useReducer, useRef } from "react";
import { uploadFile } from "./filesApi";
import { EMPTY_QUEUE, mayHaveStored, queueReducer, startable, uploadOutcome } from "./filesModel";

/** Führt die Warteschlange aus. Beim Schließen des Blatts werden laufende Übertragungen abgebrochen. */
export function useUploads(base: string, onSettled: (dir: string) => void, held = false) {
  const [queue, dispatch] = useReducer(queueReducer, EMPTY_QUEUE);
  const running = useRef(new Map<number, AbortController>());
  const settled = useRef(onSettled);
  settled.current = onSettled;

  useEffect(() => {
    for (const { id, dir, name, file, overwrite } of startable(queue, held)) {
      if (running.current.has(id)) continue;
      const abort = new AbortController();
      running.current.set(id, abort);
      dispatch({ type: "start", id });
      let percent = 0;
      const onProgress = (fraction: number) => {
        // Nur bei einem neuen ganzen Prozentwert zeichnen.
        const next = Math.floor(fraction * 100);
        if (next === percent) return;
        percent = next;
        dispatch({ type: "progress", id, progress: fraction });
      };
      const body = name === file.name ? file : new File([file], name);
      void uploadFile(base, dir, body, { overwrite, signal: abort.signal, onProgress }).then((result) => {
        running.current.delete(id);
        const outcome = uploadOutcome(result, abort.signal.aborted, overwrite);
        dispatch({ type: "finish", id, outcome });
        if (mayHaveStored(outcome)) settled.current(dir);
      });
    }
  }, [queue, base, held]);

  useEffect(() => {
    const all = running.current;
    return () => {
      settled.current = () => {}; // Das Blatt ist zu, die Liste braucht niemand mehr.
      for (const abort of all.values()) abort.abort();
    };
  }, []);

  const cancel = (id: number) => {
    running.current.get(id)?.abort();
    dispatch({ type: "cancel", id });
  };
  return { queue, dispatch, cancel };
}
