import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { gate, renderApp } from "./render-app";

// U14. Role and label queries only; no test ids. Contrast is checked by hand
// (Task 11), and the focus trap of the modal dialog is the browser's.

const ACCOUNT = { dcmUserId: 42, username: "ana" };
const URL_1 = "https://mcp.example/mcp/tok-one";
const URL_2 = "https://mcp.example/mcp/tok-two";

describe("U14: accessibility", () => {
  test("every input has a visible label, and every control is a real button", async () => {
    const { user } = renderApp({
      responses: [
        { status: 201, body: { status: "created", ...ACCOUNT, mcpUrl: URL_1 } },
      ],
    });
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    await screen.findByLabelText("Your MCP URL");

    for (const input of document.querySelectorAll("input")) {
      const label = document.querySelector(`label[for="${input.id}"]`);
      expect(label?.textContent?.trim(), input.outerHTML).toBeTruthy();
    }
    const clickable = document.querySelectorAll("[onclick], [role=button], a");
    expect(clickable).toHaveLength(0);
    for (const button of screen.getAllByRole("button")) {
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
    }
  });

  test("the result region is polite, and errors are alerts inside it", async () => {
    const { user } = renderApp({ responses: [{ reject: true }] });
    const region = document.querySelector("[aria-live]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(screen.getByRole("button", { name: "Check status" }));
    const alert = await screen.findByRole("alert");
    expect(region?.contains(alert)).toBe(true);
  });

  test("the busy state is announced and visible on the pressed button", async () => {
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
    const register = screen.getByRole<HTMLButtonElement>("button", {
      name: "Get my MCP URL / Update key",
    });
    await user.click(register);
    expect(register.getAttribute("aria-busy")).toBe("true");
    expect(register.disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Working…");
    expect(document.querySelector("form")?.getAttribute("aria-busy")).toBe(
      "true",
    );
    await act(async () => {
      held.open();
    });
    expect(
      screen.queryByRole("status", { name: "" })?.textContent ?? "",
    ).not.toBe("Working…");
  });

  test("the whole flow works with the keyboard alone", async () => {
    const { user, calls, clipboard } = renderApp({
      responses: [
        { status: 201, body: { status: "created", ...ACCOUNT, mcpUrl: URL_1 } },
        {
          status: 200,
          body: { status: "reissued", ...ACCOUNT, mcpUrl: URL_2 },
        },
      ],
    });
    const field = screen.getByLabelText<HTMLInputElement>("DCM API key");
    const form = within(document.querySelector("form") as HTMLElement);

    // Tab order: language and theme toggles, key field, show/hide, then the
    // four actions.
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cambiar a español" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Dark theme" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(field);
    await user.keyboard("k");
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show key" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(
      form.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByDisplayValue(URL_1)).toBeDefined();
    expect(calls).toHaveLength(1);

    // Copy, by keyboard: Tab past the actions and the URL field.
    const copy = screen.getByRole("button", { name: "Copy" });
    while (document.activeElement !== copy) await user.tab();
    await user.keyboard(" ");
    expect(clipboard.writeText).toHaveBeenCalledWith(URL_1);

    // Reissue: Shift+Tab back to the field, type, Tab to it, Enter, then Escape.
    const reissue = form.getByRole("button", { name: "Get a new URL" });
    while (document.activeElement !== field) await user.tab({ shift: true });
    await user.keyboard("k");
    while (document.activeElement !== reissue) await user.tab();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Get a new URL?" });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    // jsdom doesn't turn Escape into the dialog's cancel event; a browser does.
    await act(async () => {
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(reissue);
    expect(calls).toHaveLength(1);

    // Again, and this time Tab to the confirm button and press Enter.
    while (document.activeElement !== field) await user.tab({ shift: true });
    await user.keyboard("k");
    while (document.activeElement !== reissue) await user.tab();
    await user.keyboard("{Enter}");
    await user.tab();
    expect(document.activeElement).toBe(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Get a new URL",
      }),
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByDisplayValue(URL_2)).toBeDefined();
    expect(calls).toHaveLength(2);
    expect(document.activeElement).toBe(reissue);
  });
});
