import { CheckIcon, LockIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { easeOut } from "@/lib/motion";
import { tokenScopes, type TokenInput } from "@/shared/access-tokens";

type Scope = TokenInput["scopes"][number];

const scopeLabels: Record<Scope, string> = {
  "recipes:read": "Read recipes",
  "recipes:write": "Create recipes",
  "pantry:read": "Read pantry",
  "pantry:write": "Manage pantry",
  "plan:read": "Read meal plan",
  "plan:write": "Manage meal plan",
  "shopping:read": "Read shopping list",
  "shopping:write": "Manage shopping list",
};

const toolScopes: readonly (readonly Scope[])[] = [
  ["recipes:read"],
  ["recipes:read"],
  ["recipes:write"],
  ["pantry:read"],
  ["pantry:write"],
  ["pantry:write"],
  ["pantry:write"],
  ["pantry:write"],
  ["pantry:read", "recipes:read"],
  ["plan:read"],
  ["plan:write"],
  ["plan:write"],
  ["plan:write"],
  ["shopping:read"],
  ["shopping:write"],
  ["shopping:write"],
  ["shopping:write"],
  ["shopping:write", "recipes:read", "pantry:read"],
];

const examples = [
  {
    id: "expiring",
    label: "Use expiring",
    short: "Expiring",
    prompt: "What can I cook with things expiring soon?",
    calls: [
      {
        tool: "list_pantry",
        summary: "scallions (1d), soft tofu (2d)",
        scopes: ["pantry:read"] as readonly Scope[],
      },
      {
        tool: "suggest_recipes",
        summary: "Egg fried rice, Miso soup",
        scopes: ["pantry:read", "recipes:read"] as readonly Scope[],
      },
    ],
    reply:
      "Scallions expire tomorrow and soft tofu in 2 days. You have everything for Egg fried rice, or you can make Miso soup if you pick up dashi and dried wakame.",
  },
  {
    id: "schedule",
    label: "Plan dinner",
    short: "Plan",
    prompt: "Schedule Miso soup for Thursday dinner.",
    calls: [
      {
        tool: "schedule_meal",
        summary: "Miso soup · Thursday dinner",
        scopes: ["plan:write"] as readonly Scope[],
      },
    ],
    reply: "Added Miso soup to Thursday dinner on your meal plan.",
  },
  {
    id: "missing",
    label: "Shop missing",
    short: "Shop",
    prompt: "Add the missing ingredients for Miso soup.",
    calls: [
      {
        tool: "add_missing_ingredients",
        summary: "4 cups dashi, 2 tbsp dried wakame",
        scopes: [
          "recipes:read",
          "pantry:read",
          "shopping:write",
        ] as readonly Scope[],
      },
    ],
    reply: "Added 4 cups dashi and 2 tbsp dried wakame to your shopping list.",
  },
] as const;

const defaultScopes: readonly Scope[] = [
  "recipes:read",
  "pantry:read",
  "plan:read",
  "plan:write",
  "shopping:write",
];

function McpDemo() {
  const [scopes, setScopes] = useState<ReadonlySet<Scope>>(
    () => new Set(defaultScopes)
  );
  const [selected, setSelected] =
    useState<(typeof examples)[number]["id"]>("expiring");

  const example =
    examples.find((entry) => entry.id === selected) ?? examples[0];
  const enabledTools = toolScopes.filter((required) =>
    required.every((scope) => scopes.has(scope))
  ).length;
  const missingScopes = [
    ...new Set(
      example.calls.flatMap((call) =>
        call.scopes.filter((scope) => !scopes.has(scope))
      )
    ),
  ];

  const toggleScope = (scope: Scope) => {
    const next = new Set(scopes);
    if (next.has(scope)) next.delete(scope);
    else next.add(scope);
    setScopes(next);
  };

  const allowMissing = () => {
    const next = new Set(scopes);
    for (const scope of missingScopes) next.add(scope);
    setScopes(next);
  };

  return (
    <div className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="text-lg font-medium tracking-tight">Integrations</p>
          <p className="text-sm text-muted-foreground">
            Built-in MCP endpoint at{" "}
            <code className="font-mono text-foreground">/mcp</code>
          </p>
        </div>
        <div
          className="flex shrink-0 rounded-lg bg-muted p-0.5"
          role="tablist"
          aria-label="Example prompts"
        >
          {examples.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={selected === entry.id}
              aria-label={entry.label}
              onClick={() => setSelected(entry.id)}
              className={cn(
                "rounded-md px-2.5 py-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring sm:px-3",
                selected === entry.id
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              <span className="sm:hidden">{entry.short}</span>
              <span className="max-sm:hidden">{entry.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="flex flex-col justify-between gap-4 rounded-xl bg-muted/30 p-3.5 ring-1 ring-foreground/10">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-medium">Kitchen assistant</p>
              <span className="text-xs text-muted-foreground tabular-nums">
                {enabledTools} of {toolScopes.length} tools
              </span>
            </div>
            <fieldset className="grid grid-cols-2 gap-x-3 gap-y-2.5">
              <legend className="mb-2.5 text-xs font-medium text-muted-foreground">
                Token permissions
              </legend>
              {tokenScopes.map((scope) => (
                <label
                  key={scope}
                  className="flex cursor-pointer items-center gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={scopes.has(scope)}
                    onChange={() => toggleScope(scope)}
                  />
                  <span className="min-w-0 truncate">{scopeLabels[scope]}</span>
                </label>
              ))}
            </fieldset>
          </div>
          <p className="border-t pt-2.5 text-xs text-muted-foreground">
            Revoke anytime in Settings. Never grants admin access.
          </p>
        </div>

        <div className="flex min-h-56 flex-col justify-between gap-3 rounded-xl bg-card p-3.5 ring-1 ring-foreground/10">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={example.id}
              className="space-y-3"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: easeOut }}
            >
              <div className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
                {example.prompt}
              </div>

              <ul className="space-y-1.5">
                {example.calls.map((call) => {
                  const missing = call.scopes.filter(
                    (scope) => !scopes.has(scope)
                  );
                  const allowed = missing.length === 0;
                  return (
                    <li
                      key={call.tool}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-2.5 py-1.5 text-xs ring-1",
                        allowed
                          ? "bg-muted/30 ring-foreground/10"
                          : "bg-muted/20 text-muted-foreground ring-foreground/10"
                      )}
                    >
                      <span className="flex items-center gap-1.5 font-mono font-medium">
                        {allowed ? (
                          <CheckIcon
                            className="size-3.5 shrink-0 text-brand"
                            aria-hidden="true"
                          />
                        ) : (
                          <LockIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                        {call.tool}
                      </span>
                      <span className="text-muted-foreground">
                        {allowed
                          ? call.summary
                          : `Needs ${missing.map((scope) => scopeLabels[scope]).join(", ")}`}
                      </span>
                    </li>
                  );
                })}
              </ul>

              {missingScopes.length === 0 ? (
                <p className="text-sm leading-6 text-foreground">
                  {example.reply}
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <p className="text-sm leading-6 text-muted-foreground">
                    Blocked by token scope. Enable{" "}
                    {missingScopes
                      .map((scope) => scopeLabels[scope])
                      .join(" and ")}{" "}
                    to allow this call.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={allowMissing}
                  >
                    Allow
                  </Button>
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          <p className="border-t pt-2.5 font-mono text-xs text-muted-foreground">
            POST https://mise.example.com/mcp
          </p>
        </div>
      </div>
    </div>
  );
}

export { McpDemo };
