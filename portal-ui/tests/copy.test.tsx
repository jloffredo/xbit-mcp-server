import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { renderApp, type RenderAppOptions } from "./render-app";

const URL_1 = "https://mcp.example/mcp/tok-one";
const URL_2 = "https://mcp.example/mcp/tok-two";
const created = (mcpUrl: string) => ({
  status: 201,
  body: { status: "created", dcmUserId: 42, username: "ana", mcpUrl },
});

async function registered(options: RenderAppOptions = {}) {
  const app = renderApp({ responses: [created(URL_1)], ...options });
  await app.user.type(screen.getByLabelText("DCM API key"), "k");
  await app.user.click(
    screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
  );
  await screen.findByLabelText("Your MCP URL");
  return app;
}

const copyButton = () => screen.getByRole("button", { name: "Copy" });
const urlField = () => screen.getByLabelText<HTMLInputElement>("Your MCP URL");

describe("U7: copy", () => {
  test("writes exactly the URL and shows Copied for 2 s", async () => {
    const { clipboard } = await registered();
    // Fully fake from here; user-event's own timers would stall, so this one
    // click goes through fireEvent.
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(copyButton());
    });

    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(URL_1);
    expect(screen.getByText("Copied")).toBeDefined();
    await act(async () => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByText("Copied")).toBeDefined();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText("Copied")).toBeNull();
  });

  test.each(["reject", "missing"] as const)(
    "clipboard %s: selects the URL and shows the hint",
    async (mode) => {
      const { user } = await registered({ clipboard: mode });
      await user.click(copyButton());

      expect(
        await screen.findByText("Press Ctrl+C / ⌘C to copy"),
      ).toBeDefined();
      const field = urlField();
      expect(document.activeElement).toBe(copyButton());
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(URL_1.length);
      expect(screen.queryByText("Copied")).toBeNull();
    },
  );

  test("focusing the URL field selects it", async () => {
    await registered();
    const field = urlField();
    act(() => {
      field.focus();
    });
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(URL_1.length);
  });

  test("a new URL starts with a fresh copy state", async () => {
    const { user } = await registered({
      responses: [created(URL_1), created(URL_2)],
    });
    await user.click(copyButton());
    expect(screen.getByText("Copied")).toBeDefined();

    await user.type(screen.getByLabelText("DCM API key"), "k");
    await user.click(
      screen.getByRole("button", { name: "Get my MCP URL / Update key" }),
    );
    expect(await screen.findByDisplayValue(URL_2)).toBeDefined();
    expect(screen.queryByText("Copied")).toBeNull();
  });
});
