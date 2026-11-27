import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";
import { readNotice } from "../src/notice";
import { renderApp } from "./render-app";

// SPEC-exposure X16: the notice the server asks for with a meta tag (X15).

const EN =
  "Demo server: it uses the DCM sandbox only, and any registration may be deleted at any time. Sandbox keys change every day: register the new key and your MCP URL stays the same.";
const ES =
  "Servidor de demostración: usa solo el sandbox de DCM y cualquier registro puede borrarse en cualquier momento. Las claves del sandbox cambian cada día: registra la nueva clave y tu URL de MCP sigue siendo la misma.";

function setMeta(content: string | null) {
  const meta = document.createElement("meta");
  meta.name = "xbit-portal-notice";
  if (content !== null) meta.content = content;
  document.head.append(meta);
}

afterEach(() => {
  document.head
    .querySelectorAll('meta[name="xbit-portal-notice"]')
    .forEach((m) => {
      m.remove();
    });
});

describe("X16: readNotice", () => {
  test("returns a known kind", () => {
    setMeta("sandbox-demo");
    expect(readNotice(document)).toBe("sandbox-demo");
  });

  test.each([
    ["no meta tag", undefined],
    ["an unknown value", "free text"],
    ["a different case", "Sandbox-Demo"],
    ["an empty value", ""],
    ["no content attribute", null],
  ])("returns null for %s", (_label, content) => {
    if (content !== undefined) setMeta(content);
    expect(readNotice(document)).toBeNull();
  });
});

describe("X16: the notice on the page", () => {
  test("shows the English text as a note, before the page heading", () => {
    setMeta("sandbox-demo");
    renderApp();
    const note = screen.getByRole("note");
    expect(note.textContent).toBe(EN);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(
      note.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(note.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("shows the Spanish text for a Spanish browser", () => {
    setMeta("sandbox-demo");
    renderApp({ lang: "es-ES" });
    expect(screen.getByRole("note").textContent).toBe(ES);
  });

  test("switches with the language toggle", async () => {
    setMeta("sandbox-demo");
    renderApp();
    await userEvent.click(
      screen.getByRole("button", { name: "Cambiar a español" }),
    );
    expect(screen.getByRole("note").textContent).toBe(ES);
    await userEvent.click(
      screen.getByRole("button", { name: "Switch to English" }),
    );
    expect(screen.getByRole("note").textContent).toBe(EN);
  });

  test.each([
    ["no meta tag", undefined],
    ["an unknown value", "something-else"],
  ])("renders nothing with %s", (_label, content) => {
    if (content !== undefined) setMeta(content);
    renderApp();
    expect(screen.queryByRole("note")).toBeNull();
    expect(document.querySelector(".notice")).toBeNull();
  });
});
