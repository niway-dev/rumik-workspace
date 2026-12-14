import { useState, type FormEvent } from "react";
import { parseDeepLink, parseServerOrigin } from "@/lib/deep-link";
import { createServerProfile, type ServerProfile } from "@/lib/server-profile";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { TextField } from "@/ui/text-field";
import type { JoinRequest } from "./host-trust-card";
import styles from "./servers.module.css";

type Mode = "choose" | "join" | "byoc";

/**
 * The two ways to reach a server: an invite link (goes through the Host-Trust gate) or the
 * addresses of a Convex deployment the member runs (BYOC / self-hosted).
 */
export function AddServerPanel({
  uniqueId,
  onJoin,
  onAdd,
  onCancel,
}: {
  uniqueId: (base: string) => string;
  onJoin: (request: JoinRequest) => void;
  onAdd: (profile: ServerProfile) => void;
  onCancel?: () => void;
}) {
  const [mode, setMode] = useState<Mode>("choose");

  if (mode === "join") {
    return <JoinForm onJoin={onJoin} onBack={() => setMode("choose")} />;
  }
  if (mode === "byoc") {
    return <ByocForm uniqueId={uniqueId} onAdd={onAdd} onBack={() => setMode("choose")} />;
  }
  return (
    <Card title="Add a server" description="What do you want to do?">
      <div className={styles.choices}>
        <Button type="button" onClick={() => setMode("join")}>
          Join a server / paste invite link
        </Button>
        <Button type="button" onClick={() => setMode("byoc")}>
          Add BYOC / Self-hosted server
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function JoinForm({
  onJoin,
  onBack,
}: {
  onJoin: (request: JoinRequest) => void;
  onBack: () => void;
}) {
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const parsed = parseDeepLink(link.trim());
    if (!parsed.ok) {
      setError(parsed.reason);
      return;
    }
    if (parsed.link.kind !== "join") {
      setError("That is not an invite link.");
      return;
    }
    setError(null);
    onJoin({ serverOrigin: parsed.link.serverOrigin, inviteToken: parsed.link.inviteToken });
  };

  return (
    <Card title="Join a server" description="Paste the invite link you were sent.">
      <form className={styles.stack} onSubmit={submit}>
        <label className={styles.field}>
          Invite link
          <TextField
            placeholder="rumik://join?server=https%3A%2F%2F…&token=…"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            required
          />
        </label>
        {error !== null && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button type="submit" variant="primary">
            Continue
          </Button>
          <Button type="button" onClick={onBack}>
            Back
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ByocForm({
  uniqueId,
  onAdd,
  onBack,
}: {
  uniqueId: (base: string) => string;
  onAdd: (profile: ServerProfile) => void;
  onBack: () => void;
}) {
  const [label, setLabel] = useState("");
  const [convexUrl, setConvexUrl] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [webUrl, setWebUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const deployment = parseServerOrigin(convexUrl);
    if (!deployment.ok) return setError(`Convex Cloud URL: ${deployment.reason}`);
    const site = parseServerOrigin(siteUrl);
    if (!site.ok) return setError(`Convex Site URL: ${site.reason}`);
    let web: string | undefined;
    if (webUrl.trim() !== "") {
      const parsedWeb = parseServerOrigin(webUrl);
      if (!parsedWeb.ok) return setError(`Web URL: ${parsedWeb.reason}`);
      web = parsedWeb.origin;
    }
    const name = label.trim() || site.host;
    setError(null);
    onAdd(
      createServerProfile({
        id: uniqueId(name),
        label: name,
        kind: new URL(deployment.origin).hostname.endsWith(".convex.cloud")
          ? "byoc"
          : "self-hosted",
        convexUrl: deployment.origin,
        convexSiteUrl: site.origin,
        webUrl: web,
      }),
    );
  };

  return (
    <Card
      title="Add BYOC / Self-hosted server"
      description="Connect to a Convex deployment you run."
    >
      <form className={styles.stack} onSubmit={submit}>
        <label className={styles.field}>
          Label
          <TextField
            placeholder="Acme engineering"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          Convex Cloud URL
          <TextField
            type="url"
            inputMode="url"
            placeholder="https://acme.convex.cloud"
            value={convexUrl}
            onChange={(event) => setConvexUrl(event.target.value)}
            required
          />
        </label>
        <label className={styles.field}>
          Convex Site URL
          <TextField
            type="url"
            inputMode="url"
            placeholder="https://acme.convex.site"
            value={siteUrl}
            onChange={(event) => setSiteUrl(event.target.value)}
            required
          />
        </label>
        <label className={styles.field}>
          Web URL (optional)
          <TextField
            type="url"
            inputMode="url"
            placeholder="https://rumik.acme.com"
            value={webUrl}
            onChange={(event) => setWebUrl(event.target.value)}
          />
        </label>
        {error !== null && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button type="submit" variant="primary">
            Add server
          </Button>
          <Button type="button" onClick={onBack}>
            Back
          </Button>
        </div>
      </form>
    </Card>
  );
}
