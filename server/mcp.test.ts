import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tokenScopes, toolScopes } from "../src/shared/access-tokens";

test("scoped REST and MCP access share validation, ownership and revocation", async () => {
  // separate process so the module-level db never touches app data
  const dir = mkdtempSync(join(tmpdir(), "mise-mcp-"));
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import app from "./server/index";
    const server=Bun.serve({...app,hostname:"127.0.0.1",port:0});
    console.log(server.url.href);
  `,
    ],
    {
      env: {
        ...process.env,
        DATA_DIR: dir,
        BETTER_AUTH_URL: "http://localhost:3000",
        NODE_ENV: "test",
      },
      stdout: "pipe",
      stderr: "inherit",
    }
  );
  const client = new Client({ name: "mise-test", version: "1" });
  try {
    const { value } = await child.stdout.getReader().read();
    const base = new TextDecoder().decode(value).trim();
    const request = (
      path: string,
      auth: string,
      body?: unknown,
      method = body ? "POST" : "GET"
    ) =>
      fetch(new URL(path, base), {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(auth.startsWith("mise_")
            ? { Authorization: "Bearer " + auth }
            : { Cookie: auth }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const cookies = (response: Response) =>
      response.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
    const signup = await request("/api/auth/sign-up/email", "", {
      name: "Test",
      email: "test@example.com",
      password: "test-password",
    });
    expect(signup.status).toBe(200);
    const cookie = cookies(signup);
    const issue = async (scopes: readonly string[]) => {
      const response = await request("/api/tokens", cookie, {
        name: "Test",
        expiresInDays: 1,
        scopes,
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { token: string }).token;
    };
    const token = await issue(tokenScopes);
    const expired = await issue(["pantry:read"]);
    const db = new Database(join(dir, "mise.db"));
    db.query("UPDATE access_tokens SET expires_at = 1 WHERE scopes = ?").run(
      JSON.stringify(["pantry:read"])
    );
    db.close();
    expect((await request("/api/pantry", expired)).status).toBe(401);
    const member = {
      name: "Member",
      email: "member@example.com",
      password: "another-password",
    };
    expect((await request("/api/users", cookie, member)).status).toBe(201);
    const signin = await request("/api/auth/sign-in/email", "", member);
    const other = cookies(signin);
    expect(await (await request("/api/tokens", other)).json()).toEqual([]);
    const privateRecipe = (await (
      await request("/api/recipes", other, { title: "Member private recipe" })
    ).json()) as { id: string };
    expect(privateRecipe.id).toBeTruthy();
    expect(
      (await request("/api/recipes/" + privateRecipe.id, token)).status
    ).toBe(404);
    expect(
      (
        await request("/api/plan", token, {
          day: "2027-01-01",
          slot: "lunch",
          recipeId: privateRecipe.id,
        })
      ).status
    ).toBe(404);
    const writer = await issue(["pantry:write"]);
    expect((await request("/api/tokens", token)).status).toBe(403);
    expect((await request("/api/users", token)).status).toBe(403);
    expect((await request("/api/pantry", writer)).status).toBe(403);
    expect((await request("/mcp", cookie)).status).toBe(401);
    expect((await request("/mcp", token)).status).toBe(405);
    expect(
      (
        await fetch(new URL("/mcp", base), {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            Origin: "https://evil.example",
          },
        })
      ).status
    ).toBe(403);
    expect(
      await (
        await request("/api/pantry", writer, {
          name: "Rice",
          amount: "2",
          unit: "cups",
        })
      ).json()
    ).toEqual({ ok: true });
    const connect = (c: Client, pat: string) =>
      c.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", base), {
          requestInit: { headers: { Authorization: "Bearer " + pat } },
        })
      );
    const restricted = new Client({ name: "writer", version: "1" });
    await connect(restricted, writer);
    expect(
      (await restricted.listTools()).tools.every(
        (t) => t.name.includes("pantry") && !t.annotations?.readOnlyHint
      )
    ).toBe(true);
    expect((await restricted.callTool({ name: "list_pantry" })).isError).toBe(
      true
    );
    await restricted.close();
    await connect(client, token);
    const listedTools = (await client.listTools()).tools.map((t) => t.name);
    expect(listedTools).toEqual(Object.keys(toolScopes));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBeFalsy();
      const content = result.content as { text: string }[];
      return JSON.parse(content[0].text);
    };
    const [rice] = await call("list_pantry");
    expect(rice.amount).toBe("2");
    await call("update_pantry_item", { id: rice.id, expiresOn: "2027-01-20" });
    expect(await (await request("/api/pantry", cookie)).json()).toMatchObject([
      { name: "Rice", amount: "2", expiresOn: "2027-01-20" },
    ]);
    const recipe = await call("create_recipe", {
      title: "Rice bowl",
      ingredients: [{ name: "Rice" }, { name: "Avocado" }],
    });
    expect(recipe.visibility).toBe("private");
    expect(recipe).not.toHaveProperty("shareToken");
    const found = await call("search_recipes", { query: "bowl" });
    expect(found).toMatchObject({
      results: [{ id: recipe.id, title: "Rice bowl" }],
      remaining: 0,
    });
    expect(found.results[0]).not.toHaveProperty("shareToken");
    const day = "2027-01-19";
    const meal = { day, slot: "dinner", recipeId: recipe.id };
    expect(
      (
        await client.callTool({
          name: "schedule_meal",
          arguments: { ...meal, day: "2027-02-30" },
        })
      ).isError
    ).toBe(true);
    expect(
      (await request("/api/plan", cookie, { ...meal, day: "2027-02-30" }))
        .status
    ).toBe(400);
    const { id } = await call("schedule_meal", meal);
    expect(
      (
        await client.callTool({
          name: "reschedule_meal",
          arguments: { id, bogus: true },
        })
      ).isError
    ).toBe(true);
    expect(await call("get_meal_plan", { from: day, to: day })).toMatchObject([
      { id, title: recipe.title },
    ]);
    await call("remove_meal", { id });
    expect(await call("get_meal_plan", { from: day, to: day })).toEqual([]);
    await call("add_missing_ingredients", { recipeId: recipe.id });
    expect(await call("get_shopping_list")).toMatchObject([
      { name: "Avocado" },
    ]);
    const tokens = (await (await request("/api/tokens", cookie)).json()) as {
      id: string;
    }[];
    expect(JSON.stringify(tokens)).not.toContain(token);
    for (const row of tokens)
      expect(
        (await request("/api/tokens/" + row.id, cookie, undefined, "DELETE"))
          .status
      ).toBe(200);
    expect((await request("/api/pantry", token)).status).toBe(401);
    expect((await request("/mcp", token, {})).status).toBe(401);
  } finally {
    await client.close();
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
