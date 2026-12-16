import { useEffect, useRef } from "react";

const POLL_MS = 30_000;
/** Coming back to the tab fires `focus` and `visibilitychange` together. */
const MIN_GAP_MS = 2_000;

/** Runs `refresh` when the user comes back to the page, and every 30 s while it is visible. */
export function useLiveRefresh(refresh: () => void): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    let last = Date.now();
    const run = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      latest.current();
    };
    const timer = setInterval(run, POLL_MS);
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, []);
}
