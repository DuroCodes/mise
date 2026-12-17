import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { tokenScopes, type TokenScope } from "../src/shared/access-tokens";
import { readJson, type Api } from "./api";
import { auth, oauthScopes } from "./auth";
import { db } from "./db";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "./db/schema";

const validScopeSet = new Set<string>(tokenScopes);

export const parseStringArray = (
  value: string | readonly string[] | null | undefined
): string[] => {
  if (!value) return [];
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed))
        return parsed.filter(
          (item): item is string => typeof item === "string"
        );
    } catch {
      return value.split(/\s+/).filter(Boolean);
    }
  }
  return [];
};

export const filterTokenScopes = (
  scopes: string | readonly string[] | null | undefined
): TokenScope[] => {
  const unique = new Set<TokenScope>();
  for (const scope of parseStringArray(scopes)) {
    if (validScopeSet.has(scope)) unique.add(scope as TokenScope);
  }
  return [...unique];
};

const originOf = (raw: string | null | undefined) => {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.origin === "null" ? null : parsed.origin;
  } catch {
    return null;
  }
};

export const isRegisteredClientOrigin = (origin: string) => {
  const rows = db
    .select({
      uri: oauthClient.uri,
      redirectUris: oauthClient.redirectUris,
      disabled: oauthClient.disabled,
    })
    .from(oauthClient)
    .all();
  for (const row of rows) {
    if (row.disabled) continue;
    if (originOf(row.uri) === origin) return true;
    for (const redirectUri of parseStringArray(row.redirectUris)) {
      if (originOf(redirectUri) === origin) return true;
    }
  }
  return false;
};

const oauthClientInput = z.object({
  name: z.string().trim().min(1).max(80),
  redirectUri: z.url().max(2000),
  authMethod: z
    .enum(["client_secret_basic", "client_secret_post", "none"])
    .default("client_secret_basic"),
});

export const registerOAuth = (api: Api) => {
  api.get("/oauth/apps", (c) => {
    c.header("Cache-Control", "no-store");
    const rows = db
      .select({
        id: oauthConsent.id,
        clientId: oauthConsent.clientId,
        scopes: oauthConsent.scopes,
        createdAt: oauthConsent.createdAt,
        updatedAt: oauthConsent.updatedAt,
        name: oauthClient.name,
        uri: oauthClient.uri,
      })
      .from(oauthConsent)
      .innerJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
      .where(eq(oauthConsent.userId, c.get("user").id))
      .orderBy(desc(oauthConsent.updatedAt), desc(oauthConsent.createdAt))
      .all();

    return c.json(
      rows.map((row) => ({
        id: row.id,
        clientId: row.clientId,
        name: row.name?.trim() || row.clientId,
        uri: row.uri ?? null,
        scopes: filterTokenScopes(row.scopes),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }))
    );
  });

  api.delete("/oauth/apps/:id", (c) => {
    const userId = c.get("user").id;
    const consent = db
      .select({ id: oauthConsent.id, clientId: oauthConsent.clientId })
      .from(oauthConsent)
      .where(
        and(
          eq(oauthConsent.id, c.req.param("id")),
          eq(oauthConsent.userId, userId)
        )
      )
      .get();
    if (!consent) return c.json({ error: "Connected app not found" }, 404);

    db.transaction((tx) => {
      tx.delete(oauthConsent)
        .where(
          and(eq(oauthConsent.id, consent.id), eq(oauthConsent.userId, userId))
        )
        .run();
      tx.delete(oauthAccessToken)
        .where(
          and(
            eq(oauthAccessToken.clientId, consent.clientId),
            eq(oauthAccessToken.userId, userId)
          )
        )
        .run();
      tx.delete(oauthRefreshToken)
        .where(
          and(
            eq(oauthRefreshToken.clientId, consent.clientId),
            eq(oauthRefreshToken.userId, userId)
          )
        )
        .run();
    });
    return c.json(null);
  });

  api.get("/oauth/clients", (c) => {
    c.header("Cache-Control", "no-store");
    const rows = db
      .select({
        id: oauthClient.id,
        clientId: oauthClient.clientId,
        name: oauthClient.name,
        redirectUris: oauthClient.redirectUris,
        tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
        createdAt: oauthClient.createdAt,
      })
      .from(oauthClient)
      .where(eq(oauthClient.userId, c.get("user").id))
      .orderBy(desc(oauthClient.createdAt))
      .all();

    return c.json(
      rows.map((row) => ({
        id: row.id,
        clientId: row.clientId,
        name: row.name?.trim() || row.clientId,
        redirectUris: parseStringArray(row.redirectUris),
        authMethod: row.tokenEndpointAuthMethod ?? "client_secret_basic",
        createdAt: row.createdAt,
      }))
    );
  });

  api.post("/oauth/clients", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? ""))
      return c.json({ error: "Expected JSON" }, 415);
    const parsed = oauthClientInput.safeParse(await readJson(c.req.raw));
    if (!parsed.success)
      return c.json({ error: "Check the app name and redirect URL" }, 400);
    const { name, redirectUri, authMethod } = parsed.data;
    try {
      const created = await auth.api.createOAuthClient({
        headers: c.req.raw.headers,
        body: {
          client_name: name,
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: authMethod,
          scope: oauthScopes.join(" "),
        },
      });
      return c.json(
        {
          clientId: created.client_id,
          clientSecret: created.client_secret ?? null,
          name: created.client_name ?? name,
          redirectUris: created.redirect_uris ?? [redirectUri],
          authMethod,
        },
        201
      );
    } catch (error) {
      const message =
        error &&
        typeof error === "object" &&
        "body" in error &&
        error.body &&
        typeof error.body === "object" &&
        "error_description" in error.body &&
        typeof error.body.error_description === "string"
          ? error.body.error_description
          : "Could not register that OAuth client";
      return c.json({ error: message }, 400);
    }
  });

  api.delete("/oauth/clients/:clientId", (c) => {
    const deleted = db
      .delete(oauthClient)
      .where(
        and(
          eq(oauthClient.clientId, c.req.param("clientId")),
          eq(oauthClient.userId, c.get("user").id)
        )
      )
      .returning({ id: oauthClient.id })
      .get();
    if (!deleted) return c.json({ error: "OAuth client not found" }, 404);
    return c.json(null);
  });
};
