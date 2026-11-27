import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { API_ERROR_CODES, type Action } from "../src/api";
import { renderApp, type Reply } from "./render-app";
import { reactStateContains, spyOnLeaks } from "./spies";

// U5, U6: the key, and the URL a response carries, against every action and
// every outcome. The key may appear in exactly one place: that one request body.
const KEY = "CANARY-KEY-9d2e";
const URL_CANARY = "CANARY-URL-41b7";
const MCP_URL = `https://mcp.example/mcp/${URL_CANARY}`;
const ACCOUNT = { dcmUserId: 42, username: "ana" };

const BUTTON: Record<Action, string> = {
  register: "Get my MCP URL / Update key",
  status: "Check status",
  reissue: "Get a new URL",
  revoke: "Delete registration",
};

const SUCCESS: Record<Action, Reply> = {
  register: {
    status: 201,
    body: { status: "created", ...ACCOUNT, mcpUrl: MCP_URL },
  },
  status: {
    status: 200,
    body: {
      registered: true,
      ...ACCOUNT,
      createdAt: "2026-11-01T10:00:00.000Z",
      keyUpdatedAt: "2026-11-01T10:00:00.000Z",
      tokenIssuedAt: "2026-11-01T10:00:00.000Z",
      lastUsedAt: null,
      expiresAt: "2027-05-01T10:00:00.000Z",
    },
  },
  reissue: {
    status: 200,
    body: { status: "reissued", ...ACCOUNT, mcpUrl: MCP_URL },
  },
  revoke: { status: 200, body: { status: "revoked", ...ACCOUNT } },
};

const ERROR_STATUS: Record<(typeof API_ERROR_CODES)[number], number> = {
  malformed_json: 400,
  invalid_request: 400,
  key_rejected: 401,
  account_inactive: 403,
  not_registered: 404,
  not_found: 404,
  method_not_allowed: 405,
  body_too_large: 413,
  unsupported_media: 415,
  rate_limited: 429,
  internal: 500,
  dcm_unavailable: 502,
  vault_unavailable: 503,
};

type Outcome =
  | { name: string; reply: Reply }
  | { name: "invalid key" }
  | { name: "cancelled confirm" };

const OUTCOMES = (action: Action): Outcome[] => [
  { name: "success", reply: SUCCESS[action] },
  ...API_ERROR_CODES.map((code) => ({
    name: code,
    reply: {
      status: ERROR_STATUS[code],
      headers: (code === "rate_limited"
        ? { "Retry-After": "30" }
        : {}) as Record<string, string>,
      // The API never echoes the key, but a broken proxy might: prove the UI
      // doesn't render it even then.
      body: { error: { code, message: `echo ${KEY} ${URL_CANARY}` } },
    },
  })),
  {
    name: "codeless 403",
    reply: {
      status: 403,
      body: { jsonrpc: "2.0", error: { code: -32000, message: KEY } },
    },
  },
  { name: "HTML 502", reply: { status: 502, body: `<html>${KEY}</html>` } },
  { name: "network reject", reply: { reject: true } },
  { name: "invalid key" },
  ...(action === "reissue" || action === "revoke"
    ? [{ name: "cancelled confirm" as const }]
    : []),
];

const CASES = (Object.keys(BUTTON) as Action[]).flatMap((action) =>
  OUTCOMES(action).map((outcome) => ({ action, outcome })),
);

let leaks: ReturnType<typeof spyOnLeaks> | undefined;
afterEach(() => {
  leaks?.restore();
  leaks = undefined;
});

describe("U5, U6: key and URL lifetime", () => {
  test.each(CASES.map((c) => [c.action, c.outcome.name, c] as const))(
    "%s × %s",
    async (_a, _o, { action, outcome }) => {
      leaks = spyOnLeaks();
      const { user, calls, container } = renderApp({
        responses: "reply" in outcome ? [outcome.reply] : [],
      });
      const field = screen.getByLabelText<HTMLInputElement>("DCM API key");
      const form = within(document.querySelector("form") as HTMLElement);
      const typed = outcome.name === "invalid key" ? `${KEY} x` : KEY;

      await user.click(field);
      await user.paste(typed);
      await user.click(form.getByRole("button", { name: BUTTON[action] }));

      const dialog = screen.queryByRole("dialog");
      if (dialog && outcome.name !== "invalid key") {
        // While the dialog is open the key is still held: that's allowed.
        const dlg = within(dialog);
        await user.click(
          outcome.name === "cancelled confirm"
            ? dlg.getByRole("button", { name: "Cancel" })
            : dlg.getByRole("button", { name: BUTTON[action] }),
        );
      }

      await waitFor(() => {
        expect(field.value).toBe("");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByText("Working…")).toBeNull();
      });

      // Sent once, in the body only, or not at all.
      const sends = "reply" in outcome && outcome.name !== "cancelled confirm";
      expect(calls).toHaveLength(sends ? 1 : 0);
      if (sends) {
        const [call] = calls;
        expect(call?.init.body).toBe(JSON.stringify({ apiKey: KEY }));
        const { body: _body, ...rest } = call?.init ?? {};
        expect(JSON.stringify({ url: call?.url, rest })).not.toContain(KEY);
      }

      // Nowhere on the page, in React state, or anywhere a spy can see.
      expect(document.body.innerHTML).not.toContain(KEY);
      expect(field.value).toBe("");
      expect(reactStateContains(container, KEY)).toEqual([]);
      expect(leaks.recorded()).not.toContain(KEY);
      expect(leaks.recorded()).not.toContain(URL_CANARY);
      expect(leaks.cookie).not.toHaveBeenCalled();
      expect(leaks.setItem).not.toHaveBeenCalled();
      expect(leaks.locationChanged()).toBe(false);

      // The URL is on screen only after a success that carries one.
      const showsUrl =
        outcome.name === "success" &&
        (action === "register" || action === "reissue");
      expect(document.body.innerHTML.includes(URL_CANARY)).toBe(showsUrl);
    },
  );

  test("the table covers every action × outcome", () => {
    // 4 actions × 18 outcomes, plus a cancelled confirm for reissue and revoke.
    expect(CASES).toHaveLength(4 * 18 + 2);
  });
});

describe("U6: the next action replaces the URL", () => {
  test("after a status check, the URL is gone from the page and from state", async () => {
    const { user, container } = renderApp({
      responses: [SUCCESS.register, SUCCESS.status],
    });
    const field = screen.getByLabelText("DCM API key");
    await user.type(field, "k");
    await user.click(screen.getByRole("button", { name: BUTTON.register }));
    await screen.findByDisplayValue(MCP_URL);

    await user.type(field, "k");
    await user.click(screen.getByRole("button", { name: BUTTON.status }));
    await screen.findByText("Registered");
    expect(document.body.innerHTML).not.toContain(URL_CANARY);
    expect(reactStateContains(container, URL_CANARY)).toEqual([]);
  });
});

describe("the state search itself", () => {
  test("finds the key while it's typed, and the URL while it's shown", async () => {
    const { user, container } = renderApp({ responses: [SUCCESS.register] });
    const field = screen.getByLabelText("DCM API key");
    await user.type(field, KEY);
    expect(reactStateContains(container, KEY).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: BUTTON.register }));
    await screen.findByDisplayValue(MCP_URL);
    expect(reactStateContains(container, URL_CANARY).length).toBeGreaterThan(0);
    expect(reactStateContains(container, KEY)).toEqual([]);
  });
});
