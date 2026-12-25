import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  DiscardConfirm,
} from "@rumik/web-ui";

import { Actions, FormRow, Grow, List, Muted, NativeSelect, Row } from "@/components/page";
import { ConnectCliBlock, ConnectCliSection } from "./connect-cli";
import { ConnectMcpBlock, ConnectMcpSection } from "./connect-mcp";

export type AgentScope = "read" | "drafts:write" | "publish" | "lease";

export type AgentView = {
  id: string;
  name: string;
  status: "active" | "archived";
  createdAt: number;
  activeKeyCount: number;
};

export type AgentKeyView = {
  id: string;
  keyPrefix: string;
  label?: string;
  scopes: AgentScope[];
  /** Absent: every team the member is in when the key is used. */
  teamIds?: string[];
  personalScope: boolean;
  createdAt: number;
  expiresAt?: number;
  revokedAt?: number;
  lastUsedAt?: number;
};

export type TeamOption = { teamId: string; name: string };

export type MintInput = {
  label?: string;
  scopes: AgentScope[];
  /** Absent: all the member's teams. Never an empty list (the server refuses it). */
  teamIds?: string[];
  personalScope: boolean;
  /** `null`: the key never expires. */
  expiresInDays: 30 | 90 | 365 | null;
};

export type MintedKey = { key: string; keyPrefix: string };

const SCOPE_COPY: Record<AgentScope, { label: string; hint: string }> = {
  read: { label: "read", hint: "list and read issues" },
  "drafts:write": { label: "drafts:write", hint: "write into your private drafts" },
  lease: { label: "lease", hint: "claim an issue and start it" },
  publish: { label: "publish", hint: "writes live without review" },
};

const DEFAULT_SCOPES: AgentScope[] = ["read", "drafts:write", "lease"];
const SCOPE_ORDER: AgentScope[] = ["read", "drafts:write", "lease", "publish"];
const EXPIRY_OPTIONS = [
  { value: "90", label: "90 days (default)" },
  { value: "30", label: "30 days" },
  { value: "365", label: "365 days" },
  { value: "none", label: "No expiry" },
] as const;

const styles = stylex.create({
  lists: { display: "flex", flexDirection: "column", gap: "12px", marginTop: "24px" },
  keys: { display: "flex", flexDirection: "column", gap: "6px", paddingBlock: "4px 14px" },
  prefix: { color: v5.ink, fontFamily: v5.fontMono, fontSize: typeScale.small },
  dim: { color: v5.ink3 },
  checks: { display: "flex", flexDirection: "column", gap: "6px" },
  check: { alignItems: "center", display: "flex", fontSize: typeScale.ui, gap: "6px" },
  checkHint: { color: v5.ink3, fontSize: typeScale.small },
  warn: { color: v5.dink },
  form: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  dialogShell: {
    gridTemplateColumns: "minmax(0, 1fr)",
    maxHeight: "calc(100dvh - 2rem)",
    overflowY: "auto",
  },
  revealDialog: {
    gridTemplateColumns: "minmax(0, 1fr)",
    maxHeight: "calc(100dvh - 2rem)",
    maxWidth: {
      "@media (min-width: 640px)": "36rem",
      default: "calc(100% - 2rem)",
    },
    overflowY: "auto",
  },
  revealRow: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    minWidth: 0,
  },
  reveal: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    flex: "1 1 auto",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    minWidth: 0,
    overflowWrap: "anywhere",
    padding: "10px 12px",
    userSelect: "all",
  },
  setupTabs: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "4px",
    paddingBottom: "8px",
  },
  setupTab: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    fontWeight: 500,
    paddingBlock: "5px",
    paddingInline: "10px",
  },
  setupTabActive: {
    backgroundColor: v5.hov,
    borderColor: v5.line,
    color: v5.ink,
  },
  setupPanel: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
});

/** To the minute, in the reader's locale: `Dec 12, 2026, 7:51 PM`. */
export function formatMinute(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The rule shown in the key table: `expired` and `revoked` keys are history, not controls. */
export function keyState(key: AgentKeyView, now: number): "active" | "revoked" | "expired" {
  if (key.revokedAt !== undefined) return "revoked";
  if (key.expiresAt !== undefined && key.expiresAt <= now) return "expired";
  return "active";
}

export type AgentsViewProps = {
  agents: AgentView[];
  teams: TeamOption[];
  /** The Convex site URL the CLI connects to (`https://<deployment>.convex.site`). */
  siteUrl: string;
  /** Renders the keys of one agent. A slot, so the container owns the per-agent query. */
  renderKeys(agent: AgentView): React.ReactNode;
  onCreate(name: string): Promise<void>;
  onArchive(agentId: string): Promise<void>;
  onMint(agentId: string, input: MintInput): Promise<MintedKey>;
};

/** Settings → Agents: the member's agents, each with its keys; every action is online-only. */
export function AgentsView({
  agents,
  teams,
  siteUrl,
  renderKeys,
  onCreate,
  onArchive,
  onMint,
}: AgentsViewProps) {
  const [name, setName] = useState("");
  const [minting, setMinting] = useState<AgentView | null>(null);
  const active = agents.filter((agent) => agent.status === "active");
  const archived = agents.filter((agent) => agent.status === "archived");

  return (
    <>
      <FormRow
        onSubmit={() => {
          const trimmed = name.trim();
          if (trimmed === "") return;
          // A failed create already toasted; keep the typed name for another try.
          void onCreate(trimmed).then(
            () => setName(""),
            () => undefined,
          );
        }}
      >
        <Field>
          <FieldLabel htmlFor="agent-name">Agent name</FieldLabel>
          <Input
            id="agent-name"
            required
            maxLength={60}
            placeholder="Claude Code on my laptop"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Button type="submit" size="sm" disabled={name.trim() === ""}>
          Create agent
        </Button>
      </FormRow>

      <div {...stylex.props(styles.lists)}>
        {active.length === 0 ? (
          <Muted>No agents yet. Create one, then mint a key for it.</Muted>
        ) : (
          <List>
            {active.map((agent) => (
              <div key={agent.id}>
                <Row>
                  <Grow>
                    {agent.name}
                    <Muted>
                      Created {formatMinute(agent.createdAt)} · {agent.activeKeyCount} active{" "}
                      {agent.activeKeyCount === 1 ? "key" : "keys"}
                    </Muted>
                  </Grow>
                  <Actions>
                    <Button variant="outline" size="sm" onClick={() => setMinting(agent)}>
                      Mint key
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Archive ${agent.name}`}
                      onClick={() => void onArchive(agent.id)}
                    >
                      Archive
                    </Button>
                  </Actions>
                </Row>
                <div {...stylex.props(styles.keys)}>{renderKeys(agent)}</div>
              </div>
            ))}
          </List>
        )}

        {archived.length > 0 ? (
          <List>
            {archived.map((agent) => (
              <Row key={agent.id}>
                <Grow>
                  <span {...stylex.props(styles.dim)}>{agent.name}</span>
                </Grow>
                <Badge variant="outline">Archived</Badge>
              </Row>
            ))}
          </List>
        ) : null}
      </div>

      <ConnectCliSection siteUrl={siteUrl} />
      <ConnectMcpSection siteUrl={siteUrl} />

      {minting === null ? null : (
        <MintKeyDialog
          key={minting.id}
          agent={minting}
          teams={teams}
          siteUrl={siteUrl}
          onMint={(input) => onMint(minting.id, input)}
          onClose={() => setMinting(null)}
        />
      )}
    </>
  );
}

export type KeysTableProps = {
  keys: AgentKeyView[];
  teams: TeamOption[];
  now: number;
  onRevoke(keyId: string): Promise<void>;
};

/** Keys by prefix: scopes, teams, last use (to the minute), expiry, and Revoke. */
export function KeysTable({ keys, teams, now, onRevoke }: KeysTableProps) {
  if (keys.length === 0) return <Muted>No keys. Mint one to let this agent in.</Muted>;
  const teamName = (id: string) => teams.find((team) => team.teamId === id)?.name ?? "Unknown team";
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Key</TableHead>
          <TableHead>Scopes</TableHead>
          <TableHead>Teams</TableHead>
          <TableHead>Last used</TableHead>
          <TableHead>Expires</TableHead>
          <TableHead aria-label="Actions" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {keys.map((key) => {
          const state = keyState(key, now);
          return (
            <TableRow key={key.id}>
              <TableCell>
                <span {...stylex.props(styles.prefix, state !== "active" && styles.dim)}>
                  {key.keyPrefix}…
                </span>
                {key.label === undefined ? null : <Muted>{key.label}</Muted>}
              </TableCell>
              <TableCell>
                {key.scopes.join(", ")}
                {key.personalScope ? <Muted>reads your private drafts</Muted> : null}
              </TableCell>
              <TableCell>
                {key.teamIds === undefined ? "All my teams" : key.teamIds.map(teamName).join(", ")}
              </TableCell>
              <TableCell>
                {key.lastUsedAt === undefined ? "Never" : formatMinute(key.lastUsedAt)}
              </TableCell>
              <TableCell>
                {key.expiresAt === undefined ? "Never" : formatMinute(key.expiresAt)}
              </TableCell>
              <TableCell>
                {state === "active" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Revoke ${key.keyPrefix}`}
                    onClick={() => void onRevoke(key.id)}
                  >
                    Revoke
                  </Button>
                ) : (
                  <Badge variant="outline">{state === "revoked" ? "Revoked" : "Expired"}</Badge>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

type MintDialogProps = {
  agent: AgentView;
  teams: TeamOption[];
  siteUrl: string;
  onMint(input: MintInput): Promise<MintedKey>;
  onClose(): void;
};

/**
 * Mint a key, then show it once. The secret lives only in this component's state: closing the
 * dialog unmounts it, and nothing else (no query, no storage) ever holds it.
 */
export function MintKeyDialog({ agent, teams, siteUrl, onMint, onClose }: MintDialogProps) {
  const checkId = useId();
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<AgentScope[]>(DEFAULT_SCOPES);
  const [allTeams, setAllTeams] = useState(true);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [personalScope, setPersonalScope] = useState(false);
  const [expiry, setExpiry] = useState<(typeof EXPIRY_OPTIONS)[number]["value"]>("90");
  const [busy, setBusy] = useState(false);
  const [minted, setMinted] = useState<MintedKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [setupTab, setSetupTab] = useState<"cli" | "mcp">("cli");

  const toggle = <T,>(list: T[], item: T): T[] =>
    list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
  const canMint = scopes.length > 0 && (allTeams || teamIds.length > 0) && !busy;

  const submit = async () => {
    setBusy(true);
    try {
      const trimmed = label.trim();
      setMinted(
        await onMint({
          ...(trimmed === "" ? {} : { label: trimmed }),
          scopes: SCOPE_ORDER.filter((scope) => scopes.includes(scope)),
          ...(allTeams ? {} : { teamIds }),
          personalScope,
          expiresInDays: expiry === "none" ? null : (Number(expiry) as 30 | 90 | 365),
        }),
      );
    } catch {
      // The container already toasted the error; the form stays open to retry.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        // The key is shown once: Escape, the X or a press outside must not lose it silently.
        if (minted !== null && !copied) setLeaving(true);
        else onClose();
      }}
    >
      <DiscardConfirm
        open={leaving}
        title="Close without copying the key?"
        description="The key cannot be shown again. You would have to mint a new one."
        keepLabel="Go back"
        discardLabel="Close anyway"
        onKeep={() => setLeaving(false)}
        onDiscard={onClose}
      />
      <DialogContent style={minted === null ? styles.dialogShell : styles.revealDialog}>
        {minted === null ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            {...stylex.props(styles.form)}
          >
            <DialogHeader>
              <DialogTitle>Mint a key for {agent.name}</DialogTitle>
              <DialogDescription>
                The key is shown once. Revoke it here at any time.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="key-label">Label (optional)</FieldLabel>
              <Input
                id="key-label"
                maxLength={60}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
            <fieldset {...stylex.props(styles.checks)}>
              <legend>Scopes</legend>
              {SCOPE_ORDER.map((scope) => (
                <label
                  key={scope}
                  id={`${checkId}-${scope}`}
                  htmlFor={`${checkId}-${scope}-box`}
                  {...stylex.props(styles.check)}
                >
                  <Checkbox
                    id={`${checkId}-${scope}-box`}
                    aria-labelledby={`${checkId}-${scope}`}
                    checked={scopes.includes(scope)}
                    onCheckedChange={() => setScopes((current) => toggle(current, scope))}
                  />
                  <span>{SCOPE_COPY[scope].label}</span>
                  <span {...stylex.props(styles.checkHint, scope === "publish" && styles.warn)}>
                    {SCOPE_COPY[scope].hint}
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset {...stylex.props(styles.checks)}>
              <legend>Teams</legend>
              <label
                id={`${checkId}-all`}
                htmlFor={`${checkId}-all-box`}
                {...stylex.props(styles.check)}
              >
                <Checkbox
                  id={`${checkId}-all-box`}
                  aria-labelledby={`${checkId}-all`}
                  checked={allTeams}
                  onCheckedChange={setAllTeams}
                />
                <span>All my teams</span>
              </label>
              {allTeams
                ? null
                : teams.map((team) => (
                    <label
                      key={team.teamId}
                      id={`${checkId}-${team.teamId}`}
                      htmlFor={`${checkId}-${team.teamId}-box`}
                      {...stylex.props(styles.check)}
                    >
                      <Checkbox
                        id={`${checkId}-${team.teamId}-box`}
                        aria-labelledby={`${checkId}-${team.teamId}`}
                        checked={teamIds.includes(team.teamId)}
                        onCheckedChange={() =>
                          setTeamIds((current) => toggle(current, team.teamId))
                        }
                      />
                      <span>{team.name}</span>
                    </label>
                  ))}
            </fieldset>
            <label
              id={`${checkId}-personal`}
              htmlFor={`${checkId}-personal-box`}
              {...stylex.props(styles.check)}
            >
              <Checkbox
                id={`${checkId}-personal-box`}
                aria-labelledby={`${checkId}-personal`}
                checked={personalScope}
                onCheckedChange={setPersonalScope}
              />
              <span>Personal scope</span>
              <span {...stylex.props(styles.checkHint)}>read your private drafts</span>
            </label>
            <Field>
              <FieldLabel htmlFor="key-expiry">Expires</FieldLabel>
              <NativeSelect
                id="key-expiry"
                value={expiry}
                onChange={(event) => setExpiry(event.target.value as typeof expiry)}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!canMint}>
                Mint key
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div {...stylex.props(styles.form)}>
            <DialogHeader>
              <DialogTitle>Key for {agent.name}</DialogTitle>
              <DialogDescription>
                Copy this key now. Once you close this dialog it is hidden forever — Rumik keeps
                only its hash.
              </DialogDescription>
            </DialogHeader>
            <div {...stylex.props(styles.revealRow)}>
              <div aria-label="New key" {...stylex.props(styles.reveal)}>
                {minted.key}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(minted.key).then(
                    () => setCopied(true),
                    () => undefined,
                  );
                }}
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <div role="tablist" aria-label="Setup method" {...stylex.props(styles.setupTabs)}>
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === "cli"}
                {...stylex.props(styles.setupTab, setupTab === "cli" && styles.setupTabActive)}
                onClick={() => setSetupTab("cli")}
              >
                CLI
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === "mcp"}
                {...stylex.props(styles.setupTab, setupTab === "mcp" && styles.setupTabActive)}
                onClick={() => setSetupTab("mcp")}
              >
                MCP
              </button>
            </div>
            <div role="tabpanel" {...stylex.props(styles.setupPanel)}>
              {setupTab === "cli" ? (
                <>
                  <Muted>
                    Run these commands to connect the CLI. The key above is already filled in.
                  </Muted>
                  <ConnectCliBlock siteUrl={siteUrl} apiKey={minted.key} />
                </>
              ) : (
                <>
                  <Muted>Register the MCP server with Claude Code or another MCP client.</Muted>
                  <ConnectMcpBlock siteUrl={siteUrl} apiKey={minted.key} />
                </>
              )}
            </div>
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
