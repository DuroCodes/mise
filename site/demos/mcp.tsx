import { CheckIcon, LockIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { easeOut } from "@/lib/motion";
import {
  scopeLabels,
  tokenScopes,
  toolScopes,
  type TokenScope,
  type ToolName,
} from "@/shared/access-tokens";

const allToolScopes = Object.values(toolScopes);

const examples: readonly {
  id: string;
  label: string;
  short: string;
  prompt: string;
  calls: readonly { tool: ToolName; summary: string }[];
  reply: string;
}[] = [
  {
    id: "expiring",
    label: "Use expiring",
    short: "Expiring",
    prompt: "What can I cook with things expiring soon?",
    calls: [
      { tool: "list_pantry", summary: "scallions (1d), soft tofu (2d)" },
      { tool: "suggest_recipes", summary: "Egg fried rice, Miso soup" },
    ],
    reply:
      "Scallions expire tomorrow and soft tofu in 2 days. You have everything for Egg fried rice, or you can make Miso soup if you pick up dashi and dried wakame.",
  },
  {
    id: "schedule",
    label: "Plan dinner",
    short: "Plan",
    prompt: "Schedule Miso soup for Thursday dinner.",
    calls: [{ tool: "schedule_meal", summary: "Miso soup · Thursday dinner" }],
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
      },
    ],
    reply: "Added 4 cups dashi and 2 tbsp dried wakame to your shopping list.",
  },
];

const defaultScopes: readonly TokenScope[] = [
  "recipes:read",
  "pantry:read",
  "plan:read",
  "plan:write",
  "shopping:write",
];

function McpDemo() {
  const [scopes, setScopes] = useState<ReadonlySet<TokenScope>>(
    () => new Set(defaultScopes)
  );
  const [selected, setSelected] = useState("expiring");

  const example =
    examples.find((entry) => entry.id === selected) ?? examples[0];
  const enabledTools = allToolScopes.filter((required) =>
    required.every((scope) => scopes.has(scope))
  ).length;
  const calls = example.calls.map((call) => ({
    ...call,
    missing: toolScopes[call.tool].filter((scope) => !scopes.has(scope)),
  }));
  const missingScopes = [...new Set(calls.flatMap((call) => call.missing))];

  const toggleScope = (scope: TokenScope) =>
    setScopes((current) => {
      const next = new Set(current);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });

  const allowMissing = () =>
    setScopes((current) => new Set([...current, ...missingScopes]));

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
                {enabledTools} of {allToolScopes.length} tools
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
                {calls.map((call) => {
                  const allowed = call.missing.length === 0;
                  return (
                    <li
                      key={call.tool}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-2.5 py-1.5 text-xs ring-1 ring-foreground/10",
                        allowed
                          ? "bg-muted/30"
                          : "bg-muted/20 text-muted-foreground"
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
                          : `Needs ${call.missing.map((scope) => scopeLabels[scope]).join(", ")}`}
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
