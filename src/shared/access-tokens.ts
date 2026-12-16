import { z } from "zod";

export const scopeLabels = {
  "recipes:read": "Read recipes",
  "recipes:write": "Create recipes",
  "pantry:read": "Read pantry",
  "pantry:write": "Manage pantry",
  "plan:read": "Read meal plan",
  "plan:write": "Manage meal plan",
  "shopping:read": "Read shopping list",
  "shopping:write": "Manage shopping list",
} as const;

export type TokenScope = keyof typeof scopeLabels;
export const tokenScopes = Object.keys(scopeLabels) as [
  TokenScope,
  ...TokenScope[],
];

export const toolScopes = {
  search_recipes: ["recipes:read"],
  get_recipe: ["recipes:read"],
  create_recipe: ["recipes:write"],
  list_pantry: ["pantry:read"],
  add_pantry_item: ["pantry:write"],
  add_pantry_items: ["pantry:write"],
  update_pantry_item: ["pantry:write"],
  remove_pantry_item: ["pantry:write"],
  suggest_recipes: ["pantry:read", "recipes:read"],
  get_meal_plan: ["plan:read"],
  schedule_meal: ["plan:write"],
  reschedule_meal: ["plan:write"],
  remove_meal: ["plan:write"],
  get_shopping_list: ["shopping:read"],
  add_shopping_item: ["shopping:write"],
  update_shopping_item: ["shopping:write"],
  remove_shopping_item: ["shopping:write"],
  add_missing_ingredients: ["shopping:write", "recipes:read", "pantry:read"],
} as const satisfies Record<string, readonly TokenScope[]>;

export type ToolName = keyof typeof toolScopes;

export const tokenInput = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(tokenScopes)).min(1).max(tokenScopes.length),
  expiresInDays: z.number().int().min(1).max(365).nullable(),
});

export type TokenInput = z.infer<typeof tokenInput>;
