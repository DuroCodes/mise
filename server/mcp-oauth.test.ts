import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tokenScopes } from "../src/shared/access-tokens";

const pkcePair = () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

const extractCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const spawnServer = async () => {
  const dir = mkdtempSync(join(tmpdir(), "mise-mcp-oauth-"));
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
      const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
      const port = probe.port;
      probe.stop(true);
      process.env.BETTER_AUTH_URL = "http://127.0.0.1:" + port;
      process.env.PORT = String(port);
      const { default: app } = await import("./server/index");
      const server = Bun.serve({ ...app, hostname: "127.0.0.1", port });
      console.log(server.url.origin);
      `,
    ],
    {
      env: {
        ...process.env,
        DATA_DIR: dir,
        NODE_ENV: "test",
      },
      stdout: "pipe",
      stderr: "inherit",
    }
  );
  const { value } = await child.stdout.getReader().read();
  const origin = new TextDecoder().decode(value).trim();
  return {
    dir,
    origin,
    cleanup: async () => {
      child.kill();
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

test("MCP OAuth 2.1 discovery, DCR, consent, JWT/opaque tokens, revocation, and PAT coexistence", async () => {
  const { origin, cleanup } = await spawnServer();
  const clients: Client[] = [];
  const connectMcp = async (token: string, originHeader?: string) => {
    const client = new Client({ name: "oauth-test", version: "1.0.0" });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", origin), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${token}`,
            ...(originHeader ? { Origin: originHeader } : {}),
          },
        },
      })
    );
    return client;
  };

  try {
    // 1. Discovery metadata endpoints (RFC 9728 + RFC 8414) + CORS
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const res = await fetch(`${origin}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const body = (await res.json()) as {
        resource: string;
        authorization_servers: string[];
        bearer_methods_supported: string[];
        scopes_supported: string[];
      };
      expect(body.resource).toBe(`${origin}/mcp`);
      expect(body.authorization_servers).toEqual([origin]);
      expect(body.bearer_methods_supported).toEqual(["header"]);
      expect(body.scopes_supported).toEqual([...tokenScopes]);
    }

    const asRes = await fetch(
      `${origin}/.well-known/oauth-authorization-server`
    );
    expect(asRes.status).toBe(200);
    expect(asRes.headers.get("access-control-allow-origin")).toBe("*");
    const asMeta = (await asRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      jwks_uri: string;
      code_challenge_methods_supported: string[];
      grant_types_supported: string[];
    };
    expect(asMeta.issuer).toBe(origin);
    expect(asMeta.authorization_endpoint).toBe(
      `${origin}/api/auth/oauth2/authorize`
    );
    expect(asMeta.token_endpoint).toBe(`${origin}/api/auth/oauth2/token`);
    expect(asMeta.registration_endpoint).toBe(
      `${origin}/api/auth/oauth2/register`
    );
    expect(asMeta.jwks_uri).toBe(`${origin}/api/auth/jwks`);
    expect(asMeta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(asMeta.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ]);

    const preflightWellKnown = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
      { method: "OPTIONS" }
    );
    expect(preflightWellKnown.status).toBe(204);
    expect(preflightWellKnown.headers.get("access-control-allow-origin")).toBe(
      "*"
    );

    expect((await fetch(`${origin}/.well-known/unknown-doc`)).status).toBe(404);

    // 2. Unauthenticated & invalid 401 WWW-Authenticate challenges on /mcp
    const unauthPost = await fetch(`${origin}/mcp`, { method: "POST" });
    expect(unauthPost.status).toBe(401);
    const unauthChallenge = unauthPost.headers.get("www-authenticate") ?? "";
    expect(unauthChallenge).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
    );
    expect(unauthChallenge).toContain('scope="');
    expect(unauthChallenge).not.toContain('error="invalid_token"');

    const unauthGet = await fetch(`${origin}/mcp`, { method: "GET" });
    expect(unauthGet.status).toBe(401);
    expect(unauthGet.headers.get("www-authenticate")).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
    );

    const invalidBearer = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer not-a-valid-token" },
    });
    expect(invalidBearer.status).toBe(401);
    const invalidChallenge =
      invalidBearer.headers.get("www-authenticate") ?? "";
    expect(invalidChallenge).toContain('error="invalid_token"');
    expect(invalidChallenge).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
    );

    // 3. Set up admin + member accounts & sample data
    const adminSignup = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Admin",
        email: "admin@example.com",
        password: "admin-password",
      }),
    });
    expect(adminSignup.status).toBe(200);
    const adminCookie = extractCookies(adminSignup);

    expect(
      (
        await fetch(`${origin}/api/pantry`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: adminCookie,
          },
          body: JSON.stringify({
            name: "Olive oil",
            amount: "1",
            unit: "bottle",
          }),
        })
      ).status
    ).toBe(201);

    const memberCreds = {
      name: "Member",
      email: "member@example.com",
      password: "member-password",
    };
    expect(
      (
        await fetch(`${origin}/api/users`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie },
          body: JSON.stringify(memberCreds),
        })
      ).status
    ).toBe(201);
    const memberSignin = await fetch(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(memberCreds),
    });
    const memberCookie = extractCookies(memberSignin);

    // Non-admin cannot access Better Auth admin OAuth resource endpoints
    expect(
      (
        await fetch(`${origin}/api/auth/admin/oauth2/resources`, {
          headers: { Cookie: memberCookie },
        })
      ).status
    ).toBe(403);

    const memberRecipe = (await (
      await fetch(`${origin}/api/recipes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: memberCookie },
        body: JSON.stringify({
          title: "Secret Member Recipe",
          visibility: "private",
        }),
      })
    ).json()) as { id: string };
    expect(memberRecipe.id).toBeTruthy();

    // 4. Dynamic Client Registration (unauthenticated DCR)
    const dcrRedirect = "https://oauth-client.example/callback";
    const dcrRes = await fetch(asMeta.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Gemini Test Client",
        client_uri: "https://oauth-client.example",
        redirect_uris: [dcrRedirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(dcrRes.status).toBe(201);
    const dcrClient = (await dcrRes.json()) as { client_id: string };
    expect(dcrClient.client_id).toBeTruthy();

    // Consent denial redirects back with error=access_denied
    const denyPkce = pkcePair();
    const denyAuthUrl = new URL(asMeta.authorization_endpoint);
    denyAuthUrl.searchParams.set("response_type", "code");
    denyAuthUrl.searchParams.set("client_id", dcrClient.client_id);
    denyAuthUrl.searchParams.set("redirect_uri", dcrRedirect);
    denyAuthUrl.searchParams.set("code_challenge", denyPkce.challenge);
    denyAuthUrl.searchParams.set("code_challenge_method", "S256");
    denyAuthUrl.searchParams.set("scope", "recipes:read");
    denyAuthUrl.searchParams.set("state", "deny-state");
    const denyRedirect = await fetch(denyAuthUrl, {
      headers: { Cookie: adminCookie },
      redirect: "manual",
    });
    expect(denyRedirect.status).toBe(302);
    const denyQuery = new URL(
      denyRedirect.headers.get("location")!,
      origin
    ).search.slice(1);
    const denyRes = (await (
      await fetch(`${origin}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ accept: false, oauth_query: denyQuery }),
      })
    ).json()) as { redirect: boolean; url: string };
    const denyCallback = new URL(denyRes.url);
    expect(denyCallback.searchParams.get("error")).toBe("access_denied");
    expect(denyCallback.searchParams.get("state")).toBe("deny-state");

    // 5. Full unauthenticated -> sign-in -> consent (narrowed scopes) -> token exchange flow
    const pkce = pkcePair();
    const authUrl = new URL(asMeta.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", dcrClient.client_id);
    authUrl.searchParams.set("redirect_uri", dcrRedirect);
    authUrl.searchParams.set("code_challenge", pkce.challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set(
      "scope",
      "recipes:read pantry:read pantry:write offline_access"
    );
    authUrl.searchParams.set("resource", `${origin}/mcp`);
    authUrl.searchParams.set("state", "test-state-1");

    // Unauthenticated request redirects to /login with signed query
    const loginRedirect = await fetch(authUrl, { redirect: "manual" });
    expect(loginRedirect.status).toBe(302);
    const loginLocation = loginRedirect.headers.get("location") ?? "";
    expect(loginLocation).toContain("/login?");
    const loginQuery = new URL(loginLocation, origin).search.slice(1);

    // Sign in with oauth_query (same as oauthProviderClient on frontend)
    const signInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        email: "admin@example.com",
        password: "admin-password",
        oauth_query: loginQuery,
      }),
    });
    expect(signInRes.status).toBe(200);
    const oauthSessionCookie = extractCookies(signInRes);
    const signInBody = (await signInRes.json()) as {
      redirect?: boolean;
      url?: string;
    };
    expect(signInBody.redirect).toBe(true);
    expect(signInBody.url).toContain("/oauth/consent?");
    const consentQuery = new URL(signInBody.url!, origin).search.slice(1);

    // Consent page loads client metadata
    const pubClientRes = await fetch(
      `${origin}/api/auth/oauth2/public-client?client_id=${encodeURIComponent(dcrClient.client_id)}`,
      { headers: { Cookie: oauthSessionCookie } }
    );
    expect(pubClientRes.status).toBe(200);
    expect(await pubClientRes.json()).toMatchObject({
      client_id: dcrClient.client_id,
      client_name: "Gemini Test Client",
    });

    // User grants only recipes:read, pantry:read, offline_access (excluding pantry:write)
    const consentRes = await fetch(`${origin}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: oauthSessionCookie,
      },
      body: JSON.stringify({
        accept: true,
        scope: "recipes:read pantry:read offline_access",
        oauth_query: consentQuery,
      }),
    });
    expect(consentRes.status).toBe(200);
    const consentBody = (await consentRes.json()) as {
      redirect: boolean;
      url: string;
    };
    const callbackUrl = new URL(consentBody.url);
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(dcrRedirect);
    expect(callbackUrl.searchParams.get("state")).toBe("test-state-1");
    const code = callbackUrl.searchParams.get("code");
    expect(code).toBeTruthy();

    // Exchange authorization code for JWT access token + refresh token
    const tokenRes = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        redirect_uri: dcrRedirect,
        client_id: dcrClient.client_id,
        code_verifier: pkce.verifier,
        resource: `${origin}/mcp`,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    expect(tokens.access_token.split(".")).toHaveLength(3);
    expect(tokens.refresh_token).toBeTruthy();

    // 6. Verify OAuth JWT token works on /mcp with strict scope & non-admin enforcement
    const mcpClient = await connectMcp(tokens.access_token);
    const listedTools = (await mcpClient.listTools()).tools.map((t) => t.name);
    expect(listedTools).toEqual([
      "search_recipes",
      "get_recipe",
      "list_pantry",
      "suggest_recipes",
    ]);

    const pantryRes = await mcpClient.callTool({ name: "list_pantry" });
    expect(pantryRes.isError).toBeFalsy();
    const pantryItems = JSON.parse(
      (pantryRes.content as { text: string }[])[0].text
    );
    expect(pantryItems).toMatchObject([{ name: "Olive oil", amount: "1" }]);

    // Write scope was NOT granted -> rejected
    const deniedWrite = await mcpClient.callTool({
      name: "add_pantry_item",
      arguments: { name: "Salt" },
    });
    expect(deniedWrite.isError).toBe(true);

    // Admin invariant: admin's OAuth token CANNOT view another member's private recipe
    const privateLookup = await mcpClient.callTool({
      name: "get_recipe",
      arguments: { id: memberRecipe.id },
    });
    expect(privateLookup.isError).toBe(true);

    // OAuth token CANNOT access /api/tokens, /api/users, or /api/oauth/apps
    for (const restrictedPath of [
      "/api/tokens",
      "/api/users",
      "/api/oauth/apps",
    ]) {
      expect(
        (
          await fetch(`${origin}${restrictedPath}`, {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
          })
        ).status
      ).toBe(401);
    }

    // Origin/CORS: registered client origin allowed; arbitrary origin rejected
    const registeredOptions = await fetch(`${origin}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://oauth-client.example" },
    });
    expect(registeredOptions.status).toBe(204);
    expect(registeredOptions.headers.get("access-control-allow-origin")).toBe(
      "https://oauth-client.example"
    );

    const evilPost = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        Origin: "https://evil.example",
      },
    });
    expect(evilPost.status).toBe(403);

    const registeredClient = await connectMcp(
      tokens.access_token,
      "https://oauth-client.example"
    );
    expect((await registeredClient.listTools()).tools.length).toBe(4);

    // 7. Refresh token rotation produces a new working JWT access token
    const refreshRes = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: dcrClient.client_id,
        resource: `${origin}/mcp`,
      }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(refreshed.access_token.split(".")).toHaveLength(3);
    const refreshedClient = await connectMcp(refreshed.access_token);
    expect((await refreshedClient.listTools()).tools.length).toBe(4);

    // 8. Connected Apps Settings API + immediate revocation of active JWT & refresh tokens
    const appsRes = await fetch(`${origin}/api/oauth/apps`, {
      headers: { Cookie: adminCookie },
    });
    expect(appsRes.status).toBe(200);
    const connectedApps = (await appsRes.json()) as {
      id: string;
      clientId: string;
      name: string;
      scopes: string[];
    }[];
    expect(connectedApps).toHaveLength(1);
    expect(connectedApps[0]).toMatchObject({
      clientId: dcrClient.client_id,
      name: "Gemini Test Client",
      scopes: ["recipes:read", "pantry:read"],
    });

    expect(
      (
        await fetch(`${origin}/api/oauth/apps/${connectedApps[0].id}`, {
          method: "DELETE",
          headers: { Cookie: adminCookie },
        })
      ).status
    ).toBe(200);

    // Active JWT is immediately rejected after revocation
    const afterRevoke = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${refreshed.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.headers.get("www-authenticate")).toContain(
      'error="invalid_token"'
    );

    // Refresh token is also revoked
    const refreshAfterRevoke = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshed.refresh_token,
        client_id: dcrClient.client_id,
        resource: `${origin}/mcp`,
      }),
    });
    expect(refreshAfterRevoke.status).toBe(400);

    // 9. Pre-registered confidential OAuth client + opaque token (without RFC 8707 `resource`)
    const preregRedirect = "https://prereg.example/oauth/callback";
    const createClientRes = await fetch(`${origin}/api/oauth/clients`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        name: "Pre-registered Gemini",
        redirectUri: preregRedirect,
        authMethod: "client_secret_basic",
      }),
    });
    expect(createClientRes.status).toBe(201);
    const prereg = (await createClientRes.json()) as {
      clientId: string;
      clientSecret: string;
    };
    expect(prereg.clientId).toBeTruthy();
    expect(prereg.clientSecret).toBeTruthy();

    const pkce2 = pkcePair();
    const preregAuthUrl = new URL(asMeta.authorization_endpoint);
    preregAuthUrl.searchParams.set("response_type", "code");
    preregAuthUrl.searchParams.set("client_id", prereg.clientId);
    preregAuthUrl.searchParams.set("redirect_uri", preregRedirect);
    preregAuthUrl.searchParams.set("code_challenge", pkce2.challenge);
    preregAuthUrl.searchParams.set("code_challenge_method", "S256");
    preregAuthUrl.searchParams.set("scope", "pantry:read");

    const preregConsentRedirect = await fetch(preregAuthUrl, {
      headers: { Cookie: adminCookie },
      redirect: "manual",
    });
    expect(preregConsentRedirect.status).toBe(302);
    const preregConsentQuery = new URL(
      preregConsentRedirect.headers.get("location")!,
      origin
    ).search.slice(1);

    const preregConsent = (await (
      await fetch(`${origin}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          accept: true,
          scope: "pantry:read",
          oauth_query: preregConsentQuery,
        }),
      })
    ).json()) as { url: string };
    const preregCode = new URL(preregConsent.url).searchParams.get("code")!;

    const basicHeader =
      "Basic " +
      Buffer.from(`${prereg.clientId}:${prereg.clientSecret}`).toString(
        "base64"
      );
    const opaqueTokenRes = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: preregCode,
        redirect_uri: preregRedirect,
        code_verifier: pkce2.verifier,
      }),
    });
    expect(opaqueTokenRes.status).toBe(200);
    const opaqueTokens = (await opaqueTokenRes.json()) as {
      access_token: string;
    };
    // Omitting `resource` issues an opaque access token
    expect(opaqueTokens.access_token.split(".")).toHaveLength(1);

    const opaqueClient = await connectMcp(opaqueTokens.access_token);
    expect((await opaqueClient.listTools()).tools.map((t) => t.name)).toEqual([
      "list_pantry",
    ]);

    // Deleting pre-registered client immediately invalidates its opaque token
    expect(
      (
        await fetch(
          `${origin}/api/oauth/clients/${encodeURIComponent(prereg.clientId)}`,
          { method: "DELETE", headers: { Cookie: adminCookie } }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${origin}/mcp`, {
          method: "POST",
          headers: { Authorization: `Bearer ${opaqueTokens.access_token}` },
        })
      ).status
    ).toBe(401);

    // 10. Regression: existing `mise_...` PATs still work for BOTH /mcp and /api
    const patRes = await fetch(`${origin}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        name: "CLI PAT",
        scopes: ["pantry:read"],
        expiresInDays: 7,
      }),
    });
    expect(patRes.status).toBe(201);
    const { token: pat } = (await patRes.json()) as { token: string };
    expect(pat.startsWith("mise_")).toBe(true);

    // PAT works on /api
    const apiPantry = await fetch(`${origin}/api/pantry`, {
      headers: { Authorization: `Bearer ${pat}` },
    });
    expect(apiPantry.status).toBe(200);
    expect(await apiPantry.json()).toMatchObject([{ name: "Olive oil" }]);

    // PAT blocked from /api/oauth/* management endpoints
    expect(
      (
        await fetch(`${origin}/api/oauth/apps`, {
          headers: { Authorization: `Bearer ${pat}` },
        })
      ).status
    ).toBe(403);

    // PAT works on /mcp
    const patMcp = await connectMcp(pat);
    expect((await patMcp.listTools()).tools.map((t) => t.name)).toEqual([
      "list_pantry",
    ]);
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    await cleanup();
  }
}, 20000);
