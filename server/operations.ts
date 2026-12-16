import { z } from "zod";
import {
  toolScopes,
  type TokenScope,
  type ToolName,
} from "../src/shared/access-tokens";
import { isoDay, recipeInput } from "../src/shared/recipe";
import { isAdmin, readJson, type Api } from "./api";
import type { SessionUser } from "./auth";
import { createRecipe, getRecipe, listRecipes, viewable } from "./db";
import {
  addToPantry,
  countPantry,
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

type Method = "GET" | "POST" | "PATCH" | "DELETE";

class OperationError extends Error {
  status: 400 | 404 | 500;
  constructor(message: string, status: 400 | 404 | 500 = 400) {
    super(message);
    this.status = status;
  }
}

const requireFound = <T>(
  value: T | null | false | undefined,
  message: string
): T => {
  if (!value) throw new OperationError(message, 404);
  return value;
};

const assertPatch = (patch: Record<string, unknown>) => {
  if (!Object.keys(patch).length) throw new OperationError("Nothing to change");
};

const listReadScopeFor = (scopes: readonly TokenScope[]): TokenScope | null =>
  scopes.includes("shopping:write")
    ? "shopping:read"
    : scopes.includes("pantry:write")
      ? "pantry:read"
      : null;

function operation<S extends z.ZodObject>(
  method: Method,
  path: string,
  name: ToolName,
  description: string,
  schema: S,
  run: (user: SessionUser, input: z.output<S>, canRead: boolean) => unknown,
  success: 200 | 201 = 200
) {
  const scopes: readonly TokenScope[] = toolScopes[name];
  const listReadScope = listReadScopeFor(scopes);
  return {
    method,
    path,
    name,
    description,
    schema,
    allowed: (granted: ReadonlySet<TokenScope>) =>
      scopes.every((scope) => granted.has(scope)),
    execute(
      user: SessionUser,
      raw: unknown,
      granted?: ReadonlySet<TokenScope>
    ) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success)
        return {
          status: 400 as const,
          body: { error: parsed.error.issues[0]?.message ?? "Invalid input" },
        };
      const hideList = Boolean(
        listReadScope && granted && !granted.has(listReadScope)
      );
      try {
        const body = run(user, parsed.data, !hideList);
        // write-only pats must not leak existing list contents in the response
        return { status: success, body: hideList ? { ok: true } : body };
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
// patches use fields without defaults so omitted keys keep existing values
const patchSchema = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject(shape).partial().extend({ id });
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

function addItems(
  user: SessionUser,
  items: z.output<typeof pantryLine>[],
  canRead: boolean
) {
  if (countPantry(user.id) + items.length > 500)
    throw new OperationError("Your pantry is full (500 items)");
  addToPantry(user.id, items);
  return canRead ? listPantry(user.id) : null;
}

export const operations = [
  operation(
    "GET",
    "/recipes",
    "search_recipes",
    "Find accessible recipes by title or tag. Returns up to 30 summaries, most recently updated first. Increment offset by 30 for the next page.",
    z.object({
      query: z.string().optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
    }),
    (user, { query, offset }) => {
      const recipes = listRecipes(user.id);
      const q = query?.trim().toLowerCase();
      const filtered = q
        ? recipes.filter(
            (r) =>
              r.title.toLowerCase().includes(q) ||
              r.tags.some((tag) => tag.toLowerCase().includes(q))
          )
        : recipes;
      return offset ? filtered.slice(offset) : filtered;
    }
  ),
  operation(
    "GET",
    "/recipes/:id",
    "get_recipe",
    "Read a recipe by ID.",
    byId,
    (user, { id }) =>
      requireFound(getRecipe(id, user.id, isAdmin(user)), "Recipe not found")
  ),
  operation(
    "POST",
    "/recipes",
    "create_recipe",
    "Save a new recipe. Defaults to private.",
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
    empty,
    (user) => listPantry(user.id)
  ),
  operation(
    "POST",
    "/pantry",
    "add_pantry_item",
    "Add an item, combining compatible quantities.",
    pantryLine,
    (user, item, canRead) => addItems(user, [item], canRead),
    201
  ),
  operation(
    "POST",
    "/pantry/batch",
    "add_pantry_items",
    "Add up to 100 pantry items. Compatible quantities are added together.",
    z.object({ items: z.array(pantryLine).min(1).max(100) }),
    (user, { items }, canRead) => addItems(user, items, canRead),
    201
  ),
  operation(
    "PATCH",
    "/pantry/:id",
    "update_pantry_item",
    "Set fields on a pantry item. Amount replaces the current quantity.",
    patchSchema({ ...fields, expiresOn: isoDay.nullable() }),
    (user, { id, ...patch }, canRead) => {
      assertPatch(patch);
      requireFound(updatePantryItem(user.id, id, patch), "Item not found");
      return canRead ? listPantry(user.id) : null;
    }
  ),
  operation(
    "DELETE",
    "/pantry/:id",
    "remove_pantry_item",
    "Remove a pantry item by ID.",
    byId,
    (user, { id }, canRead) => {
      requireFound(removePantryItem(user.id, id), "Item not found");
      return canRead ? listPantry(user.id) : null;
    }
  ),
  operation(
    "GET",
    "/pantry/suggestions",
    "suggest_recipes",
    "Rank recipes by pantry coverage and ingredients expiring soon. Pass today's local date.",
    z.object({ today: isoDay.optional() }),
    (user, { today }) =>
      pantrySuggestions(user.id, today ?? new Date().toISOString().slice(0, 10))
  ),
  operation(
    "GET",
    "/plan",
    "get_meal_plan",
    "Read meals in an inclusive date range of up to 62 days apart.",
    z.object({ from: isoDay, to: isoDay }),
    (user, { from, to }) => {
      const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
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
    z.object({
      day: isoDay,
      slot,
      recipeId: id,
      servings: servings.default(null),
    }),
    (user, input) => {
      requireFound(
        viewable(input.recipeId, user.id, isAdmin(user)),
        "Recipe not found"
      );
      return { id: addPlan(user.id, input) };
    },
    201
  ),
  operation(
    "PATCH",
    "/plan/:id",
    "reschedule_meal",
    "Change the day, slot or servings of a plan entry by entry ID.",
    patchSchema({ day: isoDay, slot, servings }),
    (user, { id, ...patch }) => {
      assertPatch(patch);
      requireFound(updatePlan(user.id, id, patch), "Plan entry not found");
      return null;
    }
  ),
  operation(
    "DELETE",
    "/plan/:id",
    "remove_meal",
    "Remove a plan entry by entry ID, keeping its recipe.",
    byId,
    (user, { id }) => {
      requireFound(removePlan(user.id, id), "Plan entry not found");
      return null;
    }
  ),
  operation(
    "GET",
    "/shopping",
    "get_shopping_list",
    "Read shopping list items.",
    empty,
    (user) => listShopping(user.id)
  ),
  operation(
    "POST",
    "/shopping",
    "add_shopping_item",
    "Add an item to the shopping list, merging compatible amounts.",
    line,
    (user, item, canRead) => {
      mergeLines(user.id, [item]);
      return canRead ? listShopping(user.id) : null;
    },
    201
  ),
  operation(
    "PATCH",
    "/shopping/:id",
    "update_shopping_item",
    "Change or check off a shopping item.",
    patchSchema({ ...fields, checked: z.boolean() }),
    (user, { id, ...patch }, canRead) => {
      assertPatch(patch);
      requireFound(updateItem(user.id, id, patch), "Item not found");
      return canRead ? listShopping(user.id) : null;
    }
  ),
  operation(
    "DELETE",
    "/shopping/:id",
    "remove_shopping_item",
    "Remove an item from the shopping list.",
    byId,
    (user, { id }, canRead) => {
      requireFound(removeItem(user.id, id), "Item not found");
      return canRead ? listShopping(user.id) : null;
    }
  ),
  operation(
    "POST",
    "/shopping/missing",
    "add_missing_ingredients",
    "Add ingredients missing from the pantry for a recipe at its original servings.",
    z.object({ recipeId: id, measure }),
    (user, input, canRead) => {
      const recipe = requireFound(
        getRecipe(input.recipeId, user.id, isAdmin(user)),
        "Recipe not found"
      );
      const missing = missingFor(user.id, recipe);
      const lines = recipeLines(recipe, recipe.servings, input.measure).filter(
        (_, index) => missing.has(recipe.ingredients[index]?.name ?? "")
      );
      if (!lines.length)
        throw new OperationError("You already have everything for this one");
      mergeLines(user.id, lines);
      return canRead
        ? { added: lines.length, shopping: listShopping(user.id) }
        : null;
    }
  ),
];

export function registerOperations(api: Api) {
  for (const op of operations) {
    const hasBody = op.method === "POST" || op.method === "PATCH";
    const hasParams = op.path.includes(":");
    api.on(op.method, op.path, async (c) => {
      const scopes = c.get("scopes");
      if (scopes && !op.allowed(scopes))
        return c.json({ error: "Insufficient permissions" }, 403);
      const input = hasBody
        ? await readJson(c.req.raw)
        : op.method === "GET"
          ? c.req.query()
          : {};
      if (
        hasBody &&
        (!input || typeof input !== "object" || Array.isArray(input))
      )
        return c.json({ error: "Expected a JSON object" }, 400);
      const result = op.execute(
        c.get("user"),
        hasParams ? { ...input, ...c.req.param() } : input,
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
