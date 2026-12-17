import { PlusIcon } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { toast } from "sonner";
import { CopyField } from "@/components/access-tokens";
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
  createOAuthClient,
  deleteOAuthClient,
  listOAuthApps,
  listOAuthClients,
  revokeOAuthApp,
  type CreatedOAuthClient,
  type OAuthApp,
  type OAuthAuthMethod,
  type OAuthClientRecord,
} from "@/lib/api";
import { sourceHost } from "@/lib/view";
import { scopeLabels } from "@/shared/access-tokens";

const date = (value: string) => new Date(value).toLocaleDateString();

function RegisterOAuthClient({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<CreatedOAuthClient | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const result = await createOAuthClient({
      name: String(data.get("name") ?? "").trim(),
      redirectUri: String(data.get("redirectUri") ?? "").trim(),
      authMethod: String(
        data.get("authMethod") ?? "client_secret_basic"
      ) as OAuthAuthMethod,
    });
    setPending(false);
    if (!result.ok) return setError(result.error);
    setCreated(result.value);
    onCreated();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        setCreated(null);
        setError(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <PlusIcon /> Register OAuth client
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md" showCloseButton={!pending}>
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>Save your OAuth credentials</DialogTitle>
              <DialogDescription>
                {created.clientSecret
                  ? "This is the only time Mise will show the client secret. Copy both values into your MCP client."
                  : "Copy this client ID into your MCP client."}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Client ID</Label>
                <CopyField label="Client ID" value={created.clientId} />
              </div>
              {created.clientSecret && (
                <div className="space-y-1.5">
                  <Label>Client secret</Label>
                  <CopyField
                    label="Client secret"
                    value={created.clientSecret}
                  />
                </div>
              )}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Register OAuth client</DialogTitle>
              <DialogDescription>
                Most MCP clients register themselves automatically. Only add one
                here if your client asks for a pre-registered Client ID and
                Secret.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={submit}>
              <div className="space-y-2">
                <Label htmlFor="oauth-client-name">App name</Label>
                <Input
                  id="oauth-client-name"
                  name="name"
                  placeholder="Gemini"
                  autoComplete="off"
                  maxLength={80}
                  required
                  pattern=".*\S.*"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="oauth-redirect-uri">Redirect URL</Label>
                <Input
                  id="oauth-redirect-uri"
                  name="redirectUri"
                  type="url"
                  placeholder="https://example.com/oauth/callback"
                  autoComplete="off"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="oauth-auth-method">Client authentication</Label>
                <Select name="authMethod" defaultValue="client_secret_basic">
                  <SelectTrigger id="oauth-auth-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="client_secret_basic">
                      Client secret (HTTP Basic)
                    </SelectItem>
                    <SelectItem value="client_secret_post">
                      Client secret (POST body)
                    </SelectItem>
                    <SelectItem value="none">Public client (PKCE)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <InlineError message={error} />
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline" disabled={pending}>
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" disabled={pending}>
                  {pending ? "Registering" : "Register client"}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConnectedAppRow({
  app,
  onRevoked,
}: {
  app: OAuthApp;
  onRevoked: () => void;
}) {
  const [pending, setPending] = useState(false);
  const revoke = async () => {
    setPending(true);
    const result = await revokeOAuthApp(app.id);
    setPending(false);
    if (!result.ok) return toast.error(result.error);
    onRevoked();
    toast.success("App disconnected");
  };

  return (
    <div className="flex items-start gap-2 border-t pt-3">
      <div className="min-w-0 flex-1 space-y-1 text-xs text-muted-foreground">
        <p className="text-sm font-medium wrap-anywhere text-foreground">
          {app.name}
        </p>
        {app.scopes.length > 0 && (
          <p>{app.scopes.map((scope) => scopeLabels[scope]).join(" · ")}</p>
        )}
        <p>
          {app.uri ? `${sourceHost(app.uri)} · ` : ""}
          {app.updatedAt
            ? `Authorized ${date(app.updatedAt)}`
            : app.createdAt
              ? `Authorized ${date(app.createdAt)}`
              : "Connected via OAuth"}
        </p>
      </div>
      <Dialog>
        <DialogTrigger asChild>
          <Button size="sm" variant="outline" aria-label={`Revoke ${app.name}`}>
            Revoke
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6 wrap-anywhere">
              Disconnect {app.name}?
            </DialogTitle>
            <DialogDescription>
              This app will immediately lose access to Mise until you authorize
              it again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button variant="destructive" onClick={revoke} disabled={pending}>
              {pending ? "Disconnecting" : "Disconnect app"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OAuthClientRow({
  client,
  onDeleted,
}: {
  client: OAuthClientRecord;
  onDeleted: () => void;
}) {
  const [pending, setPending] = useState(false);
  const remove = async () => {
    setPending(true);
    const result = await deleteOAuthClient(client.clientId);
    setPending(false);
    if (!result.ok) return toast.error(result.error);
    onDeleted();
    toast.success("OAuth client removed");
  };

  return (
    <div className="flex items-start gap-2 border-t pt-3">
      <div className="min-w-0 flex-1 space-y-1 text-xs text-muted-foreground">
        <p className="text-sm font-medium wrap-anywhere text-foreground">
          {client.name}
        </p>
        <p className="font-mono break-all">{client.clientId}</p>
        {client.redirectUris.length > 0 && (
          <p className="break-all">{client.redirectUris.join(", ")}</p>
        )}
      </div>
      <Dialog>
        <DialogTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Remove ${client.name}`}
          >
            Remove
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6 wrap-anywhere">
              Remove {client.name}?
            </DialogTitle>
            <DialogDescription>
              Any active OAuth connections using this client ID will stop
              working immediately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button variant="destructive" onClick={remove} disabled={pending}>
              {pending ? "Removing" : "Remove client"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function OAuthIntegrations() {
  const [apps, setApps] = useState<OAuthApp[]>([]);
  const [clients, setClients] = useState<OAuthClientRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);

  useEffect(() => {
    let active = true;
    Promise.all([listOAuthApps(), listOAuthClients()]).then(
      ([appsResult, clientsResult]) => {
        if (!active) return;
        if (!appsResult.ok) return setError(appsResult.error);
        if (!clientsResult.ok) return setError(clientsResult.error);
        setApps(appsResult.value);
        setClients(clientsResult.value);
        setError(null);
      }
    );
    return () => {
      active = false;
    };
  }, [version]);

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          Connect assistants like Gemini, Claude.ai, or ChatGPT using standard
          OAuth, or use a personal access token below for CLI tools and scripts.
        </p>
        <CopyField
          label="MCP server URL"
          value={`${window.location.origin}/mcp`}
        />
      </div>

      {error && (
        <div className="flex items-center gap-2">
          <InlineError message={error} />
          <Button size="sm" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}

      {apps.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-medium">Connected OAuth apps</h3>
          {apps.map((app) => (
            <ConnectedAppRow
              key={app.id}
              app={app}
              onRevoked={() =>
                setApps((current) =>
                  current.filter((entry) => entry.id !== app.id)
                )
              }
            />
          ))}
        </div>
      )}

      <div className="space-y-3 border-t pt-4">
        <div className="space-y-1">
          <h3 className="text-sm font-medium">OAuth clients</h3>
          <p className="text-sm text-muted-foreground">
            Apps that support Dynamic Client Registration connect automatically
            with just the MCP server URL. Register a client below only if your
            app asks for a Client ID and Secret.
          </p>
        </div>
        {clients.map((client) => (
          <OAuthClientRow
            key={client.clientId}
            client={client}
            onDeleted={refresh}
          />
        ))}
        <RegisterOAuthClient onCreated={refresh} />
      </div>
    </div>
  );
}
