import { vi } from "vitest";

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

/**
 * U5, U6, U11: every place a secret or a preference could be written to,
 * recorded. Call `restore()` in a `finally` (the cookie stub isn't a vi mock).
 */
export function spyOnLeaks() {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const cookie = vi.fn<(value: string) => void>();
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => "",
    set: cookie,
  });
  const consoles = CONSOLE_METHODS.map((m) => vi.spyOn(console, m));
  const pushState = vi.spyOn(history, "pushState");
  const replaceState = vi.spyOn(history, "replaceState");
  const href = window.location.href;

  return {
    setItem,
    cookie,
    /** Everything any spy received, as one string to search. */
    recorded(): string {
      const args = [
        setItem,
        cookie,
        ...consoles,
        pushState,
        replaceState,
      ].flatMap((spy) => spy.mock.calls);
      return [
        JSON.stringify(args, (_k, v: unknown) =>
          v instanceof Error ? `${v.name}: ${v.message}\n${v.stack ?? ""}` : v,
        ),
        window.location.href,
        localStorage.length > 0 ? JSON.stringify({ ...localStorage }) : "",
        sessionStorage.length > 0 ? JSON.stringify({ ...sessionStorage }) : "",
      ].join("\n");
    },
    locationChanged: () => window.location.href !== href,
    restore() {
      delete (document as { cookie?: string }).cookie;
    },
  };
}

/**
 * U5: search the state and props of every mounted React component for a
 * string. Functions and DOM nodes are skipped (refs to elements are fine);
 * React's internals are reached only through fibers, never through the DOM.
 */
export function reactStateContains(
  container: Element,
  needle: string,
  /** Search the previous (alternate) tree instead of the current one. */
  alternate = false,
): string[] {
  const rootKey = Object.keys(container).find((k) =>
    k.startsWith("__reactContainer$"),
  );
  if (!rootKey) throw new Error("not a React root");
  interface Fiber {
    type: unknown;
    memoizedState: unknown;
    memoizedProps: unknown;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
    stateNode: unknown;
  }
  // The container points at the first HostRoot fiber. After a commit that can
  // be the alternate (the previous tree); its FiberRoot knows the current one.
  const first = (container as unknown as Record<string, Fiber>)[
    rootKey
  ] as Fiber;
  const current = (first.stateNode as { current: Fiber }).current;
  const root = alternate ? current.alternate : current;

  const hits: string[] = [];
  const seen = new WeakSet<object>();
  const search = (value: unknown, path: string, depth: number) => {
    if (typeof value === "string") {
      if (value.includes(needle)) hits.push(path);
      return;
    }
    if (
      depth > 60 || // hooks are a linked list: one level per hook
      value === null ||
      typeof value !== "object" ||
      value instanceof Node ||
      seen.has(value)
    ) {
      return;
    }
    seen.add(value);
    for (const [k, v] of Object.entries(value)) {
      // Fiber links and owner pointers lead back into the tree walked below.
      if (k === "_owner" || k === "_store" || k.startsWith("_debug")) continue;
      search(v, `${path}.${k}`, depth + 1);
    }
  };

  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      const name =
        typeof f.type === "function"
          ? (f.type as { name: string }).name
          : String(f.type);
      search(f.memoizedState, `${name}.state`, 0);
      search(f.memoizedProps, `${name}.props`, 0);
      walk(f.child);
    }
  };
  walk(root);
  return hits;
}
