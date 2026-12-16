import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { tokenInput } from "../src/shared/access-tokens";
import { readJson, type Api } from "./api";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { accessTokens, user } from "./db/schema";

export { tokenScopes } from "../src/shared/access-tokens";

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export const authenticateToken = (
  rawToken: string
): { user: SessionUser; scopes: string[] } | null => {
  if (!/^mise_[A-Za-z0-9_-]{43}$/.test(rawToken)) return null;
  const row = db
    .select({
      id: accessTokens.id,
      scopes: accessTokens.scopes,
      expiresAt: accessTokens.expiresAt,
      lastUsedAt: accessTokens.lastUsedAt,
      owner: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    })
    .from(accessTokens)
    .innerJoin(user, eq(accessTokens.userId, user.id))
    .where(eq(accessTokens.digest, digest(rawToken)))
    .get();
  const now = new Date();
  if (!row || (row.expiresAt && row.expiresAt <= now)) return null;

  // A single agent interaction can make many calls. Avoid writing on every one.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= 60_000) {
    db.update(accessTokens)
      .set({ lastUsedAt: now })
      .where(eq(accessTokens.id, row.id))
      .run();
  }
  return { user: row.owner, scopes: row.scopes };
};

export const registerTokens = (api: Api) => {
  api.get("/tokens", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(
      db
        .select({
          id: accessTokens.id,
          name: accessTokens.name,
          scopes: accessTokens.scopes,
          createdAt: accessTokens.createdAt,
          lastUsedAt: accessTokens.lastUsedAt,
          expiresAt: accessTokens.expiresAt,
        })
        .from(accessTokens)
        .where(eq(accessTokens.userId, c.get("user").id))
        .orderBy(desc(accessTokens.createdAt))
        .all()
    );
  });

  api.post("/tokens", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? ""))
      return c.json({ error: "Expected JSON" }, 415);
    const parsed = tokenInput.safeParse(await readJson(c.req.raw));
    if (!parsed.success)
      return c.json(
        { error: "Check the token name, permissions and expiry" },
        400
      );
    const { name, scopes, expiresInDays } = parsed.data;
    const token = "mise_" + randomBytes(32).toString("base64url");
    const now = new Date();
    db.insert(accessTokens)
      .values({
        id: crypto.randomUUID(),
        userId: c.get("user").id,
        name,
        digest: digest(token),
        scopes: [...new Set(scopes)],
        createdAt: now,
        expiresAt:
          expiresInDays === null
            ? null
            : new Date(now.getTime() + expiresInDays * 86_400_000),
      })
      .run();
    return c.json({ token }, 201);
  });

  api.delete("/tokens/:id", (c) => {
    const deleted = db
      .delete(accessTokens)
      .where(
        and(
          eq(accessTokens.id, c.req.param("id")),
          eq(accessTokens.userId, c.get("user").id)
        )
      )
      .returning({ id: accessTokens.id })
      .get();
    if (!deleted) return c.json({ error: "Token not found" }, 404);
    return c.json(null);
  });
};

// Even an administrator's integration only needs ordinary recipe visibility.
export const bearerToken = (header: string) => {
  const raw = /^Bearer (\S+)$/i.exec(header)?.[1];
  const token = raw && authenticateToken(raw);
  if (!token) return null;
  return { ...token, user: { ...token.user, role: "member" } };
};
