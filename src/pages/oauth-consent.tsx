import { ShieldCheckIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { InlineError } from "@/components/inline-error";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { useTitle } from "@/lib/use-title";
import { sourceHost } from "@/lib/view";
import { AccountShell } from "@/pages/session";
import {
  scopeLabels,
  tokenScopes,
  type TokenScope,
} from "@/shared/access-tokens";

const miseScopeSet = new Set<string>(tokenScopes);

type ClientInfo = {
  name: string;
  uri: string | null;
};

type ClientLookup =
  | { clientId: string; ok: true; client: ClientInfo }
  | { clientId: string; ok: false; message: string };

function OAuthConsentPage() {
  const session = authClient.useSession();
  const location = useLocation();
  const [params] = useSearchParams();
  const clientId = params.get("client_id")?.trim() ?? "";
  const sig = params.get("sig")?.trim() ?? "";
  const rawScope = params.get("scope") ?? "";

  const { requestedMiseScopes, requestedOtherScopes } = useMemo(() => {
    const tokens = rawScope
      .split(/\s+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
    const mise: TokenScope[] = [];
    const other: string[] = [];
    const seen = new Set<string>();
    for (const token of tokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      if (miseScopeSet.has(token)) mise.push(token as TokenScope);
      else other.push(token);
    }
    return { requestedMiseScopes: mise, requestedOtherScopes: other };
  }, [rawScope]);

  const [deselected, setDeselected] = useState<TokenScope[]>([]);
  const [lookup, setLookup] = useState<ClientLookup | null>(null);
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useTitle("Authorize app · Mise");

  const selectedScopes = requestedMiseScopes.filter(
    (scope) => !deselected.includes(scope)
  );

  useEffect(() => {
    if (!session.data || !clientId || !sig) return;
    let active = true;
    authClient.oauth2
      .publicClient({ query: { client_id: clientId } })
      .then((result) => {
        if (!active) return;
        if (result.error || !result.data) {
          setLookup({
            clientId,
            ok: false,
            message:
              result.error?.message || "Could not load details for this app.",
          });
          return;
        }
        const data = result.data as {
          client_name?: string | null;
          client_uri?: string | null;
        };
        setLookup({
          clientId,
          ok: true,
          client: {
            name: data.client_name?.trim() || clientId,
            uri: data.client_uri?.trim() || null,
          },
        });
      })
      .catch(() => {
        if (!active) return;
        setLookup({
          clientId,
          ok: false,
          message: "Could not load details for this app.",
        });
      });
    return () => {
      active = false;
    };
  }, [session.data, clientId, sig]);

  if (session.isPending) {
    return (
      <AccountShell title="Authorize app" lede="Checking your session…">
        <div role="status" className="space-y-2">
          <span className="sr-only">Loading</span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-9 w-full" />
        </div>
      </AccountShell>
    );
  }

  if (!session.data) {
    const back = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(back)}`} replace />;
  }

  if (!clientId || !sig) {
    return (
      <AccountShell
        title="Invalid authorization request"
        lede="This link is missing required OAuth parameters. Start the connection again from your app."
      >
        <Button asChild variant="outline">
          <Link to="/">Back to Mise</Link>
        </Button>
      </AccountShell>
    );
  }

  const loadingClient = lookup?.clientId !== clientId;
  const client =
    lookup?.clientId === clientId && lookup.ok ? lookup.client : null;
  const clientError =
    lookup?.clientId === clientId && !lookup.ok ? lookup.message : null;

  const toggleScope = (scope: TokenScope) =>
    setDeselected((current) =>
      current.includes(scope)
        ? current.filter((entry) => entry !== scope)
        : [...current, scope]
    );

  const respond = async (accept: boolean) => {
    setPending(accept ? "allow" : "deny");
    setError(null);
    const scopesToGrant = [...selectedScopes, ...requestedOtherScopes];
    try {
      const result = await authClient.oauth2.consent({
        accept,
        ...(accept && scopesToGrant.length
          ? { scope: scopesToGrant.join(" ") }
          : {}),
      });
      if (result.error) {
        setPending(null);
        setError(
          result.error.message ||
            "This authorization request may have expired. Try connecting again from your app."
        );
        return;
      }
      const url =
        result.data &&
        typeof result.data === "object" &&
        "url" in result.data &&
        typeof result.data.url === "string"
          ? result.data.url
          : null;
      if (url) {
        window.location.assign(url);
        return;
      }
      setPending(null);
      setError("Missing redirect URL from authorization server.");
    } catch {
      setPending(null);
      setError("Could not complete authorization. Please try again.");
    }
  };

  const clientName = client?.name ?? clientId;
  const stayConnected = requestedOtherScopes.includes("offline_access");
  const canAllow =
    !loadingClient &&
    !clientError &&
    pending === null &&
    (requestedMiseScopes.length === 0 || selectedScopes.length > 0);

  return (
    <AccountShell
      title={loadingClient ? "Authorize app" : `Connect ${clientName}?`}
      lede={`Signed in as ${session.data.user.email}.`}
    >
      {loadingClient ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading app details</span>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-24 w-full" />
          <div className="flex gap-2">
            <Skeleton className="h-9 flex-1" />
            <Skeleton className="h-9 flex-1" />
          </div>
        </div>
      ) : clientError ? (
        <div className="space-y-4">
          <InlineError message={clientError} />
          <Button asChild variant="outline">
            <Link to="/">Back to Mise</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <div className="flex items-start gap-2.5">
              <ShieldCheckIcon
                className="mt-0.5 size-4 shrink-0 text-brand"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium wrap-anywhere text-foreground">
                  {clientName}
                </p>
                {client?.uri && (
                  <p className="text-xs text-muted-foreground">
                    {sourceHost(client.uri)}
                  </p>
                )}
              </div>
            </div>

            {requestedMiseScopes.length > 0 && (
              <fieldset className="space-y-2 border-t pt-3">
                <legend className="mb-2 text-xs font-medium text-muted-foreground">
                  Choose what this app can access
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {requestedMiseScopes.map((scope) => (
                    <label
                      key={scope}
                      className="flex cursor-pointer items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={selectedScopes.includes(scope)}
                        disabled={pending !== null}
                        onChange={() => toggleScope(scope)}
                      />
                      {scopeLabels[scope]}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            {stayConnected && (
              <p className="border-t pt-3 text-xs text-muted-foreground">
                This app will stay connected until you revoke it in Settings →
                Integrations.
              </p>
            )}

            <p className="text-xs text-muted-foreground">
              Manage permissions include adding, editing, and deleting your own
              items. Apps never get admin privileges or token access.
            </p>
          </div>

          <InlineError message={error} />

          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={pending !== null}
              onClick={() => void respond(false)}
            >
              {pending === "deny" ? "Denying" : "Deny"}
            </Button>
            <Button
              type="button"
              className="flex-1"
              disabled={!canAllow}
              onClick={() => void respond(true)}
            >
              {pending === "allow" ? "Connecting" : "Allow access"}
            </Button>
          </div>
        </div>
      )}
    </AccountShell>
  );
}

export { OAuthConsentPage };
