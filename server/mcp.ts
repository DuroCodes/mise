import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { operations, redactSecrets } from "./operations";
import { bearerToken } from "./tokens";
import type { Recipe } from "../src/shared/recipe";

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

export async function handleMcp(request: Request) {
  const origin = request.headers.get("Origin");
  const expected = process.env.BETTER_AUTH_URL || request.url;
  if (origin && origin !== new URL(expected).origin)
    return new Response(null, { status: 403 });
  const token = bearerToken(request.headers.get("Authorization") ?? "");
  if (!token)
    return new Response(null, {
      status: 401,
      headers: { "WWW-Authenticate": "Bearer" },
    });
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  // Stateless transport: each request (including tools/call) rechecks the PAT.
  const available = tools.filter(({ op }) => op.allowed(token.scopes));
  const server = new Server(
    { name: "mise", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: available.map((t) => t.definition),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const op = available.find((t) => t.op.name === params.name)?.op;
    if (!op)
      return {
        isError: true,
        content: [{ type: "text", text: "Tool unavailable" }],
      };
    const { status, body } = op.execute(
      token.user,
      params.arguments ?? {},
      token.scopes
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
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
