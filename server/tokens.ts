import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { tokenInput, type TokenScope } from "../src/shared/access-tokens";
import { readJson, type Api } from "./api";
import { db } from "./db";
import { accessTokens, user } from "./db/schema";

const bearerPattern = /^Bearer (mise_[A-Za-z0-9_-]{43})$/i;
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

// pats never inherit admin recipe visibility
export const bearerToken = (header: string | undefined) => {
  const raw = header && bearerPattern.exec(header)?.[1];
  if (!raw?.startsWith("mise_")) return null;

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
      },
    })
    .from(accessTokens)
    .innerJoin(user, eq(accessTokens.userId, user.id))
    .where(eq(accessTokens.digest, digest(raw)))
    .get();

  const now = Date.now();
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= now)) return null;

  // throttle lastUsedAt writes; agents call often
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() >= 60_000) {
    db.update(accessTokens)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(accessTokens.id, row.id))
      .run();
  }

  return {
    user: { ...row.owner, role: "member" as const },
    scopes: new Set<TokenScope>(row.scopes),
  };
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
    const now = Date.now();
    db.insert(accessTokens)
      .values({
        id: crypto.randomUUID(),
        userId: c.get("user").id,
        name,
        digest: digest(token),
        scopes: [...new Set(scopes)],
        createdAt: new Date(now),
        expiresAt:
          expiresInDays === null
            ? null
            : new Date(now + expiresInDays * 86_400_000),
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
