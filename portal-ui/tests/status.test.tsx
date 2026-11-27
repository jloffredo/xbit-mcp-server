import { screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { formatDate } from "../src/i18n";
import { renderApp, type Reply } from "./render-app";

const ACCOUNT = { dcmUserId: 42, username: "ana" };
const TIMESTAMPS = {
  createdAt: "2026-11-01T10:00:00.000Z",
  keyUpdatedAt: "2026-11-02T11:00:00.000Z",
  tokenIssuedAt: "2026-11-03T12:00:00.000Z",
  lastUsedAt: "2026-11-04T13:00:00.000Z",
  expiresAt: "2027-05-03T13:00:00.000Z",
};
const LABELS: [keyof typeof TIMESTAMPS, string][] = [
  ["createdAt", "Registered"],
  ["keyUpdatedAt", "Key last updated"],
  ["tokenIssuedAt", "Current URL issued"],
  ["lastUsedAt", "URL last used"],
  ["expiresAt", "Expires if unused until"],
];

async function checkStatus(reply: Reply, lang = "en-US") {
  const app = renderApp({ lang, responses: [reply] });
  await app.user.type(screen.getByLabelText(/DCM/), "k");
  await app.user.click(screen.getByRole("button", { name: /status|estado/i }));
  await screen.findByText(/#42/);
  return app;
}

/** The <dd> paired with a <dt>. */
const valueOf = (label: string) =>
  screen.getByText(label, { selector: "dt" }).nextElementSibling;

describe("U3: status", () => {
  test("registered: shows the five labelled timestamps with a time zone", async () => {
    const { calls } = await checkStatus({
      status: 200,
      body: { registered: true, ...ACCOUNT, ...TIMESTAMPS },
    });
    expect(calls[0]?.url).toBe("/api/v1/registration/status");
    expect(screen.getByText("DCM account: ana (#42)")).toBeDefined();

    const terms = screen.getAllByRole("term").map((dt) => dt.textContent);
    expect(terms).toEqual(LABELS.map(([, label]) => label));
    for (const [field, label] of LABELS) {
      const iso = TIMESTAMPS[field];
      const dd = valueOf(label);
      const time = within(dd as HTMLElement).getByText(formatDate("en", iso));
      expect(time.tagName).toBe("TIME");
      expect(time.getAttribute("datetime")).toBe(iso);
      // A zone name or an offset, whatever the test machine's zone is.
      expect(time.textContent).toMatch(/[A-Z]{2,}|GMT[+-]\d/);
    }
  });

  test("a null lastUsedAt shows Never", async () => {
    await checkStatus({
      status: 200,
      body: { registered: true, ...ACCOUNT, ...TIMESTAMPS, lastUsedAt: null },
    });
    expect(valueOf("URL last used")?.textContent).toBe("Never");
    expect(valueOf("URL last used")?.querySelector("time")).toBeNull();
  });

  test("not registered: the message and the hint", async () => {
    await checkStatus({
      status: 200,
      body: { registered: false, ...ACCOUNT },
    });
    expect(screen.getByText("No registration yet.")).toBeDefined();
    expect(
      screen.getByText("Use “Get my MCP URL” to create one."),
    ).toBeDefined();
    expect(screen.queryAllByRole("term")).toHaveLength(0);
  });

  test("Spanish labels and Spanish dates", async () => {
    await checkStatus(
      {
        status: 200,
        body: { registered: true, ...ACCOUNT, ...TIMESTAMPS, lastUsedAt: null },
      },
      "es-AR",
    );
    expect(valueOf("URL usada por última vez")?.textContent).toBe("Nunca");
    expect(valueOf("Registrada")?.textContent).toBe(
      formatDate("es", TIMESTAMPS.createdAt, "es-AR"),
    );
  });

  test("a body missing a timestamp is an unexpected response; nothing is invented", async () => {
    const { expiresAt: _, ...partial } = TIMESTAMPS;
    const { user } = renderApp({
      responses: [
        { status: 200, body: { registered: true, ...ACCOUNT, ...partial } },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The server sent an unexpected answer. Try again later.",
    );
    expect(screen.queryAllByRole("term")).toHaveLength(0);
    expect(screen.queryByText(/#42/)).toBeNull();
  });
});
