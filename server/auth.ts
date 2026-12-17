import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { tokenScopes } from "../src/shared/access-tokens";
import { countUsers, dataDir, db } from "./db";
import * as schema from "./db/schema";

const secretFile = `${dataDir}/auth-secret`;

const secret = () => {
  const fromEnv = process.env.BETTER_AUTH_SECRET?.trim();
  if (fromEnv) return fromEnv;
  if (existsSync(secretFile)) return readFileSync(secretFile, "utf8").trim();
  const generated = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
};

const isLoopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "::1" ||
  hostname === "[::1]";

const defaultOrigin =
  process.env.NODE_ENV === "production"
    ? `http://localhost:${process.env.PORT ?? 3000}`
    : "http://localhost:5173";

export const authOrigin = (() => {
  const raw = process.env.BETTER_AUTH_URL?.trim();
  if (!raw) return defaultOrigin;
  try {
    return new URL(raw).origin;
  } catch {
    return defaultOrigin;
  }
})();

export const mcpResource = (() => {
  const url = new URL(authOrigin);
  if (url.protocol === "https:" || isLoopback(url.hostname))
    return `${url.origin}/mcp`;
  return `http://localhost:${process.env.PORT ?? 3000}/mcp`;
})();

export const oauthScopes = [
  "openid",
  "offline_access",
  ...tokenScopes,
] as const;

const trustedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  // phone on the same wifi / tailscale (bun dev exposes vite with --host).
  "http://192.168.*.*:5173",
  "http://10.*.*.*:5173",
  "http://100.*.*.*:5173",
];
if (process.env.BETTER_AUTH_URL)
  trustedOrigins.push(process.env.BETTER_AUTH_URL);

let signupPermits = 0;

export const withSignup = async <T>(run: () => Promise<T>) => {
  signupPermits += 1;
  try {
    return await run();
  } finally {
    signupPermits -= 1;
  }
};

const testMode = process.env.NODE_ENV === "test";

export const auth = betterAuth({
  baseURL: authOrigin,
  secret: secret(),
  trustedOrigins,
  database: drizzleAdapter(db, {
    provider: "sqlite",
    schema,
    camelCase: true,
  }),
  plugins: [
    jwt({
      jwt: {
        issuer: authOrigin,
      },
    }),
    mcp({
      loginPage: "/login",
      consentPage: "/oauth/consent",
      resource: mcpResource,
      scopes: [...oauthScopes],
      grantTypes: ["authorization_code", "refresh_token"],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultScopes: [...oauthScopes],
      resourcePrivileges: ({ user }) => user?.role === "admin",
      clientPrivileges: ({ user, action }) =>
        action === "configure-client-credentials-scopes"
          ? false
          : Boolean(user),
      ...(process.env.NODE_ENV !== "production"
        ? {
            allowInsecureRedirectUri: (url) => isLoopback(url.hostname),
          }
        : {}),
      ...(testMode
        ? {
            rateLimit: {
              token: false,
              authorize: false,
              introspect: false,
              revoke: false,
              register: false,
              rotateClientKeys: false,
              userinfo: false,
            },
          }
        : {}),
    }),
  ],
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  },
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: true,
        defaultValue: "member",
        input: false,
      },
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (record) => {
          const existing = countUsers();
          if (existing > 0 && signupPermits === 0) {
            throw APIError.from("FORBIDDEN", {
              code: "SIGN_UP_CLOSED",
              message: "Ask an admin for an account",
            });
          }
          return {
            data: {
              ...record,
              role: existing === 0 ? "admin" : "member",
            },
          };
        },
      },
    },
  },
});

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: string;
};

export const sessionUser = async (headers: Headers) => {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  const role =
    "role" in session.user && typeof session.user.role === "string"
      ? session.user.role
      : "member";
  return {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
    role,
  } satisfies SessionUser;
};
