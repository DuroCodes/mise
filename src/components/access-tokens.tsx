import { CopyIcon, PlusIcon } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/inline-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  createAccessToken,
  listAccessTokens,
  revokeAccessToken,
  type AccessToken,
} from "@/lib/api";
import { tokenScopes, type TokenInput } from "@/shared/access-tokens";

const scopeLabels: Record<TokenInput["scopes"][number], string> = {
  "recipes:read": "Read recipes",
  "recipes:write": "Create recipes",
  "pantry:read": "Read pantry",
  "pantry:write": "Manage pantry",
  "plan:read": "Read meal plan",
  "plan:write": "Manage meal plan",
  "shopping:read": "Read shopping list",
  "shopping:write": "Manage shopping list",
};

function CopyField({ label, value }: { label: string; value: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Select the text and copy it manually.");
    }
  };

  return (
    <div className="flex min-w-0 gap-2">
      <Input
        readOnly
        aria-label={label}
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        className="font-mono md:text-xs"
      />
      <Button variant="outline" aria-label={`Copy ${label}`} onClick={copy}>
        <CopyIcon /> Copy
      </Button>
    </div>
  );
}

function CreateToken({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scopes, setScopes] = useState<TokenInput["scopes"]>([]);

  const create = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const result = await createAccessToken({
      name: String(data.get("name")).trim(),
      scopes,
      expiresInDays: Number(data.get("expiry") ?? 30) || null,
    });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setSecret(result.value.token);
    onCreated();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        setSecret(null);
        setScopes([]);
        setError(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <PlusIcon /> Create access token
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md" showCloseButton={!pending}>
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>Copy your access token</DialogTitle>
              <DialogDescription>
                This is the only time Mise will show it. Save it in your
                client’s bearer token field and keep it private.
              </DialogDescription>
            </DialogHeader>
            <CopyField label="Access token" value={secret} />
            <DialogFooter>
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Create access token</DialogTitle>
              <DialogDescription>
                Anyone with this token can act on your behalf. Choose only the
                permissions this app needs. Manage includes deleting items.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={create}>
              <div className="flex gap-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Label htmlFor="token-name">Name</Label>
                  <Input
                    id="token-name"
                    name="name"
                    placeholder="Kitchen assistant"
                    autoComplete="off"
                    maxLength={80}
                    required
                    pattern=".*\S.*"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="token-expiry">Expires in</Label>
                  <Select name="expiry" defaultValue="30">
                    <SelectTrigger id="token-expiry" className="w-28">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[7, 30, 90, 365].map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {days} days
                        </SelectItem>
                      ))}
                      <SelectItem value="0">Never</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <fieldset className="grid grid-cols-2 gap-x-2 gap-y-3">
                <legend className="mb-3 font-medium">Permissions</legend>
                {tokenScopes.map((scope) => (
                  <label key={scope} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      checked={scopes.includes(scope)}
                      onChange={(event) =>
                        setScopes(
                          event.target.checked
                            ? [...scopes, scope]
                            : scopes.filter((entry) => entry !== scope)
                        )
                      }
                    />
                    {scopeLabels[scope]}
                  </label>
                ))}
              </fieldset>
              <InlineError message={error} />
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline" disabled={pending}>
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" disabled={pending || !scopes.length}>
                  {pending ? "Creating" : "Create token"}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const date = (value: string) => new Date(value).toLocaleDateString();

function TokenRow({
  token,
  onRevoked,
}: {
  token: AccessToken;
  onRevoked: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [now] = useState(() => Date.now());
  const revoke = async () => {
    setPending(true);
    const result = await revokeAccessToken(token.id);
    setPending(false);
    if (!result.ok) return toast.error(result.error);
    onRevoked();
    toast.success("Access token revoked");
  };
  return (
    <div className="flex items-start gap-2 border-t pt-3">
      <div className="min-w-0 flex-1 space-y-1 text-xs text-muted-foreground">
        <p className="text-sm font-medium wrap-anywhere text-foreground">
          {token.name}
        </p>
        <p>{token.scopes.map((scope) => scopeLabels[scope]).join(" · ")}</p>
        <p>
          {token.lastUsedAt
            ? `Last used ${date(token.lastUsedAt)}`
            : "Never used"}
          {" · "}
          {token.expiresAt
            ? `${Date.parse(token.expiresAt) <= now ? "Expired" : "Expires"} ${date(token.expiresAt)}`
            : "No expiration"}
        </p>
      </div>
      <Dialog>
        <DialogTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Revoke ${token.name}`}
          >
            Revoke
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6 wrap-anywhere">
              Revoke {token.name}?
            </DialogTitle>
            <DialogDescription>
              Apps using this token will immediately lose access to Mise.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button variant="destructive" onClick={revoke} disabled={pending}>
              {pending ? "Revoking" : "Revoke token"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AccessTokens() {
  const [tokens, setTokens] = useState<AccessToken[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);

  useEffect(() => {
    let active = true;
    listAccessTokens().then((result) => {
      if (!active) return;
      if (!result.ok) return setError(result.error);
      setTokens(result.value);
      setError(null);
    });
    return () => {
      active = false;
    };
  }, [version]);

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Create a personal access token for each app that uses the Mise API. For
        MCP assistants, use this server URL and choose bearer token
        authentication.
      </p>
      <CopyField
        label="MCP server URL"
        value={`${window.location.origin}/mcp`}
      />
      {tokens.map((token) => (
        <TokenRow
          key={token.id}
          token={token}
          onRevoked={() => {
            setTokens((current) =>
              current.filter((entry) => entry.id !== token.id)
            );
            refresh();
          }}
        />
      ))}
      {error && (
        <div className="flex items-center gap-2">
          <InlineError message={error} />
          <Button size="sm" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}
      <CreateToken onCreated={refresh} />
    </>
  );
}
