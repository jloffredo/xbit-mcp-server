import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import type { FetchFn } from "../src/api";
import { App } from "../src/App";
import type { ClipboardLike } from "../src/CopyField";

/** One queued answer. `gate` holds the response back until it resolves. */
export type Reply =
  | {
      status: number;
      headers?: Record<string, string>;
      /** A string is sent as is; anything else as JSON. */
      body?: unknown;
      gate?: Promise<unknown>;
    }
  | { reject: true; gate?: Promise<unknown> };

export interface Call {
  url: string;
  init: RequestInit;
}

export interface RenderAppOptions {
  /** Becomes navigator.language. */
  lang?: string;
  responses?: Reply[];
  /** "missing" leaves the App with no clipboard at all. */
  clipboard?: "ok" | "reject" | "missing";
}

export function renderApp({
  lang = "en-US",
  responses = [],
  clipboard: clipboardMode = "ok",
}: RenderAppOptions = {}) {
  vi.spyOn(navigator, "language", "get").mockReturnValue(lang);

  const queue = [...responses];
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    const reply = queue.shift();
    if (!reply) throw new Error(`renderApp: no response queued for ${url}`);
    await reply.gate;
    if ("reject" in reply) throw new TypeError("Failed to fetch");
    const text =
      reply.body === undefined
        ? null
        : typeof reply.body === "string"
          ? reply.body
          : JSON.stringify(reply.body);
    return new Response(text, {
      status: reply.status,
      headers: reply.headers ?? {},
    });
  };

  const clipboard = {
    writeText: vi.fn<ClipboardLike["writeText"]>(() =>
      clipboardMode === "reject"
        ? Promise.reject(new Error("denied"))
        : Promise.resolve(),
    ),
  };

  const user = userEvent.setup({
    // Works with real and fake timers alike.
    advanceTimers: (ms) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
    },
  });
  const utils = render(
    <App
      fetchFn={fetchFn}
      clipboard={clipboardMode === "missing" ? null : clipboard}
    />,
  );
  return { ...utils, user, calls, clipboard };
}

/** A promise to hold a reply back, and the function that lets it through. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
