import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { formatDate } from "../src/i18n";
import { renderApp } from "./render-app";

const ACCOUNT = { dcmUserId: 42, username: "ana" };
const TIMESTAMPS = {
  createdAt: "2026-11-01T10:00:00.000Z",
  keyUpdatedAt: "2026-11-02T11:00:00.000Z",
  tokenIssuedAt: "2026-11-03T12:00:00.000Z",
  lastUsedAt: null,
  expiresAt: "2027-05-03T13:00:00.000Z",
};

const toSpanish = () =>
  screen.getByRole("button", { name: "Cambiar a español" });
const toEnglish = () =>
  screen.getByRole("button", { name: "Switch to English" });

function spyOnStorage() {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const cookie = vi.fn();
  const descriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "cookie",
  );
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => "",
    set: cookie,
  });
  return {
    setItem,
    cookie,
    restore: () => {
      delete (document as { cookie?: string }).cookie;
      if (descriptor)
        Object.defineProperty(Document.prototype, "cookie", descriptor);
    },
  };
}

describe("U11: language", () => {
  test("es-AR starts in Spanish, with <html lang=es>", () => {
    renderApp({ lang: "es-AR" });
    expect(document.documentElement.lang).toBe("es");
    expect(screen.getByLabelText("Clave de API de DCM")).toBeDefined();
    expect(toEnglish().textContent).toBe("English");
    expect(toEnglish().getAttribute("lang")).toBe("en");
  });

  test.each(["en-US", "fr"])("%s starts in English", (lang) => {
    renderApp({ lang });
    expect(document.documentElement.lang).toBe("en");
    expect(toSpanish().textContent).toBe("Español");
    expect(toSpanish().getAttribute("lang")).toBe("es");
  });

  test("the toggle switches every label and <html lang>, and back", async () => {
    const { user } = renderApp();
    await user.click(toSpanish());
    expect(document.documentElement.lang).toBe("es");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "xBit MCP portal",
    );
    expect(screen.getByLabelText("Clave de API de DCM")).toBeDefined();
    for (const name of [
      "Mostrar clave",
      "Obtener mi URL de MCP / Actualizar clave",
      "Ver estado",
      "Obtener una URL nueva",
      "Eliminar registro",
    ]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
    await user.click(toEnglish());
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByRole("button", { name: "Check status" })).toBeDefined();
  });

  test("a shown status result is re-rendered, dates included", async () => {
    const { user } = renderApp({
      responses: [
        { status: 200, body: { registered: true, ...ACCOUNT, ...TIMESTAMPS } },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    await screen.findByText("DCM account: ana (#42)");
    expect(screen.getByText("Never")).toBeDefined();

    await user.click(toSpanish());
    expect(screen.getByText("Cuenta de DCM: ana (#42)")).toBeDefined();
    expect(screen.getByText("Nunca")).toBeDefined();
    expect(
      screen.getByText("Registrada", { selector: "dt" }).nextElementSibling
        ?.textContent,
    ).toBe(formatDate("es", TIMESTAMPS.createdAt, "en-US"));
    expect(screen.queryByText("Never")).toBeNull();
  });

  test("a shown error is re-rendered, with its wait", async () => {
    const { user } = renderApp({
      responses: [
        {
          status: 429,
          headers: { "Retry-After": "30" },
          body: { error: { code: "rate_limited" } },
        },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    await screen.findByRole("alert");
    await user.click(toSpanish());
    expect(screen.getByRole("alert").textContent).toBe(
      "Demasiados intentos. Inténtalo de nuevo en 30 segundos.",
    );
  });

  test("an open confirm dialog is re-rendered", async () => {
    const { user } = renderApp();
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(
      screen.getByRole("button", { name: "Delete registration" }),
    );
    screen.getByRole("dialog", { name: "Delete your registration?" });

    // A browser makes the page behind a modal inert; jsdom doesn't, so this
    // stands in for a toggle that is reachable some other way.
    await act(async () => {
      fireEvent.click(toSpanish());
    });
    const dialog = screen.getByRole("dialog", {
      name: "¿Eliminar tu registro?",
    });
    expect(
      within(dialog).getByRole("button", { name: "Cancelar" }),
    ).toBeDefined();
    expect(
      within(dialog).getByRole("button", { name: "Eliminar registro" }),
    ).toBeDefined();
  });

  test("nothing about the language is stored", async () => {
    const spies = spyOnStorage();
    try {
      const { user } = renderApp({ lang: "es-AR" });
      await user.click(toEnglish());
      await user.click(toSpanish());
      expect(spies.setItem).not.toHaveBeenCalled();
      expect(spies.cookie).not.toHaveBeenCalled();
      expect(window.location.href).toBe("http://localhost:3000/");
    } finally {
      spies.restore();
    }
  });
});
