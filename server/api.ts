import type { Hono } from "hono";
import type { TokenScope } from "../src/shared/access-tokens";
import type { SessionUser } from "./auth";

export type ApiEnv = {
  Variables: { user: SessionUser; scopes?: ReadonlySet<TokenScope> };
};
export type Api = Hono<ApiEnv>;

export const readJson = async (request: Request) => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

export const isAdmin = (user: SessionUser) => user.role === "admin";
