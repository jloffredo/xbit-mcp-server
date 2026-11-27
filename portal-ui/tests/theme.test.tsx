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

const toggle = () => screen.getByRole("button", { name: "Dark theme" });
const dataTheme = () => document.documentElement.dataset.theme;

describe("U16: theme toggle", () => {
  test("starts from a dark system, without overriding it", () => {
    stubSystemTheme(true);
    renderApp();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(dataTheme()).toBeUndefined();
  });

  test("follows system changes until toggled", () => {
    const system = stubSystemTheme(false);
    renderApp();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    act(() => {
      system.set(true);
    });
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(dataTheme()).toBeUndefined();
  });

  test("a click overrides the system, a second click flips back", async () => {
    const system = stubSystemTheme(false);
    const { user } = renderApp();
    await user.click(toggle());
    expect(dataTheme()).toBe("dark");
    expect(toggle().getAttribute("aria-pressed")).toBe("true");

    // Once chosen, a system change doesn't override the choice.
    act(() => {
      system.set(false);
    });
    expect(dataTheme()).toBe("dark");

    await user.click(toggle());
    expect(dataTheme()).toBe("light");
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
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
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle());
    expect(dataTheme()).toBe("dark");
  });

  test("the label is translated", () => {
    renderApp({ lang: "es-AR" });
    expect(screen.getByRole("button", { name: "Tema oscuro" })).toBeDefined();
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
