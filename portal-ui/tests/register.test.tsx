import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { gate, renderApp } from "./render-app";

const ACCOUNT = { dcmUserId: 42, username: "ana" };
const URL_1 = "https://mcp.example/mcp/tok-one";
const CREATED = {
  status: 201,
  body: { status: "created", ...ACCOUNT, mcpUrl: URL_1 },
};
const UPDATED = { status: 200, body: { status: "updated", ...ACCOUNT } };

const keyField = () => screen.getByLabelText<HTMLInputElement>("DCM API key");
const registerButton = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: "Get my MCP URL / Update key",
  });

describe("U1: register", () => {
  test("sends the trimmed key once and shows the URL once-only", async () => {
    const { user, calls } = renderApp({ responses: [CREATED] });
    await user.type(keyField(), " k ");
    await user.click(registerButton());

    expect(await screen.findByText("DCM account: ana (#42)")).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/v1/registration");
    expect(calls[0]?.init.body).toBe('{"apiKey":"k"}');
    expect(screen.getByLabelText<HTMLInputElement>("Your MCP URL").value).toBe(
      URL_1,
    );
    expect(screen.getByLabelText("Your MCP URL").hasAttribute("readonly")).toBe(
      true,
    );
    expect(
      screen.getByText(
        "Save this URL now. It won't be shown again. Anyone with it can read DCM as you.",
      ),
    ).toBeDefined();
    expect(keyField().value).toBe("");
  });

  test("the key field is a password field with no name, autocomplete or spellcheck", () => {
    renderApp();
    const field = keyField();
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(field.hasAttribute("name")).toBe(false);
  });

  test("show/hide switches the field type", async () => {
    const { user } = renderApp();
    await user.click(screen.getByRole("button", { name: "Show key" }));
    expect(keyField().type).toBe("text");
    await user.click(screen.getByRole("button", { name: "Hide key" }));
    expect(keyField().type).toBe("password");
  });

  test("submitting the form doesn't navigate or send", async () => {
    const { user, calls } = renderApp();
    await user.type(keyField(), "k{Enter}");
    expect(calls).toHaveLength(0);
    expect(window.location.search).toBe("");
  });
});

describe("U2: update", () => {
  test("a 200 updated shows the text and clears a URL from before", async () => {
    const { user } = renderApp({ responses: [CREATED, UPDATED] });
    await user.type(keyField(), "k");
    await user.click(registerButton());
    expect(await screen.findByLabelText("Your MCP URL")).toBeDefined();

    await user.type(keyField(), "k2");
    await user.click(registerButton());
    expect(
      await screen.findByText("Key updated. Your existing URL keeps working."),
    ).toBeDefined();
    expect(
      screen.getByText("Lost your URL? Use “Get a new URL”."),
    ).toBeDefined();
    expect(screen.queryByLabelText("Your MCP URL")).toBeNull();
    expect(document.body.innerHTML).not.toContain(URL_1);
  });
});

describe("U8: input before sending", () => {
  test.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["an inner space", "a b"],
    ["non-ASCII", "clé"],
    ["too long", "a".repeat(1025)],
  ])("%s: inline error, nothing sent, field emptied", async (_name, key) => {
    const { user, calls } = renderApp();
    if (key) {
      // user.type would take seconds for 1025 characters.
      await user.click(keyField());
      await user.paste(key);
    }
    await user.click(registerButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Enter your DCM API key: up to 1024 characters, with no spaces or accented letters.",
    );
    expect(keyField().getAttribute("aria-invalid")).toBe("true");
    // The error comes first, then the help text (Amendment 1, U17).
    expect(keyField().getAttribute("aria-describedby")?.split(" ")[0]).toBe(
      alert.id,
    );
    expect(calls).toHaveLength(0);
    expect(keyField().value).toBe("");
  });

  test("the inline error goes away on a valid try", async () => {
    const { user } = renderApp({ responses: [CREATED] });
    await user.click(registerButton());
    expect(await screen.findByRole("alert")).toBeDefined();
    await user.type(keyField(), "k");
    await user.click(registerButton());
    await screen.findByText("DCM account: ana (#42)");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(keyField().getAttribute("aria-invalid")).toBe("false");
  });
});

describe("U9: errors in the panel", () => {
  test("an API error shows its own text as an alert, never the message", async () => {
    const { user } = renderApp({
      responses: [
        {
          status: 401,
          body: { error: { code: "key_rejected", message: "API-MESSAGE" } },
        },
      ],
    });
    await user.type(keyField(), "k");
    await user.click(registerButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "DCM did not accept this API key. Check that you copied your current key.",
    );
    expect(document.body.innerHTML).not.toContain("API-MESSAGE");
    expect(keyField().value).toBe("");
  });

  test("a network failure shows the network text", async () => {
    const { user } = renderApp({ responses: [{ reject: true }] });
    await user.type(keyField(), "k");
    await user.click(registerButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not reach the server. Check your connection.",
    );
  });

  test("Retry-After shows the wait", async () => {
    const { user } = renderApp({
      responses: [
        {
          status: 429,
          headers: { "Retry-After": "30" },
          body: { error: { code: "rate_limited", message: "x" } },
        },
      ],
    });
    await user.type(keyField(), "k");
    await user.click(registerButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Too many attempts. Try again in 30 seconds.",
    );
  });
});

describe("U10: one request at a time", () => {
  test("a double click sends one request, and every button is disabled meanwhile", async () => {
    const held = gate();
    const { user, calls } = renderApp({
      responses: [{ ...CREATED, gate: held.promise }],
    });
    await user.type(keyField(), "k");
    await user.dblClick(registerButton());

    expect(calls).toHaveLength(1);
    for (const name of [
      "Get my MCP URL / Update key",
      "Check status",
      "Get a new URL",
      "Delete registration",
    ]) {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(true);
    }
    expect(registerButton().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Working…");

    await act(async () => {
      held.open();
    });
    await screen.findByText("DCM account: ana (#42)");
    expect(registerButton().disabled).toBe(false);
    expect(registerButton().getAttribute("aria-busy")).toBe("false");
    expect(calls).toHaveLength(1);
  });

  test("a response after unmount is ignored without a warning", async () => {
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const held = gate();
    const { user, calls, unmount } = renderApp({
      responses: [{ ...CREATED, gate: held.promise }],
    });
    await user.type(keyField(), "k");
    await user.click(registerButton());
    expect(calls).toHaveLength(1);

    unmount();
    await act(async () => {
      held.open();
      await held.promise;
    });
    await waitFor(() => {
      expect(error).not.toHaveBeenCalled();
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("U11: <html lang>", () => {
  test("is set from the chosen language", () => {
    renderApp({ lang: "en-US" });
    expect(document.documentElement.lang).toBe("en");
  });
});
