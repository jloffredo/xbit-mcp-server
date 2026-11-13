import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DcmClient } from "../dcm-client.js";
import {
  READ_ONLY,
  idSchema,
  paginationQuery,
  paginationShape,
  toResult,
} from "./shared.js";

interface ListAndGet {
  /** List tool suffix, e.g. "agencies". */
  plural: string;
  /** Get tool suffix, e.g. "agency". */
  singular: string;
  /** API path, e.g. "/api/v1/agency". */
  path: string;
  /** Human label used in titles, descriptions and 404s. */
  noun: string;
  nounPlural: string;
}

/** A paginated list tool plus a get-by-id tool over one DCM resource. */
function registerListAndGet(
  server: McpServer,
  dcm: DcmClient,
  { plural, singular, path, noun, nounPlural }: ListAndGet,
) {
  server.registerTool(
    `xbit_list_${plural}`,
    {
      title: `List ${nounPlural}`,
      description: `List DCM ${nounPlural} visible to the current user, one page at a time.`,
      inputSchema: paginationShape,
      annotations: READ_ONLY,
    },
    async (page) => toResult(() => dcm.get(path, paginationQuery(page))),
  );

  server.registerTool(
    `xbit_get_${singular}`,
    {
      title: `Get ${noun}`,
      description: `Fetch one DCM ${noun} by its numeric id.`,
      inputSchema: { id: idSchema },
      annotations: READ_ONLY,
    },
    async ({ id }) =>
      toResult(() => dcm.get(`${path}/${id}`), {
        entity: noun,
        ref: `id ${id}`,
      }),
  );
}

export function registerAdminTools(server: McpServer, dcm: DcmClient) {
  server.registerTool(
    "xbit_list_users",
    {
      title: "List users",
      description:
        "List DCM users, one page at a time. Pass roleId to list only users with that role (role ids come from xbit_get_lookup kind=roles).",
      inputSchema: {
        ...paginationShape,
        roleId: idSchema.optional().describe("Numeric DCM role id."),
      },
      annotations: READ_ONLY,
    },
    async ({ roleId, ...page }) =>
      toResult(() =>
        dcm.get(
          roleId === undefined
            ? "/api/v1/user"
            : `/api/v1/user/by-role/${roleId}`,
          paginationQuery(page),
        ),
      ),
  );

  server.registerTool(
    "xbit_get_user",
    {
      title: "Get user",
      description: "Fetch one DCM user by numeric id.",
      inputSchema: { id: idSchema },
      annotations: READ_ONLY,
    },
    async ({ id }) =>
      toResult(() => dcm.get(`/api/v1/user/${id}`), {
        entity: "user",
        ref: `id ${id}`,
      }),
  );

  registerListAndGet(server, dcm, {
    plural: "agencies",
    singular: "agency",
    path: "/api/v1/agency",
    noun: "agency",
    nounPlural: "agencies",
  });
  registerListAndGet(server, dcm, {
    plural: "assets",
    singular: "asset",
    path: "/api/v1/asset",
    noun: "asset",
    nounPlural: "assets",
  });
  registerListAndGet(server, dcm, {
    plural: "grants",
    singular: "grant",
    path: "/api/v1/grant",
    noun: "government grant",
    nounPlural: "government grants",
  });
  registerListAndGet(server, dcm, {
    plural: "forensic_tools",
    singular: "forensic_tool",
    path: "/api/v1/forensic-tool",
    noun: "forensic tool",
    nounPlural: "forensic tools",
  });

  server.registerTool(
    "xbit_list_logs",
    {
      title: "List API audit logs",
      description:
        "List DCM API audit log entries, one page at a time, optionally filtered by HTTP method, request URL or user id.",
      inputSchema: {
        ...paginationShape,
        method: z
          .string()
          .min(1)
          .optional()
          .describe("HTTP method to filter by, e.g. GET or POST."),
        url: z
          .string()
          .min(1)
          .optional()
          .describe("Request URL to filter by, e.g. /api/v1/case."),
        userId: z
          .string()
          .min(1)
          .optional()
          .describe("DCM user id to filter by."),
      },
      annotations: READ_ONLY,
    },
    async ({ method, url, userId, ...page }) =>
      toResult(() =>
        dcm.get("/api/v1/log", {
          ...paginationQuery(page),
          method,
          url,
          "user-id": userId,
        }),
      ),
  );
}
