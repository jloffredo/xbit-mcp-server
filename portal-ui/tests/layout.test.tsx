import { screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { renderApp } from "./render-app";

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
