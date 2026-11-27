import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const QUERY = "(prefers-color-scheme: dark)";

const query = (): MediaQueryList | undefined =>
  typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY)
    : undefined;

function subscribe(onChange: () => void): () => void {
  const mq = query();
  mq?.addEventListener("change", onChange);
  return () => {
    mq?.removeEventListener("change", onChange);
  };
}

/** U16: the system's color scheme, kept current. Light where it's unknown. */
export function useSystemTheme(): Theme {
  return useSyncExternalStore(subscribe, () =>
    query()?.matches ? "dark" : "light",
  );
}
