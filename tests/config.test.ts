import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, loadDcmServerConfig } from "../src/config.js";

const SECRET = "super-secret-key-123";
const valid = {
  DCM_BASE_URL: "https://dcm.example.org",
  DCM_API_KEY: SECRET,
};

function errorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error("expected a ConfigError");
}

describe("loadConfig", () => {
  it("returns typed config with default timeout", () => {
    expect(loadConfig(valid)).toEqual({
      baseUrl: "https://dcm.example.org",
      apiKey: SECRET,
      timeoutMs: 30000,
    });
  });

  it("strips trailing slashes from the base URL", () => {
    expect(
      loadConfig({ ...valid, DCM_BASE_URL: "https://dcm.example.org/dcm//" })
        .baseUrl,
    ).toBe("https://dcm.example.org/dcm");
  });

  it("parses DCM_TIMEOUT_MS", () => {
    expect(loadConfig({ ...valid, DCM_TIMEOUT_MS: "5000" }).timeoutMs).toBe(
      5000,
    );
  });

  it("names every missing variable", () => {
    const err = errorOf(() => loadConfig({}));
    expect(err.message).toContain("DCM_BASE_URL");
    expect(err.message).toContain("DCM_API_KEY");
  });

  it.each([
    ["DCM_BASE_URL", "not a url"],
    ["DCM_BASE_URL", "ftp://dcm.example.org"],
    ["DCM_API_KEY", ""],
    ["DCM_API_KEY", "   "],
    ["DCM_TIMEOUT_MS", "0"],
    ["DCM_TIMEOUT_MS", "-5"],
    ["DCM_TIMEOUT_MS", "1.5"],
    ["DCM_TIMEOUT_MS", "abc"],
  ])("rejects invalid %s=%j", (name, value) => {
    const err = errorOf(() => loadConfig({ ...valid, [name]: value }));
    expect(err.message).toContain(name);
  });

  it("never includes the API key value in error messages", () => {
    const err = errorOf(() =>
      loadConfig({ ...valid, DCM_BASE_URL: SECRET, DCM_TIMEOUT_MS: SECRET }),
    );
    expect(err.message).not.toContain(SECRET);
  });
});

describe("loadDcmServerConfig", () => {
  const server = { DCM_BASE_URL: "https://dcm.example.org/" };

  it("needs no API key and applies the default timeout", () => {
    expect(loadDcmServerConfig(server)).toEqual({
      baseUrl: "https://dcm.example.org",
      timeoutMs: 30000,
    });
  });

  it("parses DCM_TIMEOUT_MS", () => {
    expect(
      loadDcmServerConfig({ ...server, DCM_TIMEOUT_MS: "5000" }).timeoutMs,
    ).toBe(5000);
  });

  it("does not return an API key even when one is set", () => {
    expect(loadDcmServerConfig({ ...server, DCM_API_KEY: SECRET })).toEqual({
      baseUrl: "https://dcm.example.org",
      timeoutMs: 30000,
    });
  });

  it.each([
    ["DCM_BASE_URL", undefined],
    ["DCM_BASE_URL", "ftp://dcm.example.org"],
    ["DCM_TIMEOUT_MS", "0"],
    ["DCM_TIMEOUT_MS", "abc"],
  ])(
    "rejects invalid %s=%j with the same message as loadConfig",
    (name, value) => {
      const env = { ...server, [name]: value };
      const err = errorOf(() => loadDcmServerConfig(env));
      const v1 = errorOf(() => loadConfig({ ...env, DCM_API_KEY: "k" }));
      expect(err.message).toBe(v1.message);
    },
  );

  it("never echoes env values", () => {
    const err = errorOf(() =>
      loadDcmServerConfig({ DCM_BASE_URL: SECRET, DCM_TIMEOUT_MS: SECRET }),
    );
    expect(err.message).not.toContain(SECRET);
  });
});
