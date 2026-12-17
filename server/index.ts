import { readJson, type ApiEnv } from "./api";
import { bearerToken, registerTokens } from "./tokens";
import { registerOAuth } from "./oauth";
import { registerOperations } from "./operations";
import { handleMcp } from "./mcp";
import { z } from "zod";
import { Hono } from "hono";
import { serveStatic } from "@hono/bun";
import { bodyLimit } from "hono/body-limit";
import { recipeInput } from "../src/shared/recipe";
import { auth, sessionUser, withSignup } from "./auth";
import {
  countUsers,
  deleteRecipe,
  listAllRecipes,
  listTags,
  listUsers,
  emailTaken,
  removeUpload,
  removeUser,
  setUserPassword,
  setUserRole,
  setVisibility,
  toggleFavorite,
  updateRecipe,
  uploadDir,
  uploadInUse,
  dataDir,
} from "./db";
import { importRecipeFromUrl } from "./fetch-recipe";
import {
  acceptInvite,
  createInvite,
  describeInvite,
  listInvites,
  revokeInvite,
  shortenInviteTokens,
} from "./invites";
import { startReminders } from "./push";
import { registerRoutes } from "./routes";
import { seedIfEmpty } from "./seed";
import { isPreviewBot, sharePreviewHtml } from "./share-preview";
import { sharedRecipe, shortenShareTokens } from "./social";
import { imageExtension } from "./uploads";

seedIfEmpty();
shortenShareTokens();
shortenInviteTokens();
startReminders();

const app = new Hono();
const production = process.env.NODE_ENV === "production";

const accountInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email(),
  password: z.string().min(8).max(128),
});

const api = new Hono<ApiEnv>();

const megabytes = (count: number) => count * 1024 * 1024;
const oneMbLimit = bodyLimit({
  maxSize: megabytes(1),
  onError: (context) => context.json({ error: "That is too large" }, 413),
});

const bodyCap = (path: string) => {
  if (path === "/api/admin/restore") return megabytes(512);
  if (path === "/api/import/file") return megabytes(101);
  if (path === "/api/import/page") return megabytes(12);
  if (path === "/api/uploads") return megabytes(9);
  if (path === "/api/ai/recipe" || path === "/api/ai/pantry-photo")
    return megabytes(6);
  return megabytes(1);
};

api.use("*", (c, next) =>
  bodyLimit({
    maxSize: bodyCap(c.req.path),
    onError: (context) => context.json({ error: "That is too large" }, 413),
  })(c, next)
);

api.use("*", async (c, next) => {
  const path = c.req.path;
  if (
    path === "/api/health" ||
    path === "/api/setup" ||
    path.startsWith("/api/share/") ||
    path.startsWith("/api/invite/")
  )
    return next();
  const header = c.req.header("Authorization");
  if (header) {
    const token = bearerToken(header);
    if (!token) return c.json({ error: "Invalid or expired token" }, 401);
    c.set("user", token.user);
    c.set("scopes", token.scopes);
    c.header("Cache-Control", "no-store");
    return next();
  }
  const current = await sessionUser(c.req.raw.headers);
  if (!current) return c.json({ error: "Sign in first" }, 401);
  c.set("user", current);
  return next();
});

registerOperations(api);
// pats only reach the scoped operations registered above
api.use("*", async (c, next) =>
  c.get("scopes") ? c.json({ error: "Sign in with your account" }, 403) : next()
);
registerTokens(api);
registerOAuth(api);

api.get("/health", (c) => c.json({ ok: true }));

api.get("/setup", (c) => c.json({ needed: countUsers() === 0 }));

api.get("/share/:token", (c) => {
  const recipe = sharedRecipe(c.req.param("token"));
  if (!recipe) return c.json({ error: "This link no longer works" }, 404);
  c.header("cache-control", "no-store");
  c.header("x-robots-tag", "noindex");
  return c.json(recipe);
});

api.get("/invite/:token", (c) => {
  const invite = describeInvite(c.req.param("token"));
  c.header("cache-control", "no-store");
  c.header("x-robots-tag", "noindex");
  if (!invite)
    return c.json(
      { error: "This invite link has expired or was already used" },
      404
    );
  return c.json(invite);
});

api.post("/invite/:token", async (c) => {
  const parsed = accountInput.safeParse(await readJson(c.req.raw));
  if (!parsed.success)
    return c.json(
      { error: "Use a name, email, and a password of at least 8 characters" },
      400
    );
  const result = await acceptInvite(c.req.param("token"), parsed.data);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return c.json(null, 201);
});

api.get("/invites", (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  return c.json(listInvites());
});

api.post("/invites", async (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  const parsed = z
    .object({
      note: z.string().trim().max(80).default(""),
      days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7),
    })
    .safeParse(await readJson(c.req.raw));
  if (!parsed.success) return c.json({ error: "Check the invite" }, 400);
  createInvite(c.get("user").id, parsed.data.note, parsed.data.days);
  return c.json(listInvites(), 201);
});

api.delete("/invites/:id", (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  if (!revokeInvite(c.req.param("id")))
    return c.json({ error: "Invite not found" }, 404);
  return c.json(listInvites());
});

api.get("/me", (c) => c.json(c.get("user")));

api.get("/tags", (c) => c.json(listTags(c.get("user").id)));

api.patch("/recipes/:id", async (c) => {
  const parsed = recipeInput.safeParse(await readJson(c.req.raw));
  if (!parsed.success)
    return c.json({ error: "Check the form and try again" }, 400);
  const user = c.get("user");
  const recipe = updateRecipe(
    c.req.param("id"),
    parsed.data,
    user.id,
    user.role === "admin"
  );
  if (!recipe) return c.json({ error: "Recipe not found" }, 404);
  return c.json(recipe);
});

api.delete("/recipes/:id", (c) => {
  const user = c.get("user");
  if (!deleteRecipe(c.req.param("id"), user.id, user.role === "admin"))
    return c.json({ error: "Recipe not found" }, 404);
  return c.json(null);
});

api.get("/admin/recipes", (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  return c.json(listAllRecipes());
});

api.post("/import", async (c) => {
  const body = (await readJson(c.req.raw)) as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url : "";
  const imported = await importRecipeFromUrl(url);
  if (!imported.ok) return c.json({ error: imported.error }, imported.status);
  return c.json({
    ...imported.recipe,
    sourceUrl:
      imported.url.length <= 2000 ? imported.url : imported.recipe.sourceUrl,
    visibility: "private",
  });
});

api.get("/users", (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  return c.json(listUsers());
});

api.post("/users", async (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  const parsed = accountInput.safeParse(await readJson(c.req.raw));
  if (!parsed.success)
    return c.json(
      { error: "Use a name, email, and a password of at least 8 characters" },
      400
    );
  if (emailTaken(parsed.data.email))
    return c.json({ error: "That email is already taken" }, 400);
  try {
    await withSignup(() =>
      auth.api.signUpEmail({
        body: parsed.data,
      })
    );
  } catch (error) {
    const code =
      error &&
      typeof error === "object" &&
      "body" in error &&
      error.body &&
      typeof error.body === "object" &&
      "code" in error.body
        ? String(error.body.code)
        : "";
    if (code.includes("USER_ALREADY_EXISTS"))
      return c.json({ error: "That email is already taken" }, 400);
    return c.json({ error: "Could not add that account" }, 400);
  }
  return c.json(listUsers(), 201);
});

api.patch("/users/:id", async (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  const parsed = z
    .object({
      role: z.enum(["admin", "member"]).optional(),
      password: z.string().min(8).max(128).optional(),
    })
    .refine((value) => value.role !== undefined || value.password !== undefined)
    .safeParse(await readJson(c.req.raw));
  if (!parsed.success)
    return c.json(
      { error: "Check the role and use a password of at least 8 characters" },
      400
    );
  const id = c.req.param("id");
  if (parsed.data.role) {
    if (id === c.get("user").id && parsed.data.role !== c.get("user").role)
      return c.json({ error: "You cannot change your own role" }, 400);
    const result = setUserRole(id, parsed.data.role);
    if (result === "missing")
      return c.json({ error: "That person is not here" }, 404);
    if (result === "last-admin")
      return c.json({ error: "Keep at least one admin" }, 400);
  }
  if (parsed.data.password) {
    const result = await setUserPassword(
      id,
      parsed.data.password,
      id === c.get("user").id
    );
    if (result === "missing")
      return c.json({ error: "That person is not here" }, 404);
  }
  return c.json(listUsers());
});

api.delete("/users/:id", (c) => {
  if (c.get("user").role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  if (c.req.param("id") === c.get("user").id)
    return c.json({ error: "You cannot remove your own account" }, 400);
  const result = removeUser(c.req.param("id"));
  if (result === "missing")
    return c.json({ error: "That person is not here" }, 404);
  if (result === "last-admin")
    return c.json({ error: "Keep at least one admin" }, 400);
  return c.json(null);
});

api.post("/recipes/:id/favorite", (c) => {
  const result = toggleFavorite(c.req.param("id"), c.get("user").id);
  if (!result) return c.json({ error: "Recipe not found" }, 404);
  return c.json(result);
});

api.post("/recipes/:id/visibility", (c) => {
  const user = c.get("user");
  const result = setVisibility(
    c.req.param("id"),
    user.id,
    user.role === "admin"
  );
  if (!result) return c.json({ error: "Recipe not found" }, 404);
  return c.json(result);
});

api.post("/uploads", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "Choose an image" }, 400);
  if (!file.type.startsWith("image/"))
    return c.json({ error: "That file is not an image" }, 400);
  if (file.size > 8 * 1024 * 1024)
    return c.json({ error: "Image must be under 8MB" }, 400);

  const extension = imageExtension(file.type);

  const name = `${crypto.randomUUID()}.${extension}`;
  await Bun.write(`${uploadDir}/${name}`, file);
  return c.json({ url: `/uploads/${name}` }, 201);
});

api.delete("/uploads", async (c) => {
  const body = (await readJson(c.req.raw)) as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url : "";
  if (!url.startsWith("/uploads/"))
    return c.json({ error: "Unknown file" }, 400);
  if (uploadInUse(url))
    return c.json({ error: "That image is still used" }, 409);
  removeUpload(url);
  return c.json(null);
});

registerRoutes(api);

const oauthPublicPaths = new Set([
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/revoke",
  "/api/auth/jwks",
  "/api/auth/.well-known/oauth-authorization-server",
  "/api/auth/.well-known/openid-configuration",
]);

const addPublicCors = (response: Response) => {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, MCP-Protocol-Version, DPoP"
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const wellKnownPaths = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
]);

app.on(["GET", "HEAD", "OPTIONS"], "/.well-known/*", async (c) => {
  const pathname = new URL(c.req.url).pathname;
  if (!wellKnownPaths.has(pathname)) return c.text("Not found", 404);
  if (c.req.method === "OPTIONS")
    return addPublicCors(new Response(null, { status: 204 }));
  const response = await auth.handler(c.req.raw);
  return addPublicCors(response);
});

app.use("/api/auth/admin/*", async (c, next) => {
  const current = await sessionUser(c.req.raw.headers);
  if (!current) return c.json({ error: "Sign in first" }, 401);
  if (current.role !== "admin")
    return c.json({ error: "An admin has to do that" }, 403);
  return next();
});
app.use("/api/auth/*", oneMbLimit);
app.on(
  ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"],
  "/api/auth/*",
  async (c) => {
    const pathname = new URL(c.req.url).pathname;
    const isPublicOAuth = oauthPublicPaths.has(pathname);
    if (c.req.method === "OPTIONS") {
      if (!isPublicOAuth) return new Response(null, { status: 405 });
      return addPublicCors(new Response(null, { status: 204 }));
    }
    const response = await auth.handler(c.req.raw);
    return isPublicOAuth ? addPublicCors(response) : response;
  }
);
app.route("/api", api);
app.all("/mcp", oneMbLimit, (c) => handleMcp(c.req.raw));
app.use("/uploads/*", serveStatic({ root: dataDir }));

/** public origin when sitting behind a reverse proxy (Cloudflare, Caddy, …). */
const publicOrigin = (request: Request) => {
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

/** Discord (and other unfurlers) need OG tags + component embeds in the HTML
 * response. Humans keep the SPA; bots get a tiny server-rendered page. */
app.get("/s/:token", (c, next) => {
  if (!isPreviewBot(c.req.header("user-agent"))) return next();
  const recipe = sharedRecipe(c.req.param("token"));
  if (!recipe) return c.text("Not found", 404);
  const origin = publicOrigin(c.req.raw);
  const pageUrl = `${origin}/s/${c.req.param("token")}`;
  c.header("cache-control", "public, max-age=300");
  c.header("x-robots-tag", "noindex");
  return c.html(sharePreviewHtml(recipe, pageUrl, origin));
});

if (production) {
  // the service worker and manifest must never be cached (by browsers or a
  // CDN like Cloudflare), or phones keep running an old version for hours.
  app.use("/*", async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    if (path === "/sw.js" || path === "/manifest.webmanifest" || path === "/")
      c.header("cache-control", "no-cache");
  });
  app.use("/assets/*", serveStatic({ root: "./dist" }));
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ path: "./dist/index.html" }));
}

const port = Number(process.env.PORT ?? (production ? 3000 : 3001));

export default {
  port,
  hostname: process.env.HOST ?? "0.0.0.0",
  maxRequestBodySize: 512 * 1024 * 1024,
  fetch: app.fetch,
};
