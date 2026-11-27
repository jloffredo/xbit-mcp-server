import { act, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { gate, renderApp } from "./render-app";

// Amendment 1, U17: layout and hierarchy. Role queries and data-variant only.

const ACCOUNT = { dcmUserId: 42, username: "ana" };

/** The accessible description, from aria-describedby (no jest-dom here). */
function description(el: HTMLElement): string {
  return (el.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

const buttonNames = (root: HTMLElement) =>
  within(root)
    .getAllByRole("button")
    .map((b) => b.textContent);

describe("U17: layout and hierarchy", () => {
  test("three named regions in order, with the right buttons in each", () => {
    renderApp();
    const regions = screen.getAllByRole("region");
    expect(
      regions.map(
        (r) => within(r).getByRole("heading", { level: 2 }).textContent,
      ),
    ).toEqual(["Connect", "Manage your registration", "Danger zone"]);
    const [connect, manage, danger] = regions as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(buttonNames(connect)).toEqual([
      "Show key",
      "Get my MCP URL / Update key",
    ]);
    expect(within(connect).getByLabelText("DCM API key")).toBeDefined();
    expect(buttonNames(manage)).toEqual(["Check status", "Get a new URL"]);
    expect(buttonNames(danger)).toEqual(["Delete registration"]);
    expect(
      within(danger).getByText(
        "Deleting stops your URL at once and removes your stored key.",
      ),
    ).toBeDefined();
  });

  test("the regions are named in Spanish too", () => {
    renderApp({ lang: "es-AR" });
    expect(
      screen
        .getAllByRole("region")
        .map((r) => within(r).getByRole("heading").textContent),
    ).toEqual(["Conectar", "Gestionar tu registro", "Zona de peligro"]);
  });

  test("one primary and one danger button in the form; the toggles are quiet", () => {
    renderApp();
    const form = document.querySelector("form") as HTMLFormElement;
    const variant = (v: string) =>
      [...form.querySelectorAll(`button[data-variant="${v}"]`)].map(
        (b) => b.textContent,
      );
    expect(variant("primary")).toEqual(["Get my MCP URL / Update key"]);
    expect(variant("danger")).toEqual(["Delete registration"]);
    expect(variant("secondary")).toEqual(["Check status", "Get a new URL"]);
    for (const button of screen.getAllByRole("button")) {
      expect(button.dataset.variant, button.textContent ?? "").toBeDefined();
    }
    const header = screen.getByRole("banner");
    for (const toggle of within(header).getAllByRole("button")) {
      expect(toggle.dataset.variant).toBe("quiet");
    }
  });

  test("the header has the title and intro, and comes before the form", () => {
    renderApp();
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("heading", { level: 1 }).textContent).toBe(
      "xBit MCP portal",
    );
    expect(within(header).getByText(/Paste your DCM API key/)).toBeDefined();
    const form = document.querySelector("form") as HTMLFormElement;
    expect(
      header.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("tab order follows U17", async () => {
    const { user } = renderApp();
    const order: string[] = [];
    for (let i = 0; i < 8; i++) {
      await user.tab();
      const el = document.activeElement as HTMLElement;
      order.push(el.tagName === "INPUT" ? "key field" : (el.textContent ?? ""));
    }
    expect(order).toEqual([
      "Español",
      "Dark theme",
      "key field",
      "Show key",
      "Get my MCP URL / Update key",
      "Check status",
      "Get a new URL",
      "Delete registration",
    ]);
  });

  test.each([
    ["en-US", "DCM API key", "Every action checks your key with DCM."],
    ["es-AR", "Clave de API de DCM", "Cada acción verifica tu clave con DCM."],
  ])("%s: the help text describes the key field", (lang, label, help) => {
    renderApp({ lang });
    expect(description(screen.getByLabelText(label))).toMatch(
      new RegExp(`^${help}`),
    );
  });

  test("an inline error is described first, then the help text", async () => {
    const { user } = renderApp();
    await user.click(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    expect(description(screen.getByLabelText("DCM API key"))).toBe(
      "Enter your DCM API key: up to 1024 characters, with no spaces or accented letters. " +
        "Every action checks your key with DCM. Registering stores it encrypted on the server; this page never keeps it.",
    );
  });

  test.each([
    ["success", { status: 200, body: { status: "updated", ...ACCOUNT } }],
    ["error", { status: 401, body: { error: { code: "key_rejected" } } }],
  ] as const)(
    "the result is a card with tone %s, after the form",
    async (tone, reply) => {
      const { user } = renderApp({ responses: [reply] });
      await user.type(screen.getByLabelText("DCM API key"), "k");
      await user.click(
        screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
      );
      await screen.findByText(
        tone === "success" ? /Key updated/ : /did not accept/,
      );
      const cards = document.querySelectorAll<HTMLElement>(".result-card");
      expect(cards).toHaveLength(1);
      expect(cards[0]?.dataset.tone).toBe(tone);
      expect(cards[0]?.closest("[aria-live='polite']")).not.toBeNull();
      const form = document.querySelector("form") as HTMLFormElement;
      expect(
        form.compareDocumentPosition(cards[0]!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );

  test("no result card before the first action", () => {
    renderApp();
    expect(document.querySelector(".result-card")).toBeNull();
  });
});

describe("U20: components", () => {
  const URL_1 = "https://mcp.example/mcp/tok-one";
  const TIMES = {
    createdAt: "2026-11-01T10:00:00.000Z",
    keyUpdatedAt: "2026-11-01T10:00:00.000Z",
    tokenIssuedAt: "2026-11-01T10:00:00.000Z",
    lastUsedAt: null,
    expiresAt: "2027-05-01T10:00:00.000Z",
  };

  /** No inline style anywhere (the CSP would block it), and decorative SVGs only. */
  function expectCspSafeMarkup() {
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
    for (const svg of document.querySelectorAll("svg")) {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("focusable")).toBe("false");
    }
    for (const button of document.querySelectorAll("button")) {
      expect(button.dataset.variant, button.textContent ?? "").toMatch(
        /^(primary|secondary|danger|quiet)$/,
      );
    }
  }

  test("only the busy button has the spinner, hidden from screen readers", async () => {
    const held = gate();
    const { user } = renderApp({
      responses: [
        {
          status: 200,
          body: { status: "updated", ...ACCOUNT },
          gate: held.promise,
        },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    const register = screen.getByRole("button", {
      name: "Get my MCP URL / Update key",
    });
    await user.click(register);

    const spinners = document.querySelectorAll(".spinner");
    expect(spinners).toHaveLength(1);
    expect(register.contains(spinners[0]!)).toBe(true);
    expect(spinners[0]?.getAttribute("aria-hidden")).toBe("true");
    // The accessible name doesn't change while busy.
    expect(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    ).toBe(register);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Working…");
    expect(status.className).toBe("sr-only");
    expectCspSafeMarkup();

    await act(async () => {
      held.open();
    });
    await screen.findByText(/Key updated/);
    expect(document.querySelectorAll(".spinner")).toHaveLength(0);
  });

  test("a URL result: check icon, primary Copy, warning callout", async () => {
    const { user } = renderApp({
      responses: [
        { status: 201, body: { status: "created", ...ACCOUNT, mcpUrl: URL_1 } },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    await screen.findByDisplayValue(URL_1);

    const card = document.querySelector(".result-card") as HTMLElement;
    expect(card.querySelectorAll("svg")).toHaveLength(2); // check + warning
    expect(
      within(card).getByRole("button", { name: "Copy" }).dataset.variant,
    ).toBe("primary");
    expect(
      screen.getByLabelText<HTMLInputElement>("Your MCP URL").className,
    ).toBe("mono");
    expect(
      within(card)
        .getByText(/Save this URL now/)
        .closest(".callout"),
    ).not.toBeNull();
    expectCspSafeMarkup();
  });

  test("a status result and an error are CSP-safe, with icons in their text rows", async () => {
    const { user } = renderApp({
      responses: [
        { status: 200, body: { registered: true, ...ACCOUNT, ...TIMES } },
        { status: 502, body: "" },
      ],
    });
    const field = screen.getByLabelText("DCM API key");
    await user.type(field, "k");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    await screen.findByText("Registered");
    expectCspSafeMarkup();

    await user.type(field, "k");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("svg")).not.toBeNull();
    // The icon adds no text: the alert reads exactly the error text.
    expect(alert.textContent).toBe(
      "The server is not responding. Try again later.",
    );
    expectCspSafeMarkup();
  });

  test("the confirm dialog: Cancel is secondary, Delete is danger, Get a new URL is primary", async () => {
    const { user } = renderApp();
    const field = screen.getByLabelText("DCM API key");
    const form = within(document.querySelector("form") as HTMLElement);

    await user.type(field, "k");
    await user.click(form.getByRole("button", { name: "Delete registration" }));
    let dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Cancel" }).dataset.variant).toBe(
      "secondary",
    );
    expect(
      dialog.getByRole("button", { name: "Delete registration" }).dataset
        .variant,
    ).toBe("danger");
    expectCspSafeMarkup();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));

    await user.type(field, "k");
    await user.click(form.getByRole("button", { name: "Get a new URL" }));
    dialog = within(screen.getByRole("dialog"));
    expect(
      dialog.getByRole("button", { name: "Get a new URL" }).dataset.variant,
    ).toBe("primary");
  });
});
