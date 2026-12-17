import { tokenScopes, type TokenInput } from "@/shared/access-tokens";
import { z } from "zod";
import { Err, Ok } from "@/lib/result";
import { zodFetch } from "@/lib/zod-fetch";
import type { Measure } from "@/lib/units";
import { storeSchema, type StoreSection } from "@/shared/stores";
import {
  ratingSummary,
  recipeInput,
  recipeSchema,
  sharedRecipeSchema,
  type Recipe,
  type RecipeInput,
} from "@/shared/recipe";

const byId = new Map<string, Recipe>();

export const cachedRecipe = (id: string) => byId.get(id) ?? null;

const keep = (recipe: Recipe) => {
  byId.set(recipe.id, recipe);
};

const json = (body: unknown) => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const favoriteSchema = z.object({ favorite: z.boolean() });
const visibilitySchema = z.object({
  visibility: z.enum(["private", "public"]),
});
const uploadSchema = z.object({ url: z.string() });

export const listRecipes = async () => {
  const result = await zodFetch(
    z.array(recipeSchema),
    "Could not load recipes",
    "/api/recipes"
  );
  if (result.ok) {
    byId.clear();
    for (const recipe of result.value) keep(recipe);
  }
  return result;
};

export const listTags = () =>
  zodFetch(z.array(z.string()), "Could not load tags", "/api/tags");

export const getRecipe = async (id: string) => {
  const result = await zodFetch(
    recipeSchema,
    "Could not load recipe",
    `/api/recipes/${id}`
  );
  if (result.ok) keep(result.value);
  else if (result.error === "Recipe not found") byId.delete(id);
  return result;
};

export const createRecipe = async (input: RecipeInput) => {
  const result = await zodFetch(
    recipeSchema,
    "Could not save recipe",
    "/api/recipes",
    { method: "POST", ...json(input) }
  );
  if (result.ok) keep(result.value);
  return result;
};

export const updateRecipe = async (id: string, input: RecipeInput) => {
  const result = await zodFetch(
    recipeSchema,
    "Could not save recipe",
    `/api/recipes/${id}`,
    { method: "PATCH", ...json(input) }
  );
  if (result.ok) keep(result.value);
  return result;
};

export const removeRecipe = async (id: string) => {
  const result = await zodFetch(
    z.null(),
    "Could not delete recipe",
    `/api/recipes/${id}`,
    { method: "DELETE" }
  );
  if (result.ok) byId.delete(id);
  return result;
};

export const setFavorite = async (id: string) => {
  const result = await zodFetch(
    favoriteSchema,
    "Could not update favorite",
    `/api/recipes/${id}/favorite`,
    { method: "POST" }
  );
  if (result.ok) {
    const current = byId.get(id);
    if (current) keep({ ...current, favorite: result.value.favorite });
  }
  return result;
};

export const setVisibility = async (id: string) => {
  const result = await zodFetch(
    visibilitySchema,
    "Could not update who can see this",
    `/api/recipes/${id}/visibility`,
    { method: "POST" }
  );
  if (result.ok) {
    const current = byId.get(id);
    if (current) keep({ ...current, visibility: result.value.visibility });
  }
  return result;
};

const accountSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
});

export type Account = z.infer<typeof accountSchema>;

export const setupNeeded = () =>
  zodFetch(
    z.object({ needed: z.boolean() }),
    "Could not check setup",
    "/api/setup"
  );

export const currentAccount = () =>
  zodFetch(accountSchema, "Could not load account", "/api/me");

const adminRecipeSchema = z.object({
  id: z.string(),
  title: z.string(),
  visibility: z.enum(["private", "public"]),
  ownerId: z.string().nullable(),
  ownerName: z.string().nullable(),
});

export type AdminRecipe = z.infer<typeof adminRecipeSchema>;

export const listPeople = () =>
  zodFetch(z.array(accountSchema), "Could not load accounts", "/api/users");

export const listAdminRecipes = () =>
  zodFetch(
    z.array(adminRecipeSchema),
    "Could not load recipes",
    "/api/admin/recipes"
  );

export const addPerson = (input: {
  name: string;
  email: string;
  password: string;
}) =>
  zodFetch(z.array(accountSchema), "Could not add that account", "/api/users", {
    method: "POST",
    ...json(input),
  });

export const removePerson = (id: string) =>
  zodFetch(z.null(), "Could not remove that account", `/api/users/${id}`, {
    method: "DELETE",
  });

export const updatePerson = (
  id: string,
  input: { role?: "admin" | "member"; password?: string }
) =>
  zodFetch(
    z.array(accountSchema),
    "Could not update that account",
    `/api/users/${id}`,
    { method: "PATCH", ...json(input) }
  );

export const importRecipe = (url: string) =>
  zodFetch(recipeInput, "Could not import that recipe", "/api/import", {
    method: "POST",
    ...json({ url }),
  });

export const uploadImage = (file: File) => {
  const body = new FormData();
  body.append("file", file);
  return zodFetch(uploadSchema, "Could not upload image", "/api/uploads", {
    method: "POST",
    body,
  });
};

export const discardUpload = (url: string) =>
  zodFetch(z.null(), "Could not remove image", "/api/uploads", {
    method: "DELETE",
    ...json({ url }),
  });

export const getFeatures = () =>
  zodFetch(
    // aiAvailable is optional so an older cached answer still reads offline.
    z.object({ ai: z.boolean(), aiAvailable: z.boolean().optional() }),
    "Could not load settings",
    "/api/features"
  );

const userSettingsSchema = z.object({ aiEnabled: z.boolean() });

export type UserSettings = z.infer<typeof userSettingsSchema>;

export const getUserSettings = () =>
  zodFetch(userSettingsSchema, "Could not load your settings", "/api/settings");

export const updateUserSettings = (patch: Partial<UserSettings>) =>
  zodFetch(userSettingsSchema, "Could not save that", "/api/settings", {
    method: "PATCH",
    ...json(patch),
  });

export const aiProviders = [
  "anthropic",
  "openai",
  "openrouter",
  "local",
] as const;
export type AiProvider = (typeof aiProviders)[number];

export const aiProviderLabel: Record<AiProvider, string> = {
  anthropic: "Claude (Anthropic)",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  local: "Local model (Ollama…)",
};

export const whisperProviders = ["groq", "openai", "openrouter"] as const;
export type WhisperProvider = (typeof whisperProviders)[number];

export const whisperProviderLabel: Record<WhisperProvider, string> = {
  groq: "Groq",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

const aiStatusSchema = z.object({
  enabled: z.boolean(),
  source: z.enum(["environment", "saved"]).nullable(),
  provider: z.enum(aiProviders).nullable(),
  model: z.string().nullable(),
  baseURL: z.string().nullable(),
  hint: z.string().nullable(),
  whisper: z.object({
    enabled: z.boolean(),
    provider: z.enum(whisperProviders).nullable(),
    model: z.string().nullable(),
    hint: z.string().nullable(),
  }),
});

export type AiStatus = z.infer<typeof aiStatusSchema>;

export const getAiStatus = () =>
  zodFetch(aiStatusSchema, "Could not load the AI setting", "/api/admin/ai");

export const saveAiSetup = (input: {
  provider: AiProvider;
  model: string;
  apiKey: string;
  baseURL: string;
}) =>
  zodFetch(aiStatusSchema, "Could not save the AI setting", "/api/admin/ai", {
    method: "PUT",
    ...json(input),
  });

export const removeAiKey = () =>
  zodFetch(aiStatusSchema, "Could not turn AI off", "/api/admin/ai", {
    method: "DELETE",
  });

export const rateRecipe = async (id: string, stars: number | null) => {
  const result = await zodFetch(
    ratingSummary,
    "Could not save the rating",
    `/api/recipes/${id}/rating`,
    { method: "POST", ...json({ stars }) }
  );
  if (result.ok) {
    const current = byId.get(id);
    if (current) keep({ ...current, rating: result.value });
  }
  return result;
};

const cookLogSchema = z.object({
  id: z.string(),
  cookedOn: z.string(),
  note: z.string(),
  userId: z.string(),
  userName: z.string(),
});

export type CookLog = z.infer<typeof cookLogSchema>;

export const listCookLogs = (id: string) =>
  zodFetch(
    z.array(cookLogSchema),
    "Could not load the cooking log",
    `/api/recipes/${id}/logs`
  );

export const addCookLog = (
  id: string,
  input: { cookedOn: string; note: string }
) =>
  zodFetch(
    z.array(cookLogSchema),
    "Could not save that",
    `/api/recipes/${id}/logs`,
    { method: "POST", ...json(input) }
  );

export const removeCookLog = (id: string) =>
  zodFetch(z.null(), "Could not remove that entry", `/api/logs/${id}`, {
    method: "DELETE",
  });

export const createShareLink = (id: string) =>
  zodFetch(
    z.object({ token: z.string() }),
    "Could not create a link",
    `/api/recipes/${id}/share`,
    { method: "POST" }
  );

export const removeShareLink = (id: string) =>
  zodFetch(
    z.null(),
    "Could not turn off the link",
    `/api/recipes/${id}/share`,
    { method: "DELETE" }
  );

export const getSharedRecipe = (token: string) =>
  zodFetch(
    sharedRecipeSchema,
    "This link no longer works",
    `/api/share/${encodeURIComponent(token)}`
  );

const shoppingItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  amount: z.string(),
  unit: z.string(),
  note: z.string(),
  sources: z.array(z.string()),
  checked: z.boolean(),
});

export type ShoppingItem = z.infer<typeof shoppingItemSchema>;
const shoppingList = z.array(shoppingItemSchema);

export const listShopping = () =>
  zodFetch(shoppingList, "Could not load the shopping list", "/api/shopping");

export const addShoppingItem = (input: {
  name: string;
  amount?: string;
  unit?: string;
  note?: string;
}) =>
  zodFetch(shoppingList, "Could not add that", "/api/shopping", {
    method: "POST",
    ...json(input),
  });

export const addRecipesToShopping = (
  entries: { recipeId: string; servings: number | null }[],
  measure: Measure
) =>
  zodFetch(
    shoppingList,
    "Could not add to the shopping list",
    "/api/shopping/recipes",
    { method: "POST", ...json({ entries, measure }) }
  );

export const updateShoppingItem = (
  id: string,
  patch: Partial<
    Pick<ShoppingItem, "name" | "amount" | "unit" | "note" | "checked">
  >
) =>
  zodFetch(shoppingList, "Could not update that", `/api/shopping/${id}`, {
    method: "PATCH",
    ...json(patch),
  });

export const removeShoppingItem = (id: string) =>
  zodFetch(shoppingList, "Could not remove that", `/api/shopping/${id}`, {
    method: "DELETE",
  });

export const clearShopping = (which: "checked" | "all") =>
  zodFetch(shoppingList, "Could not clear the list", "/api/shopping/clear", {
    method: "POST",
    ...json({ which }),
  });

export const mealSlots = ["breakfast", "lunch", "dinner", "snack"] as const;
export type MealSlot = (typeof mealSlots)[number];

export const slotLabel: Record<MealSlot, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
};

const planEntrySchema = z.object({
  id: z.string(),
  day: z.string(),
  slot: z.enum(mealSlots),
  position: z.number(),
  servings: z.number().nullable(),
  recipeId: z.string(),
  title: z.string(),
  image: z.string().nullable(),
  recipeServings: z.number().nullable(),
  prepMinutes: z.number().nullable(),
  cookMinutes: z.number().nullable(),
});

export type PlanEntry = z.infer<typeof planEntrySchema>;

export const listPlan = (from: string, to: string) =>
  zodFetch(
    z.array(planEntrySchema),
    "Could not load the meal plan",
    `/api/plan?from=${from}&to=${to}`
  );

export const addPlanEntry = (input: {
  day: string;
  slot: MealSlot;
  recipeId: string;
  servings: number | null;
}) =>
  zodFetch(z.object({ id: z.string() }), "Could not add that", "/api/plan", {
    method: "POST",
    ...json(input),
  });

export const updatePlanEntry = (
  id: string,
  patch: { day?: string; slot?: MealSlot; servings?: number | null }
) =>
  zodFetch(z.null(), "Could not move that", `/api/plan/${id}`, {
    method: "PATCH",
    ...json(patch),
  });

export const removePlanEntry = (id: string) =>
  zodFetch(z.null(), "Could not remove that", `/api/plan/${id}`, {
    method: "DELETE",
  });

const plannedMealSchema = z.object({
  day: z.string(),
  slot: z.enum(mealSlots),
  recipeId: z.string(),
  why: z.string(),
  title: z.string(),
  image: z.string().nullable(),
  servings: z.number().nullable(),
  minutes: z.number().nullable(),
});

export type PlannedMeal = z.infer<typeof plannedMealSchema>;

export const planWeekWithAi = (input: {
  today: string;
  fill: { day: string; slots: MealSlot[] }[];
  notes: string;
}) =>
  zodFetch(
    z.object({ summary: z.string(), meals: z.array(plannedMealSchema) }),
    "Could not plan the week",
    "/api/ai/plan-week",
    { method: "POST", ...json(input) }
  );

const collectionSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  count: z.number(),
  images: z.array(z.string()),
});

export type CollectionSummary = z.infer<typeof collectionSummarySchema>;

const collectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  recipes: z.array(recipeSchema),
});

export type Collection = z.infer<typeof collectionSchema>;

export const listCollections = () =>
  zodFetch(
    z.array(collectionSummarySchema),
    "Could not load collections",
    "/api/collections"
  );

export const getCollection = (id: string) =>
  zodFetch(
    collectionSchema,
    "Could not load that collection",
    `/api/collections/${id}`
  );

export const createCollection = (input: {
  name: string;
  description: string;
}) =>
  zodFetch(
    z.object({ id: z.string() }),
    "Could not create that",
    "/api/collections",
    { method: "POST", ...json(input) }
  );

export const updateCollection = (
  id: string,
  input: { name?: string; description?: string }
) =>
  zodFetch(z.null(), "Could not save that", `/api/collections/${id}`, {
    method: "PATCH",
    ...json(input),
  });

export const deleteCollection = (id: string) =>
  zodFetch(z.null(), "Could not delete that", `/api/collections/${id}`, {
    method: "DELETE",
  });

export const addToCollection = (collectionId: string, recipeId: string) =>
  zodFetch(
    z.null(),
    "Could not add to the collection",
    `/api/collections/${collectionId}/recipes/${recipeId}`,
    { method: "PUT" }
  );

export const removeFromCollection = (collectionId: string, recipeId: string) =>
  zodFetch(
    z.null(),
    "Could not remove from the collection",
    `/api/collections/${collectionId}/recipes/${recipeId}`,
    { method: "DELETE" }
  );

export const recipeCollections = (recipeId: string) =>
  zodFetch(
    z.array(z.string()),
    "Could not load collections",
    `/api/recipes/${recipeId}/collections`
  );

const importResultSchema = z.object({
  imported: z.array(z.object({ id: z.string(), title: z.string() })),
  skipped: z.array(z.string()),
});

const importPreviewSchema = z.object({
  recipe: recipeInput.nullable(),
  titles: z.array(z.string()),
  skipped: z.array(z.string()),
});

export type ImportResult = z.infer<typeof importResultSchema>;
export type ImportPreview = z.infer<typeof importPreviewSchema>;

const importBody = (file: File, commit: boolean) => {
  const body = new FormData();
  body.append("file", file);
  if (commit) body.append("commit", "1");
  return body;
};

export const previewImportFile = (file: File) =>
  zodFetch(
    importPreviewSchema,
    "Could not read that file",
    "/api/import/file",
    { method: "POST", body: importBody(file, false) }
  );

export const importFile = (file: File) =>
  zodFetch(
    importResultSchema,
    "Could not import that file",
    "/api/import/file",
    { method: "POST", body: importBody(file, true) }
  );

const restoreSummarySchema = z.object({
  recipes: z.number(),
  images: z.number(),
  ratings: z.number(),
  cookLogs: z.number(),
  collections: z.number(),
  mealPlan: z.number(),
  shopping: z.number(),
  stores: z.number(),
  pantry: z.number(),
  skipped: z.number(),
});

export type RestoreSummary = z.infer<typeof restoreSummarySchema>;

export const restoreBackup = (file: File) => {
  const body = new FormData();
  body.append("file", file);
  return zodFetch(
    restoreSummarySchema,
    "Could not restore that backup",
    "/api/admin/restore",
    { method: "POST", body }
  );
};

const pantryItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  amount: z.string(),
  unit: z.string(),
  note: z.string(),
  expiresOn: z.string().nullable(),
});

export type PantryItem = z.infer<typeof pantryItemSchema>;
const pantryList = z.array(pantryItemSchema);

export const listPantry = () =>
  zodFetch(pantryList, "Could not load your pantry", "/api/pantry");

export const addPantryItem = (input: {
  name: string;
  amount?: string;
  unit?: string;
  note?: string;
  expiresOn?: string | null;
}) =>
  zodFetch(pantryList, "Could not add that", "/api/pantry", {
    method: "POST",
    ...json(input),
  });

export const updatePantryItem = (
  id: string,
  patch: Partial<Omit<PantryItem, "id">>
) =>
  zodFetch(pantryList, "Could not update that", `/api/pantry/${id}`, {
    method: "PATCH",
    ...json(patch),
  });

export const removePantryItem = (id: string) =>
  zodFetch(pantryList, "Could not remove that", `/api/pantry/${id}`, {
    method: "DELETE",
  });

export const finishShopping = (
  keep: { id: string; amount: string; unit: string }[]
) =>
  zodFetch(
    z.object({
      kept: z.number(),
      cleared: z.number(),
      shopping: shoppingList,
      pantry: pantryList,
    }),
    "Could not finish shopping",
    "/api/shopping/done",
    { method: "POST", ...json({ keep }) }
  );

const productSchema = z.object({
  name: z.string(),
  brand: z.string(),
  quantity: z.string(),
});

export type Product = z.infer<typeof productSchema>;

const products = new Map<string, Product | null>();

export const lookupProduct = async (code: string) => {
  if (products.has(code)) return Ok(products.get(code) ?? null);
  const response = await fetch(`/api/products/${code}`).catch(() => null);
  if (!response) return Err("You're offline");
  if (response.status === 404) {
    products.set(code, null);
    return Ok(null);
  }
  if (!response.ok) return Err("Couldn't look that up right now");
  const parsed = productSchema.safeParse(
    await response.json().catch(() => null)
  );
  if (!parsed.success) return Err("Couldn't look that up right now");
  products.set(code, parsed.data);
  return Ok(parsed.data);
};

const photoItemSchema = z.object({
  name: z.string(),
  amount: z.string(),
  unit: z.string(),
});
export type PhotoItem = z.infer<typeof photoItemSchema>;

export const readPantryPhoto = (image: File, kind: "receipt" | "fridge") => {
  const body = new FormData();
  body.append("image", image);
  body.append("kind", kind);
  return zodFetch(
    z.array(photoItemSchema),
    "Could not read that photo",
    "/api/ai/pantry-photo",
    {
      method: "POST",
      body,
    }
  );
};

export const addPantryBatch = (items: PhotoItem[]) =>
  zodFetch(pantryList, "Could not add those", "/api/pantry/batch", {
    method: "POST",
    ...json({ items }),
  });

export const moveCheckedToPantry = () =>
  zodFetch(
    z.object({ moved: z.number(), pantry: pantryList, shopping: shoppingList }),
    "Could not move those to your pantry",
    "/api/pantry/from-shopping",
    { method: "POST" }
  );

const suggestionSchema = z.object({
  id: z.string(),
  title: z.string(),
  image: z.string().nullable(),
  prepMinutes: z.number().nullable(),
  cookMinutes: z.number().nullable(),
  have: z.array(z.string()),
  missing: z.array(z.string()),
  expiring: z.array(z.string()),
  coverage: z.number(),
});

export type PantrySuggestion = z.infer<typeof suggestionSchema>;

export const pantrySuggestions = (today: string) =>
  zodFetch(
    z.array(suggestionSchema),
    "Could not load suggestions",
    `/api/pantry/suggestions?today=${today}`
  );

export const addMissingToShopping = (recipeId: string, measure: Measure) =>
  zodFetch(
    z.object({ added: z.number(), shopping: shoppingList }),
    "Could not add to the shopping list",
    "/api/shopping/missing",
    { method: "POST", ...json({ recipeId, measure }) }
  );

const foundRecipeSchema = z.object({
  title: z.string(),
  url: z.string(),
  site: z.string(),
  why: z.string(),
  uses: z.array(z.string()),
});

export type FoundRecipe = z.infer<typeof foundRecipeSchema>;

export const findRecipes = (focus: string) =>
  zodFetch(
    z.array(foundRecipeSchema),
    "Could not search for recipes",
    "/api/ai/find-recipes",
    { method: "POST", ...json({ focus }) }
  );

const storeList = z.array(storeSchema);

export const listStores = () =>
  zodFetch(storeList, "Could not load your stores", "/api/stores");

export const createStore = (name: string) =>
  zodFetch(
    z.object({ id: z.string(), stores: storeList }),
    "Could not add the store",
    "/api/stores",
    { method: "POST", ...json({ name }) }
  );

export const updateStore = (
  id: string,
  patch: { name?: string; layout?: StoreSection[] }
) =>
  zodFetch(storeList, "Could not save the store", `/api/stores/${id}`, {
    method: "PATCH",
    ...json(patch),
  });

export const deleteStore = (id: string) =>
  zodFetch(storeList, "Could not delete the store", `/api/stores/${id}`, {
    method: "DELETE",
  });

const inviteSchema = z.object({
  id: z.string(),
  token: z.string(),
  note: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  usedAt: z.string().nullable(),
  usedBy: z.object({ name: z.string(), email: z.string() }).nullable(),
});

export type Invite = z.infer<typeof inviteSchema>;

export const listInvites = () =>
  zodFetch(z.array(inviteSchema), "Could not load invites", "/api/invites");

export const createInvite = (input: { note: string; days: 1 | 7 | 30 }) =>
  zodFetch(
    z.array(inviteSchema),
    "Could not create the invite",
    "/api/invites",
    {
      method: "POST",
      ...json(input),
    }
  );

export const revokeInvite = (id: string) =>
  zodFetch(
    z.array(inviteSchema),
    "Could not revoke the invite",
    `/api/invites/${id}`,
    {
      method: "DELETE",
    }
  );

export const describeInvite = (token: string) =>
  zodFetch(
    z.object({ inviterName: z.string().nullable(), expiresAt: z.string() }),
    "This invite link has expired or was already used",
    `/api/invite/${encodeURIComponent(token)}`
  );

export const acceptInvite = (
  token: string,
  input: { name: string; email: string; password: string }
) =>
  zodFetch(
    z.null(),
    "Could not create the account",
    `/api/invite/${encodeURIComponent(token)}`,
    {
      method: "POST",
      ...json(input),
    }
  );

export const aiRecipe = (text: string, image: File | null) => {
  const body = new FormData();
  body.append("text", text);
  if (image) body.append("image", image);
  return zodFetch(recipeInput, "Could not read that recipe", "/api/ai/recipe", {
    method: "POST",
    body,
  });
};

export const importPage = (url: string, html: string) =>
  zodFetch(
    recipeInput,
    "Could not read a recipe from that page",
    "/api/import/page",
    {
      method: "POST",
      ...json({ url, html }),
    }
  );

export const aiRecipeFromUrl = (url: string) =>
  zodFetch(recipeInput, "Could not read that page", "/api/ai/recipe-from-url", {
    method: "POST",
    ...json({ url }),
  });

export const askAi = (recipeId: string, question: string) =>
  zodFetch(
    z.object({ answer: z.string() }),
    "Could not get an answer",
    "/api/ai/ask",
    { method: "POST", ...json({ recipeId, question }) }
  );

const accessTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.enum(tokenScopes)),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type AccessToken = z.infer<typeof accessTokenSchema>;

export const listAccessTokens = () =>
  zodFetch(
    z.array(accessTokenSchema),
    "Could not load access tokens",
    "/api/tokens"
  );

export const createAccessToken = (input: TokenInput) =>
  zodFetch(
    z.object({ token: z.string() }),
    "Could not create token",
    "/api/tokens",
    {
      method: "POST",
      ...json(input),
    }
  );

export const revokeAccessToken = (id: string) =>
  zodFetch(z.null(), "Could not revoke token", `/api/tokens/${id}`, {
    method: "DELETE",
  });

const oauthAppSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  name: z.string(),
  uri: z.string().nullable(),
  scopes: z.array(z.enum(tokenScopes)),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type OAuthApp = z.infer<typeof oauthAppSchema>;

export const listOAuthApps = () =>
  zodFetch(
    z.array(oauthAppSchema),
    "Could not load connected apps",
    "/api/oauth/apps"
  );

export const revokeOAuthApp = (id: string) =>
  zodFetch(
    z.null(),
    "Could not disconnect that app",
    `/api/oauth/apps/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  );

const oauthAuthMethodSchema = z.enum([
  "client_secret_basic",
  "client_secret_post",
  "none",
]);
export type OAuthAuthMethod = z.infer<typeof oauthAuthMethodSchema>;

const oauthClientSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  name: z.string(),
  redirectUris: z.array(z.string()),
  authMethod: z.string(),
  createdAt: z.string().nullable(),
});
export type OAuthClientRecord = z.infer<typeof oauthClientSchema>;

const createdOAuthClientSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string().nullable(),
  name: z.string(),
  redirectUris: z.array(z.string()),
  authMethod: oauthAuthMethodSchema,
});
export type CreatedOAuthClient = z.infer<typeof createdOAuthClientSchema>;

export const listOAuthClients = () =>
  zodFetch(
    z.array(oauthClientSchema),
    "Could not load OAuth clients",
    "/api/oauth/clients"
  );

export const createOAuthClient = (input: {
  name: string;
  redirectUri: string;
  authMethod: OAuthAuthMethod;
}) =>
  zodFetch(
    createdOAuthClientSchema,
    "Could not register OAuth client",
    "/api/oauth/clients",
    {
      method: "POST",
      ...json(input),
    }
  );

export const deleteOAuthClient = (clientId: string) =>
  zodFetch(
    z.null(),
    "Could not remove OAuth client",
    `/api/oauth/clients/${encodeURIComponent(clientId)}`,
    { method: "DELETE" }
  );
