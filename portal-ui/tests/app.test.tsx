import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../src/App";

test("shows the xBit MCP portal heading", () => {
  render(<App />);
  expect(
    screen.getByRole("heading", { level: 1, name: "xBit MCP portal" }),
  ).toBeDefined();
});
