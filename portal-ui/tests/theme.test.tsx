import { act, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { renderApp } from "./render-app";
import { spyOnLeaks } from "./spies";

/** A controllable prefers-color-scheme: dark query. */
function stubSystemTheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    get matches() {
      return dark;
    },
    addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_type: string, cb: () => void) =>
      listeners.delete(cb),
  };
  const matchMedia = vi.fn((query: string) => {
    expect(query).toBe("(prefers-color-scheme: dark)");
    return mq;
  });
  vi.stubGlobal("matchMedia", matchMedia);
  return {
    listeners,
    set(next: boolean) {
      dark = next;
      for (const cb of listeners) cb();
    },
  };
}

const toggle = () =>
  screen.getByRole("button", { name: /^(Dark|Light) theme$/ });
/** The label names the theme the button switches to. */
const expectLabel = (label: "Dark theme" | "Light theme") => {
  expect(toggle().textContent).toBe(label);
  expect(toggle().hasAttribute("aria-pressed")).toBe(false);
};
const dataTheme = () => document.documentElement.dataset.theme;

describe("U16: theme toggle", () => {
  test("starts from a dark system, without overriding it", () => {
    stubSystemTheme(true);
    renderApp();
    expectLabel("Light theme");
    expect(dataTheme()).toBeUndefined();
  });

  test("follows system changes until toggled", () => {
    const system = stubSystemTheme(false);
    renderApp();
    expectLabel("Dark theme");
    act(() => {
      system.set(true);
    });
    expectLabel("Light theme");
    expect(dataTheme()).toBeUndefined();
  });

  test("a click overrides the system, a second click flips back", async () => {
    const system = stubSystemTheme(false);
    const { user } = renderApp();
    await user.click(toggle());
    expect(dataTheme()).toBe("dark");
    expectLabel("Light theme");

    // Once chosen, a system change doesn't override the choice.
    act(() => {
      system.set(false);
    });
    expect(dataTheme()).toBe("dark");

    await user.click(toggle());
    expect(dataTheme()).toBe("light");
    expectLabel("Dark theme");
  });

  test("from a dark system, the first click gives light", async () => {
    stubSystemTheme(true);
    const { user } = renderApp();
    await user.click(toggle());
    expect(dataTheme()).toBe("light");
  });

  test("without matchMedia the page is light, and toggling still works", async () => {
    // jsdom has no matchMedia.
    expect(typeof window.matchMedia).not.toBe("function");
    const { user } = renderApp();
    expectLabel("Dark theme");
    await user.click(toggle());
    expect(dataTheme()).toBe("dark");
  });

  test("the label is translated, in both states", async () => {
    stubSystemTheme(false);
    const { user } = renderApp({ lang: "es-AR" });
    await user.click(screen.getByRole("button", { name: "Tema oscuro" }));
    expect(screen.getByRole("button", { name: "Tema claro" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Tema oscuro" })).toBeNull();
  });

  test("unmounting removes the attribute and the listener", async () => {
    const system = stubSystemTheme(false);
    const { user, unmount } = renderApp();
    await user.click(toggle());
    expect(dataTheme()).toBe("dark");
    unmount();
    expect(dataTheme()).toBeUndefined();
    expect(system.listeners.size).toBe(0);
  });

  test("nothing about the theme is stored", async () => {
    const leaks = spyOnLeaks();
    try {
      stubSystemTheme(false);
      const { user } = renderApp();
      await user.click(toggle());
      await user.click(toggle());
      expect(leaks.setItem).not.toHaveBeenCalled();
      expect(leaks.cookie).not.toHaveBeenCalled();
      expect(leaks.locationChanged()).toBe(false);
      expect(document.documentElement.getAttribute("style")).toBeNull();
    } finally {
      leaks.restore();
    }
  });
});
