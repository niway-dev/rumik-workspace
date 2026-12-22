import { useState, type FormEvent } from "react";
import { deriveConvexCloudUrl } from "@rumik/application/byoc";
import { parseServerOrigin } from "@/lib/deep-link";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import styles from "./servers.module.css";

export interface JoinRequest {
  /** Normalized `https://` origin of the server the invite names. */
  readonly serverOrigin: string;
  readonly inviteToken: string;
}

export interface TrustedServer {
  readonly request: JoinRequest;
  readonly convexUrl: string;
  readonly convexSiteUrl: string;
  readonly label: string;
}

/**
 * Host-Trust gate. An invite link can name any server, so nothing connects, and no credential or
 * invite token leaves the device, until the member has seen the exact host and confirmed it. The
 * host is shown as the browser will resolve it (look-alike names appear in punycode).
 */
export function HostTrustCard({
  request,
  onTrust,
  onCancel,
}: {
  request: JoinRequest;
  onTrust: (server: TrustedServer) => void;
  onCancel: () => void;
}) {
  const origin = parseServerOrigin(request.serverOrigin);
  const host = origin.ok ? origin.host : request.serverOrigin;
  const derived = deriveConvexCloudUrl(request.serverOrigin);
  const [convexUrl, setConvexUrl] = useState(derived ?? "");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!origin.ok) {
      setError(origin.reason);
      return;
    }
    const deployment = parseServerOrigin(convexUrl);
    if (!deployment.ok) {
      setError(`Convex URL: ${deployment.reason}`);
      return;
    }
    onTrust({
      request,
      convexUrl: deployment.origin,
      convexSiteUrl: origin.origin,
      label: host,
    });
  };

  return (
    <div className={styles.overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="host-trust-title"
        className={styles.dialog}
      >
        <Card
          title={<span id="host-trust-title">Trust this server?</span>}
          description="An invite link asked this app to connect to the server below. Only continue if you know and trust it."
        >
          <form className={styles.stack} onSubmit={submit}>
            <p className={styles.hostLabel}>Host</p>
            <p className={styles.host} data-testid="trusted-host">
              {host}
            </p>
            {derived === null ? (
              <label className={styles.field}>
                Convex URL of this server
                <TextField
                  type="url"
                  inputMode="url"
                  placeholder="https://your-deployment.convex.cloud"
                  value={convexUrl}
                  onChange={(event) => setConvexUrl(event.target.value)}
                  required
                />
              </label>
            ) : (
              <p className={styles.muted}>Deployment: {derived}</p>
            )}
            <p className={styles.muted}>
              You will sign in on this server with your own account. Rumik does not contact it until
              you confirm.
            </p>
            {error !== null && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.actions}>
              <Button type="submit" variant="primary">
                Trust {host} and connect
              </Button>
              <Button type="button" onClick={onCancel}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
