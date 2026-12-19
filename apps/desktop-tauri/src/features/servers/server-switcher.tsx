import { useState } from "react";
import { DropdownMenuItem } from "@rumik/web-ui";
import { formatErrorMessage } from "@/lib/auth-session-store";
import { serverHost, type ServerKind, type ServerProfile } from "@/lib/server-profile";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { AddServerPanel } from "./add-server-panel";
import type { JoinRequest } from "./host-trust-card";
import { useServers } from "./servers-context";
import styles from "./servers.module.css";

const KIND_LABEL: Record<ServerKind, string> = {
  byoc: "BYOC",
  invited: "Invited",
  trial: "Trial",
  "self-hosted": "Self-hosted",
};

/** A server's host without the Convex suffix: `effervescent-swordfish-552.convex.site` becomes `effervescent-swordfish-552`. */
export function shortHost(profile: Pick<ServerProfile, "convexSiteUrl">): string {
  return serverHost(profile).replace(/\.convex\.(site|cloud)$/, "");
}

/**
 * Opens the server and account switcher as a quiet pill: the short host and "Change", with the full
 * URL as its tooltip. The dot is neutral on purpose: the switcher has no connectivity signal, and a
 * green one would claim a connection nobody checked. Renders nothing outside `ServerSessionProvider`.
 */
export function ServerSwitcherButton() {
  const servers = useServers();
  if (servers === null) return null;
  const active = servers.profiles.find((profile) => profile.id === servers.activeServerId);
  if (!active) {
    return (
      <Button type="button" variant="ghost" onClick={servers.openSwitcher}>
        Servers
      </Button>
    );
  }
  const host = shortHost(active);
  return (
    <button
      type="button"
      className={styles.serverPill}
      title={active.convexSiteUrl}
      aria-label={`Server ${host}. Change server`}
      onClick={servers.openSwitcher}
    >
      <span className={styles.serverDot} aria-hidden="true" />
      <span className={styles.serverName}>Server · {host}</span>
      <span className={styles.serverChange}>Change</span>
    </button>
  );
}

/** The active server as a row of the sidebar's workspace menu; it opens the same switcher. */
export function ServerSwitcherMenuItem() {
  const servers = useServers();
  if (servers === null) return null;
  const active = servers.profiles.find((profile) => profile.id === servers.activeServerId);
  return (
    <DropdownMenuItem onClick={servers.openSwitcher}>
      {active ? `Server: ${active.label}` : "Servers"}
    </DropdownMenuItem>
  );
}

/**
 * Every server this device knows, with its hosting badge and last account. One click switches; the
 * add panel offers an invite link or a BYOC / self-hosted deployment.
 */
export function ServerSwitcherDialog({
  profiles,
  activeServerId,
  uniqueId,
  onSwitch,
  onRemove,
  onJoin,
  onAdd,
  onClose,
}: {
  profiles: readonly ServerProfile[];
  activeServerId: string | null;
  uniqueId: (base: string) => string;
  onSwitch: (id: string) => void;
  onRemove: (id: string) => Promise<void>;
  onJoin: (request: JoinRequest) => void;
  onAdd: (profile: ServerProfile) => void;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: string): Promise<void> => {
    setBusyId(id);
    setError(null);
    try {
      await onRemove(id);
      setConfirmingRemove(null);
    } catch (cause: unknown) {
      setError(`Could not remove this server: ${formatErrorMessage(cause)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={styles.overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Servers and accounts"
        className={styles.dialog}
      >
        {adding ? (
          <AddServerPanel
            uniqueId={uniqueId}
            onJoin={onJoin}
            onAdd={(profile) => {
              setAdding(false);
              onAdd(profile);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <Card title="Servers and accounts" description="Each server keeps its own sign-in.">
            <ul className={styles.list}>
              {profiles.map((profile) => {
                const active = profile.id === activeServerId;
                return (
                  <li key={profile.id} className={styles.row} data-active={active}>
                    <button
                      type="button"
                      className={styles.rowMain}
                      aria-current={active ? "true" : undefined}
                      onClick={() => {
                        if (!active) onSwitch(profile.id);
                        onClose();
                      }}
                    >
                      <span className={styles.rowTitle}>
                        {profile.label}
                        <span className={styles.badge}>{KIND_LABEL[profile.kind]}</span>
                        {active ? <span className={styles.badge}>Active</span> : null}
                      </span>
                      <span className={styles.rowMeta}>{serverHost(profile)}</span>
                      <span className={styles.rowMeta}>
                        {profile.lastEmail ?? "Not signed in yet"}
                      </span>
                    </button>
                    {confirmingRemove === profile.id ? (
                      <span className={styles.actions}>
                        <Button
                          type="button"
                          variant="danger"
                          disabled={busyId === profile.id}
                          onClick={() => void remove(profile.id)}
                        >
                          Remove and sign out
                        </Button>
                        <Button type="button" onClick={() => setConfirmingRemove(null)}>
                          Keep
                        </Button>
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove ${profile.label}`}
                        onClick={() => setConfirmingRemove(profile.id)}
                      >
                        Remove
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {error !== null && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.actions}>
              <Button type="button" variant="primary" onClick={() => setAdding(true)}>
                + Add server / Join by invite
              </Button>
              <Button type="button" onClick={onClose}>
                Close
              </Button>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
