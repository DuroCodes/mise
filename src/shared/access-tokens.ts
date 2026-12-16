import { z } from "zod";

export const tokenScopes = [
  "recipes:read",
  "recipes:write",
  "pantry:read",
  "pantry:write",
  "plan:read",
  "plan:write",
  "shopping:read",
  "shopping:write",
] as const;

export const tokenInput = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(tokenScopes)).min(1).max(tokenScopes.length),
  expiresInDays: z.number().int().min(1).max(365).nullable(),
});

export type TokenInput = z.infer<typeof tokenInput>;
