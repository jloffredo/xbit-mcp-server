import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { gate, renderApp, type Reply } from "./render-app";
import { reactStateContains } from "./spies";

const ACCOUNT = { dcmUserId: 42, username: "ana" };
const URL_1 = "https://mcp.example/mcp/tok-one";
const URL_2 = "https://mcp.example/mcp/tok-two";

const CASES = [
  {
    action: "reissue",
    button: "Get a new URL",
    title: "Get a new URL?",
    body: "Your current URL stops working immediately.",
    path: "/api/v1/registration/reissue",
  },
  {
    action: "revoke",
    button: "Delete registration",
    title: "Delete your registration?",
    body: "Your URL stops working and your stored key is deleted.",
    path: "/api/v1/registration/revoke",
  },
] as const;

const keyField = () => screen.getByLabelText<HTMLInputElement>("DCM API key");
/** The main form's button, not the dialog's (they can share a name). */
const formButton = (name: string) =>
  within(
    document.querySelector("form") as HTMLElement,
  ).getByRole<HTMLButtonElement>("button", { name });

async function openConfirm(button: string, responses: Reply[] = []) {
  const app = renderApp({ responses });
  await app.user.type(keyField(), "k");
  await app.user.click(formButton(button));
  return app;
}

describe.each(CASES)("U4: $action confirms first", (c) => {
  test("opens a modal dialog with focus on Cancel, and sends nothing", async () => {
    const { calls } = await openConfirm(c.button);
    const dialog = screen.getByRole("dialog", { name: c.title });
    expect((dialog as HTMLDialogElement).open).toBe(true);
    expect(dialog.getAttribute("aria-describedby")).toBe(
      screen.getByText(c.body).id,
    );
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(calls).toHaveLength(0);
  });

  test("Cancel sends nothing, closes, returns focus and empties the field", async () => {
    const { user, calls } = await openConfirm(c.button);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(formButton(c.button));
    expect(keyField().value).toBe("");
    expect(calls).toHaveLength(0);
  });

  test("Escape (the dialog's cancel event) counts as Cancel", async () => {
    const { calls } = await openConfirm(c.button);
    const dialog = screen.getByRole("dialog");
    const cancel = new Event("cancel", { cancelable: true });
    await act(async () => {
      fireEvent(dialog, cancel);
    });
    expect(cancel.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(formButton(c.button));
    expect(keyField().value).toBe("");
    expect(calls).toHaveLength(0);
  });

  test("a native close (no cancel event) counts as Cancel and clears the key", async () => {
    const { user, calls, container } = renderApp();
    await user.type(keyField(), "CANARY-KEY-close");
    await user.click(formButton(c.button));
    const dialog = screen.getByRole<HTMLDialogElement>("dialog");
    // While open, the key is held (in the field and the pending ref).
    expect(
      reactStateContains(container, "CANARY-KEY-close").length,
    ).toBeGreaterThan(0);
    await act(async () => {
      dialog.close(); // fires only "close", as Chromium's close watcher can
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(formButton(c.button));
    expect(keyField().value).toBe("");
    expect(reactStateContains(container, "CANARY-KEY-close")).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  test("Confirm sends exactly one request with the key, then returns focus", async () => {
    const held = gate();
    const { user, calls } = await openConfirm(c.button, [
      {
        status: 404,
        body: { error: { code: "not_registered" } },
        gate: held.promise,
      },
    ]);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: c.button,
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(c.path);
    expect(calls[0]?.init.body).toBe('{"apiKey":"k"}');
    expect(formButton(c.button).disabled).toBe(true);

    await act(async () => {
      held.open();
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "There is no registration for this DCM account. Use “Get my MCP URL” first.",
    );
    expect(document.activeElement).toBe(formButton(c.button));
    expect(keyField().value).toBe("");
    expect(calls).toHaveLength(1);
  });

  test("a second click while the dialog is open opens nothing more", async () => {
    const { calls } = await openConfirm(c.button);
    // jsdom has no inert background, so click through the modal.
    fireEvent.click(formButton(c.button));
    fireEvent.click(formButton("Check status"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
});

describe("U4: focus return without click focus", () => {
  test("focus returns to the pressed button even if clicking didn't focus it (Safari)", async () => {
    const { user } = renderApp();
    await user.type(keyField(), "k");
    // fireEvent.click doesn't move focus, like a click in Safari.
    keyField().focus();
    fireEvent.click(formButton("Delete registration"));
    expect(document.activeElement).not.toBe(formButton("Delete registration"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(formButton("Delete registration"));
  });
});

describe("U4: results", () => {
  test("reissued shows the new URL and replaces the old one", async () => {
    const { user } = renderApp({
      responses: [
        { status: 201, body: { status: "created", ...ACCOUNT, mcpUrl: URL_1 } },
        {
          status: 200,
          body: { status: "reissued", ...ACCOUNT, mcpUrl: URL_2 },
        },
      ],
    });
    await user.type(keyField(), "k");
    await user.click(formButton("Get my MCP URL / Update key"));
    expect(await screen.findByDisplayValue(URL_1)).toBeDefined();

    await user.type(keyField(), "k");
    await user.click(formButton("Get a new URL"));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Get a new URL",
      }),
    );
    expect(await screen.findByDisplayValue(URL_2)).toBeDefined();
    expect(document.body.innerHTML).not.toContain(URL_1);
    expect(
      screen.getByText(
        "Save this URL now. It won't be shown again. Anyone with it can read DCM as you.",
      ),
    ).toBeDefined();
  });

  test("revoked shows its message", async () => {
    const { user } = await openConfirm("Delete registration", [
      { status: 200, body: { status: "revoked", ...ACCOUNT } },
    ]);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete registration",
      }),
    );
    expect(
      await screen.findByText(
        "Registration deleted. Your URL no longer works.",
      ),
    ).toBeDefined();
    expect(screen.getByText("DCM account: ana (#42)")).toBeDefined();
  });

  test("Spanish dialog texts", async () => {
    const { user } = renderApp({ lang: "es-AR" });
    await user.type(screen.getByLabelText("Clave de API de DCM"), "k");
    await user.click(screen.getByRole("button", { name: "Eliminar registro" }));
    const dialog = screen.getByRole("dialog", {
      name: "¿Eliminar tu registro?",
    });
    expect(
      within(dialog).getByRole("button", { name: "Cancelar" }),
    ).toBeDefined();
    expect(
      within(dialog).getByText(
        "Tu URL deja de funcionar y se borra la clave guardada.",
      ),
    ).toBeDefined();
  });

  test("unmounting with the dialog open leaves no warning", async () => {
    const error = vi.spyOn(console, "error");
    const { unmount } = await openConfirm("Get a new URL");
    unmount();
    expect(document.querySelector("dialog")).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });
});
