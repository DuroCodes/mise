import { createHash } from "node:crypto";
import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import { getLocalJwksSource } from "@better-auth/oauth-provider/internal";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { APIError } from "better-auth/api";
import {
  createDpopReplayStore,
  parseAccessTokenAuthorization,
  requestToResourceInput,
  verifyAccessTokenRequest,
} from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { tokenScopes, type TokenScope } from "../src/shared/access-tokens";
import type { Recipe } from "../src/shared/recipe";
import { auth, authOrigin, mcpResource, type SessionUser } from "./auth";
import { db } from "./db";
import { oauthAccessToken, oauthClient, oauthConsent, user } from "./db/schema";
import {
  filterTokenScopes,
  isRegisteredClientOrigin,
  parseStringArray,
} from "./oauth";
import { operations, redactSecrets } from "./operations";
import { bearerToken } from "./tokens";

type McpPrincipal = {
  user: SessionUser;
  scopes: ReadonlySet<TokenScope>;
};

const patHeaderPattern = /^Bearer +mise_/i;

const tools = operations.map((op) => ({
  op,
  definition: {
    name: op.name,
    description: op.description,
    inputSchema: z.toJSONSchema(op.schema, {
      io: "input",
      target: "draft-7",
    }) as Tool["inputSchema"],
    annotations: {
      readOnlyHint: op.method === "GET",
      destructiveHint: op.method === "DELETE" || op.method === "PATCH",
      openWorldHint: false,
    },
  },
}));

const toolByName = new Map<string, (typeof operations)[number]>(
  operations.map((op) => [op.name, op])
);

function summarize(body: unknown) {
  const recipes = body as Recipe[];
  return {
    results: recipes
      .slice(0, 30)
      .map(({ id, title, tags, servings, prepMinutes, cookMinutes }) => ({
        id,
        title,
        tags,
        servings,
        prepMinutes,
        cookMinutes,
      })),
    remaining: Math.max(0, recipes.length - 30),
  };
}

const requestOrigin = (request: Request) => {
  const url = new URL(request.url);
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host");
  if (!host) return url.origin;
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    url.protocol.replace(":", "");
  return `${proto}://${host}`;
};

const isSameOrigin = (origin: string, request: Request) =>
  origin === authOrigin ||
  origin === new URL(request.url).origin ||
  origin === requestOrigin(request);

const isAllowedOrigin = (origin: string, request: Request) =>
  isSameOrigin(origin, request) || isRegisteredClientOrigin(origin);

const withCors = (response: Response, origin: string | null) => {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set(
    "Access-Control-Expose-Headers",
    "WWW-Authenticate, Mcp-Session-Id"
  );
  headers.set("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const invalidTokenError = (message: string) =>
  new APIError("UNAUTHORIZED", {
    message,
    error: "invalid_token",
    error_description: message,
  });

const missingAuthError = () =>
  new APIError("UNAUTHORIZED", {
    message: "missing authorization header",
  });

const challengeResponse = (
  error: unknown,
  request: Request,
  origin: string | null
) => {
  const challenge = createResourceServerChallenge(error, mcpResource, {
    challengeScopes: tokenScopes,
    request,
  });
  if (!challenge) throw error;
  const headers = new Headers(challenge.headers);
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return withCors(
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: challenge.message,
        },
        id: null,
      }),
      {
        status: challenge.statusCode,
        headers,
      }
    ),
    origin
  );
};

const hasActiveConsent = (userId: string, clientId: string) =>
  Boolean(
    db
      .select({ id: oauthConsent.id })
      .from(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, userId),
          eq(oauthConsent.clientId, clientId)
        )
      )
      .get()
  );

const verifyOpaqueOAuthToken = (rawToken: string): McpPrincipal => {
  const hashed = createHash("sha256").update(rawToken).digest("base64url");
  const row = db
    .select({
      clientId: oauthAccessToken.clientId,
      scopes: oauthAccessToken.scopes,
      resources: oauthAccessToken.resources,
      expiresAt: oauthAccessToken.expiresAt,
      revoked: oauthAccessToken.revoked,
      clientDisabled: oauthClient.disabled,
      skipConsent: oauthClient.skipConsent,
      owner: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    })
    .from(oauthAccessToken)
    .innerJoin(user, eq(oauthAccessToken.userId, user.id))
    .innerJoin(oauthClient, eq(oauthAccessToken.clientId, oauthClient.clientId))
    .where(eq(oauthAccessToken.token, hashed))
    .get();

  if (
    !row ||
    row.revoked ||
    row.clientDisabled ||
    !row.expiresAt ||
    row.expiresAt.getTime() <= Date.now()
  )
    throw invalidTokenError("invalid or expired access token");

  const resources = parseStringArray(row.resources);
  if (resources.length && !resources.includes(mcpResource))
    throw invalidTokenError("access token audience mismatch");

  if (!row.skipConsent && !hasActiveConsent(row.owner.id, row.clientId))
    throw invalidTokenError("access token revoked");

  // oauth tokens never inherit admin privileges
  return {
    user: { ...row.owner, role: "member" as const },
    scopes: new Set<TokenScope>(filterTokenScopes(row.scopes)),
  };
};

async function verifyOAuthToken(request: Request): Promise<McpPrincipal> {
  const authorization = parseAccessTokenAuthorization(
    request.headers.get("Authorization")
  );
  if (!authorization?.token) throw missingAuthError();
  if (authorization.scheme === "Unknown")
    throw invalidTokenError("authorization scheme must be Bearer or DPoP");

  // OAuth clients that omit RFC 8707 `resource` receive an opaque access token
  if (authorization.token.split(".").length !== 3) {
    if (authorization.scheme !== "Bearer")
      throw invalidTokenError("invalid access token");
    return verifyOpaqueOAuthToken(authorization.token);
  }

  const authContext = await auth.$context;
  const localJwks = getLocalJwksSource(
    authContext as unknown as Parameters<typeof getLocalJwksSource>[0],
    request
  );
  const payload = await verifyAccessTokenRequest(
    requestToResourceInput(request),
    {
      ...localJwks,
      jwksUrl: `${authContext.baseURL}/jwks`,
      verifyOptions: {
        issuer: authOrigin,
        audience: mcpResource,
        requiredClaims: ["azp"],
      },
      dpop: {
        replayStore: createDpopReplayStore(authContext),
      },
    }
  );

  const userId = typeof payload.sub === "string" ? payload.sub : null;
  const clientId = typeof payload.azp === "string" ? payload.azp : null;
  if (!userId || !clientId) throw invalidTokenError("invalid access token");

  const owner = db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .get();
  const client = db
    .select({
      disabled: oauthClient.disabled,
      skipConsent: oauthClient.skipConsent,
    })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .get();

  if (!owner || !client || client.disabled)
    throw invalidTokenError("invalid access token");
  if (!client.skipConsent && !hasActiveConsent(owner.id, clientId))
    throw invalidTokenError("access token revoked");

  const granted =
    typeof payload.scope === "string"
      ? payload.scope.split(" ").filter(Boolean)
      : [];

  // oauth tokens never inherit admin privileges
  return {
    user: { ...owner, role: "member" as const },
    scopes: new Set<TokenScope>(filterTokenScopes(granted)),
  };
}

export async function handleMcp(request: Request) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    if (origin && !isAllowedOrigin(origin, request))
      return new Response(null, { status: 403 });
    const headers = new Headers({
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Session-Id, DPoP",
      "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
      "Access-Control-Max-Age": "600",
    });
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
    }
    return new Response(null, { status: 204, headers });
  }

  if (origin && !isAllowedOrigin(origin, request))
    return new Response(null, { status: 403 });

  const header = request.headers.get("Authorization") ?? undefined;
  let principal: McpPrincipal;
  if (header && patHeaderPattern.test(header)) {
    if (origin && !isSameOrigin(origin, request))
      return new Response(null, { status: 403 });
    const pat = bearerToken(header);
    if (!pat)
      return challengeResponse(
        invalidTokenError("Invalid or expired token"),
        request,
        origin
      );
    principal = pat;
  } else {
    try {
      principal = await verifyOAuthToken(request);
    } catch (error) {
      return challengeResponse(error, request, origin);
    }
  }

  if (request.method !== "POST")
    return withCors(
      new Response(null, { status: 405, headers: { Allow: "POST" } }),
      origin
    );

  const server = new Server(
    { name: "mise", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.flatMap((t) =>
      t.op.allowed(principal.scopes) ? [t.definition] : []
    ),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const op = toolByName.get(params.name);
    if (!op?.allowed(principal.scopes))
      return {
        isError: true,
        content: [{ type: "text", text: "Tool unavailable" }],
      };
    const { status, body } = op.execute(
      principal.user,
      params.arguments ?? {},
      principal.scopes
    );
    const result =
      status === 200 && op.name === "search_recipes"
        ? summarize(body)
        : (body ?? { ok: true });
    return {
      isError: status >= 400,
      content: [{ type: "text", text: JSON.stringify(result, redactSecrets) }],
    };
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return withCors(await transport.handleRequest(request), origin);
  } finally {
    await server.close();
  }
}
