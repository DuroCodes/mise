import { z } from "zod";
import { isoDay, recipeInput } from "../src/shared/recipe";
import type { tokenScopes } from "../src/shared/access-tokens";
import type { SessionUser } from "./auth";
import { isAdmin, readJson, type Api } from "./api";
import { createRecipe, getRecipe, listRecipes, viewable } from "./db";
import {
  addToPantry,
  listPantry,
  missingFor,
  pantrySuggestions,
  removePantryItem,
  updatePantryItem,
} from "./pantry";
import { addPlan, listPlan, removePlan, slots, updatePlan } from "./plan";
import {
  listShopping,
  mergeLines,
  recipeLines,
  removeItem,
  updateItem,
} from "./shopping";

type Scope = (typeof tokenScopes)[number];
type Method = "GET" | "POST" | "PATCH" | "DELETE";
class OperationError extends Error {
  status: 400 | 404 | 500;
  constructor(message: string, status: 400 | 404 | 500 = 400) {
    super(message);
    this.status = status;
  }
}

function operation<S extends z.ZodObject>(
  method: Method,
  path: string,
  name: string,
  description: string,
  scopes: Scope[],
  schema: S,
  run: (user: SessionUser, input: z.output<S>) => unknown,
  success: 200 | 201 = 200
) {
  return {
    method,
    path,
    name,
    description,
    schema,
    allowed: (granted: string[]) =>
      scopes.every((scope) => granted.includes(scope)),
    execute(user: SessionUser, raw: unknown, granted?: string[]) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success)
        return {
          status: 400 as const,
          body: { error: parsed.error.issues[0].message },
        };
      try {
        let body = run(user, parsed.data);
        // The app refreshes lists from mutation responses. A write-only PAT
        // must not get a copy of the user's existing items as a side effect.
        if (
          granted &&
          ((scopes.includes("shopping:write") &&
            !granted.includes("shopping:read")) ||
            (scopes.includes("pantry:write") &&
              !granted.includes("pantry:read")))
        )
          body = { ok: true };
        return { status: success, body };
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        return { status: error.status, body: { error: error.message } };
      }
    },
  };
}

const id = z.string().min(1);
const byId = z.object({ id });
const empty = z.object({});
const fields = {
  name: z.string().trim().min(1).max(200),
  amount: z.string().trim().max(40),
  unit: z.string().trim().max(40),
  note: z.string().trim().max(200),
};
// Keep defaults off patches so omitted fields retain their existing values.
const line = z.object({
  name: fields.name,
  amount: fields.amount.default(""),
  unit: fields.unit.default(""),
  note: fields.note.default(""),
});
const pantryLine = line.extend({ expiresOn: isoDay.nullable().default(null) });
const servings = z.number().int().min(1).max(999).nullable();
const slot = z.enum(slots);
export const measure = z
  .enum(["original", "metric", "imperial"])
  .default("original");

function addItems(user: SessionUser, items: z.output<typeof pantryLine>[]) {
  if (listPantry(user.id).length + items.length > 500)
    throw new OperationError("Your pantry is full (500 items)");
  addToPantry(user.id, items);
  return listPantry(user.id);
}

export const operations = [
  operation(
    "GET",
    "/recipes",
    "search_recipes",
    "Find accessible recipes by title or tag. Returns up to 30 summaries, most recently updated first. Increment offset by 30 for the next page.",
    ["recipes:read"],
    z.object({
      query: z.string().optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
    }),
    (user, { query, offset }) => {
      const recipes = listRecipes(user.id);
      const q = query?.trim().toLowerCase();
      return (
        q
          ? recipes.filter((r) =>
              [r.title, ...r.tags].some((text) =>
                text.toLowerCase().includes(q)
              )
            )
          : recipes
      ).slice(offset ?? 0);
    }
  ),
  operation(
    "GET",
    "/recipes/:id",
    "get_recipe",
    "Read a recipe by ID.",
    ["recipes:read"],
    byId,
    (user, { id }) => {
      const recipe = getRecipe(id, user.id, isAdmin(user));
      if (!recipe) throw new OperationError("Recipe not found", 404);
      return recipe;
    }
  ),
  operation(
    "POST",
    "/recipes",
    "create_recipe",
    "Save a new recipe. Defaults to private.",
    ["recipes:write"],
    recipeInput,
    (user, input) => {
      const recipe = createRecipe(input, user.id);
      if (!recipe) throw new OperationError("Could not save recipe", 500);
      return recipe;
    },
    201
  ),
  operation(
    "GET",
    "/pantry",
    "list_pantry",
    "List pantry items, quantities and expiry dates.",
    ["pantry:read"],
    empty,
    (user) => listPantry(user.id)
  ),
  operation(
    "POST",
    "/pantry",
    "add_pantry_item",
    "Add an item, combining compatible quantities.",
    ["pantry:write"],
    pantryLine,
    (user, item) => addItems(user, [item]),
    201
  ),
  operation(
    "POST",
    "/pantry/batch",
    "add_pantry_items",
    "Add up to 100 pantry items. Compatible quantities are added together.",
    ["pantry:write"],
    z.object({ items: z.array(pantryLine).min(1).max(100) }),
    (user, { items }) => addItems(user, items),
    201
  ),
  operation(
    "PATCH",
    "/pantry/:id",
    "update_pantry_item",
    "Set fields on a pantry item. Amount replaces the current quantity.",
    ["pantry:write"],
    z
      .strictObject({ ...fields, expiresOn: isoDay.nullable() })
      .partial()
      .extend({ id }),
    (user, { id, ...patch }) => {
      if (!Object.keys(patch).length)
        throw new OperationError("Nothing to change");
      if (!updatePantryItem(user.id, id, patch))
        throw new OperationError("Item not found", 404);
      return listPantry(user.id);
    }
  ),
  operation(
    "DELETE",
    "/pantry/:id",
    "remove_pantry_item",
    "Remove a pantry item by ID.",
    ["pantry:write"],
    byId,
    (user, { id }) => {
      if (!removePantryItem(user.id, id))
        throw new OperationError("Item not found", 404);
      return listPantry(user.id);
    }
  ),
  operation(
    "GET",
    "/pantry/suggestions",
    "suggest_recipes",
    "Rank recipes by pantry coverage and ingredients expiring soon. Pass today's local date.",
    ["pantry:read", "recipes:read"],
    z.object({ today: isoDay.optional() }),
    (user, { today }) =>
      pantrySuggestions(user.id, today ?? new Date().toISOString().slice(0, 10))
  ),
  operation(
    "GET",
    "/plan",
    "get_meal_plan",
    "Read meals in an inclusive date range of up to 62 days apart.",
    ["plan:read"],
    z.object({ from: isoDay, to: isoDay }),
    (user, { from, to }) => {
      const span = (Date.parse(to) - Date.parse(from)) / 86400000;
      if (span < 0 || span > 62)
        throw new OperationError("Pick a range of up to two months");
      return listPlan(user.id, from, to, isAdmin(user));
    }
  ),
  operation(
    "POST",
    "/plan",
    "schedule_meal",
    "Add a saved recipe to a meal slot. Multiple meals can share a slot.",
    ["plan:write"],
    z.object({
      day: isoDay,
      slot,
      recipeId: id,
      servings: servings.default(null),
    }),
    (user, input) => {
      if (!viewable(input.recipeId, user.id, isAdmin(user)))
        throw new OperationError("Recipe not found", 404);
      return { id: addPlan(user.id, input) };
    },
    201
  ),
  operation(
    "PATCH",
    "/plan/:id",
    "reschedule_meal",
    "Change the day, slot or servings of a plan entry by entry ID.",
    ["plan:write"],
    z.object({
      id,
      day: isoDay.optional(),
      slot: slot.optional(),
      servings: servings.optional(),
    }),
    (user, { id, ...patch }) => {
      if (!Object.keys(patch).length)
        throw new OperationError("Nothing to change");
      if (!updatePlan(user.id, id, patch))
        throw new OperationError("Plan entry not found", 404);
      return null;
    }
  ),
  operation(
    "DELETE",
    "/plan/:id",
    "remove_meal",
    "Remove a plan entry by entry ID, keeping its recipe.",
    ["plan:write"],
    byId,
    (user, { id }) => {
      if (!removePlan(user.id, id))
        throw new OperationError("Plan entry not found", 404);
      return null;
    }
  ),
  operation(
    "GET",
    "/shopping",
    "get_shopping_list",
    "Read shopping list items.",
    ["shopping:read"],
    empty,
    (user) => listShopping(user.id)
  ),
  operation(
    "POST",
    "/shopping",
    "add_shopping_item",
    "Add an item to the shopping list, merging compatible amounts.",
    ["shopping:write"],
    line,
    (user, item) => {
      mergeLines(user.id, [item]);
      return listShopping(user.id);
    },
    201
  ),
  operation(
    "PATCH",
    "/shopping/:id",
    "update_shopping_item",
    "Change or check off a shopping item.",
    ["shopping:write"],
    z
      .strictObject({ ...fields, checked: z.boolean() })
      .partial()
      .extend({ id }),
    (user, { id, ...patch }) => {
      if (!Object.keys(patch).length)
        throw new OperationError("Nothing to change");
      if (!updateItem(user.id, id, patch))
        throw new OperationError("Item not found", 404);
      return listShopping(user.id);
    }
  ),
  operation(
    "DELETE",
    "/shopping/:id",
    "remove_shopping_item",
    "Remove an item from the shopping list.",
    ["shopping:write"],
    byId,
    (user, { id }) => {
      if (!removeItem(user.id, id))
        throw new OperationError("Item not found", 404);
      return listShopping(user.id);
    }
  ),
  operation(
    "POST",
    "/shopping/missing",
    "add_missing_ingredients",
    "Add ingredients missing from the pantry for a recipe at its original servings.",
    ["shopping:write", "recipes:read", "pantry:read"],
    z.object({ recipeId: id, measure }),
    (user, input) => {
      const recipe = getRecipe(input.recipeId, user.id, isAdmin(user));
      if (!recipe) throw new OperationError("Recipe not found", 404);
      const missing = missingFor(user.id, recipe);
      const lines = recipeLines(recipe, recipe.servings, input.measure).filter(
        (_, index) => missing.has(recipe.ingredients[index]?.name ?? "")
      );
      if (!lines.length)
        throw new OperationError("You already have everything for this one");
      mergeLines(user.id, lines);
      return { added: lines.length, shopping: listShopping(user.id) };
    }
  ),
];

export function registerOperations(api: Api) {
  for (const op of operations) {
    api.on(op.method, op.path, async (c) => {
      const scopes = c.get("scopes");
      if (scopes && !op.allowed(scopes))
        return c.json({ error: "Insufficient permissions" }, 403);
      const input =
        op.method === "GET"
          ? c.req.query()
          : op.method === "DELETE"
            ? {}
            : await readJson(c.req.raw);
      if (!input || typeof input !== "object" || Array.isArray(input))
        return c.json({ error: "Expected a JSON object" }, 400);
      const result = op.execute(
        c.get("user"),
        { ...input, ...c.req.param() },
        scopes
      );
      return c.body(
        JSON.stringify(result.body, scopes ? redactSecrets : undefined),
        result.status,
        { "Content-Type": "application/json" }
      );
    });
  }
}

export const redactSecrets = (key: string, value: unknown) =>
  key === "shareToken" ? undefined : value;
