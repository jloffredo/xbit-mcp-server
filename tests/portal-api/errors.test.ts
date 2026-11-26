import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VaultIntegrityError,
  VaultUnavailableError,
} from "../../src/vault/index.js";
import { jsonResponse, rawRequest, type RawResponse } from "../http/helpers.js";
import { ME_USER, meResponse, startPortal } from "./helpers.js";

// P10, P11. The expected bodies come from SPEC-portal-api.md's "Errors"
// table itself, so a message that drifts from the spec fails here.

const KEY = "dcm-key-E-3c4d5e";
const PATHS = [
  "/api/v1/registration",
  "/api/v1/registration/status",
  "/api/v1/registration/reissue",
  "/api/v1/registration/revoke",
];
const [REGISTER, STATUS, REISSUE, REVOKE] = PATHS as [
  string,
  string,
  string,
  string,
];

interface Row {
  status: number;
  code: string;
  message: string;
}

function specErrorTable(): Row[] {
  const spec = readFileSync(
    new URL("../../SPEC-portal-api.md", import.meta.url),
    "utf8",
  );
  const section = spec.split("### Errors")[1]!.split("###")[0]!;
  const rows = [
    ...section.matchAll(/^\|\s*(\d{3})\s*\|\s*`([a-z_]+)`\s*\|\s*`([^`]+)`/gm),
  ];
  return rows.map(([, status, code, message]) => ({
    status: Number(status),
    code: code!,
    message: message!,
  }));
}

const TABLE = specErrorTable();

type Portal = Awaited<ReturnType<typeof startPortal>>;

let portal: Portal | undefined;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.restoreAllMocks();
});

async function start(options: Parameters<typeof startPortal>[0] = {}) {
  portal = await startPortal(options);
  return portal;
}

function send(
  p: Portal,
  opts: {
    method?: string;
    path?: string;
    type?: string | null;
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<RawResponse> {
  const headers: Record<string, string> = { host: new URL(p.url).host };
  if (opts.type !== null)
    headers["content-type"] = opts.type ?? "application/json";
  return rawRequest(p.url, {
    method: opts.method ?? "POST",
    path: opts.path ?? REGISTER,
    headers: { ...headers, ...opts.headers },
    ...(opts.method !== "GET" &&
      opts.method !== "OPTIONS" && {
        body: opts.body ?? JSON.stringify({ apiKey: KEY }),
      }),
  });
}

/** How each code in the table is produced, over HTTP. */
const TRIGGERS: Record<
  string,
  {
    headers?: Record<string, string>;
    run: (p: Portal) => Promise<RawResponse>;
    check?: (p: Portal) => void;
  }
> = {
  malformed_json: { run: (p) => send(p, { body: '{"apiKey": ' }) },
  invalid_request: { run: (p) => send(p, { body: "{}" }) },
  key_rejected: {
    run: (p) => {
      p.setMe(() => jsonResponse({ message: "Unauthorized" }, 401));
      return send(p);
    },
  },
  account_inactive: {
    run: (p) => {
      p.setMe(() => meResponse({ ...ME_USER, active: false }));
      return send(p);
    },
  },
  not_registered: { run: (p) => send(p, { path: REISSUE }) },
  not_found: { run: (p) => send(p, { path: "/api/v1/nope" }) },
  method_not_allowed: {
    headers: { allow: "POST" },
    run: (p) => send(p, { method: "GET" }),
  },
  body_too_large: {
    run: (p) =>
      send(p, { body: JSON.stringify({ apiKey: "a".repeat(5 * 1024) }) }),
  },
  unsupported_media: { run: (p) => send(p, { type: "text/plain" }) },
  rate_limited: {
    headers: { "retry-after": "60" },
    run: async (p) => {
      for (let i = 0; i < 10; i++) await send(p, { path: STATUS });
      return send(p, { path: STATUS });
    },
  },
  internal: {
    run: (p) => {
      vi.spyOn(p.vault, "upsertKey").mockRejectedValue(
        new VaultIntegrityError(),
      );
      return send(p);
    },
    check: (p) =>
      expect(
        p.logs.map((line) => JSON.parse(line) as { event?: string }),
      ).toContainEqual(
        expect.objectContaining({ event: "vault_integrity_failure" }),
      ),
  },
  dcm_unavailable: {
    run: (p) => {
      p.setMe(() => jsonResponse({ message: "down" }, 500));
      return send(p);
    },
  },
  vault_unavailable: {
    headers: { "retry-after": "5" },
    run: (p) => {
      vi.spyOn(p.vault, "status").mockRejectedValue(
        new VaultUnavailableError(),
      );
      return send(p, { path: STATUS });
    },
  },
};

/** P11: on every /api response. */
function expectHardened(res: RawResponse, where: string) {
  expect(res.headers["cache-control"], where).toBe("no-store");
  expect(res.headers["referrer-policy"], where).toBe("no-referrer");
  expect(res.headers["x-content-type-options"], where).toBe("nosniff");
  expect(res.headers["set-cookie"], where).toBeUndefined();
  const cors = Object.keys(res.headers).filter((h) =>
    h.startsWith("access-control-"),
  );
  expect(cors, where).toEqual([]);
}

describe("P10: error contract", () => {
  it("reads 13 rows from the spec, and every row has a trigger", () => {
    expect(TABLE).toHaveLength(13);
    expect(TABLE.map((row) => row.code).sort()).toEqual(
      Object.keys(TRIGGERS).sort(),
    );
  });

  it.each(TABLE)(
    "$status $code: the exact body and headers",
    async ({ status, code, message }) => {
      const p = await start();
      const trigger = TRIGGERS[code]!;
      const res = await trigger.run(p);
      expect(res.status).toBe(status);
      expect(res.headers["content-type"]).toBe(
        "application/json; charset=utf-8",
      );
      expect(res.body).toBe(JSON.stringify({ error: { code, message } }));
      expect(res.body).not.toContain("jsonrpc");
      for (const [name, value] of Object.entries(trigger.headers ?? {}))
        expect(res.headers[name]).toBe(value);
      expectHardened(res, code);
      trigger.check?.(p);
    },
  );

  it("an unexpected error (not a vault error) is also a 500 internal, logged without the integrity event", async () => {
    const p = await start();
    vi.spyOn(p.vault, "revoke").mockRejectedValue(new Error("boom"));
    const res = await send(p, { path: REVOKE });
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body)).toEqual({
      error: { code: "internal", message: "Something went wrong." },
    });
    expect(p.logs.join("\n")).not.toContain("vault_integrity_failure");
  });

  it("the one exception: a foreign Origin gets the transport's JSON-RPC 403", async () => {
    const p = await start();
    const res = await send(p, { headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Forbidden" },
      id: null,
    });
    expect(p.dcmRequests).toEqual([]);
  });

  it("so does a foreign Host", async () => {
    const p = await start();
    const res = await send(p, { headers: { host: "evil.example" } });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({ jsonrpc: "2.0" });
  });
});

describe("P11: browser hardening", () => {
  it("OPTIONS on each path is a 405 with Allow: POST and no CORS headers", async () => {
    const p = await start({ limits: { perIp: 1000 } });
    for (const path of PATHS) {
      const res = await send(p, {
        method: "OPTIONS",
        path,
        type: null,
        headers: {
          origin: new URL(p.url).origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });
      expect(res.status, path).toBe(405);
      expect(res.headers.allow, path).toBe("POST");
      expectHardened(res, `OPTIONS ${path}`);
    }
  });

  it("every success response is hardened too, including the ones that carry mcpUrl", async () => {
    const p = await start({ limits: { perIp: 1000 } });
    const flow: Array<[string, string, number]> = [
      ["status (none)", STATUS, 200],
      ["register", REGISTER, 201],
      ["replace", REGISTER, 200],
      ["status", STATUS, 200],
      ["reissue", REISSUE, 200],
      ["revoke", REVOKE, 200],
    ];
    for (const [name, path, status] of flow) {
      const res = await send(p, { path });
      expect(res.status, name).toBe(status);
      expect(res.body, name).not.toContain("jsonrpc");
      expectHardened(res, name);
    }
  });
});
