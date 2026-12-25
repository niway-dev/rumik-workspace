/**
 * Settings → Agents and keys, for the web and the desktop: the member's own agents, each with its
 * keys, and how to connect the CLI and an MCP client. Data and callbacks come from the app; every
 * write is online, so an app that cannot reach the server passes `unavailable`.
 */
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { MoreHorizontal, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "../../../ui/badge";
import { Button } from "../../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../ui/dropdown-menu";
import { Field, FieldLabel } from "../../../ui/field";
import { Input } from "../../../ui/input";
import { Avatar } from "../../avatar";
import { SettingsGroup, SettingsPage, type SettingsPageCopy } from "../settings-page";
import {
  DEFAULT_AGENTS_COPY,
  type AgentsCopy,
  type AgentView,
  type MintedKey,
  type MintInput,
  type TeamOption,
} from "./agents-copy";
import { ConnectSections } from "./connect-blocks";
import { MintKeyDialog } from "./mint-key-dialog";

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    minWidth: 0,
  },
  notice: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
  head: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 12px",
    paddingBlock: "12px",
    paddingInline: "16px",
  },
  identity: {
    display: "flex",
    flex: "1 1 200px",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  name: { fontSize: typeScale.ui, fontWeight: 500, margin: 0, overflowWrap: "anywhere" },
  meta: { color: v5.ink2, fontSize: typeScale.label },
  actions: { alignItems: "center", display: "flex", gap: "6px", marginInlineStart: "auto" },
  keys: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: "1px",
  },
  archivedRow: {
    alignItems: "center",
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: { ":first-child": 0, default: "1px" },
    display: "flex",
    gap: "12px",
    justifyContent: "space-between",
    paddingBlock: "10px",
    paddingInline: "16px",
  },
  dim: { color: v5.ink3, fontSize: typeScale.ui },
  error: { color: v5.danger, fontSize: typeScale.ui, margin: 0 },
  form: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
});

export type AgentsViewProps = {
  /** `undefined` while it loads. */
  agents: AgentView[] | undefined;
  /** The teams the member is in: what a key can be scoped to. */
  teams: TeamOption[];
  /** The Convex site URL the CLI connects to (`https://<deployment>.convex.site`). */
  siteUrl: string;
  /** Said in place of the list, with no write controls: offline, or a read the server refused. */
  unavailable?: string;
  /** A refused archive or revoke, said above the list. */
  error?: string | null;
  /** Renders the keys of one agent. A slot, so the app owns the per-agent query. */
  renderKeys(agent: AgentView): ReactNode;
  /** Rejects with an `Error` whose message the dialog says; the name stays. */
  onCreate(name: string): Promise<void>;
  onArchive(agentId: string): void;
  /** Rejects with an `Error` whose message the dialog says; the form stays. */
  onMint(agentId: string, input: MintInput): Promise<MintedKey>;
  copy?: AgentsCopy;
  pageCopy?: Partial<SettingsPageCopy>;
  /** The setting a search result or the address points at (`agent-list`). */
  target?: string | null;
  targetKey?: unknown;
};

export function AgentsView({
  agents,
  teams,
  siteUrl,
  unavailable,
  error,
  renderKeys,
  onCreate,
  onArchive,
  onMint,
  copy = DEFAULT_AGENTS_COPY,
  pageCopy,
  target,
  targetKey,
}: AgentsViewProps) {
  const [creating, setCreating] = useState(false);
  // The dialog keeps the agent itself, so it survives the list going away (a dropped connection
  // must not take a key that is shown once with it).
  const [minting, setMinting] = useState<AgentView | null>(null);
  const active = agents?.filter((agent) => agent.status === "active") ?? [];
  const archived = agents?.filter((agent) => agent.status === "archived") ?? [];
  const notice = unavailable ?? (agents === undefined ? copy.loading : null);

  return (
    <SettingsPage
      title={copy.title}
      description={copy.description}
      copy={{ ...pageCopy, scopeAccount: copy.groupScope }}
      target={target}
      targetKey={targetKey}
      action={
        unavailable === undefined ? (
          <Button type="button" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden />
            {copy.newAgent}
          </Button>
        ) : undefined
      }
    >
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
      <SettingsGroup title={copy.groupTitle} scope="account" settingId="agent-list" bare>
        <div {...stylex.props(styles.list)}>
          {notice !== null ? (
            <p role="status" {...stylex.props(styles.card, styles.notice)}>
              {notice}
            </p>
          ) : (
            <>
              {active.length === 0 ? (
                <p {...stylex.props(styles.card, styles.notice)}>{copy.empty}</p>
              ) : (
                active.map((agent) => (
                  <section key={agent.id} aria-label={agent.name} {...stylex.props(styles.card)}>
                    <div {...stylex.props(styles.head)}>
                      <span aria-hidden>
                        <Avatar name={agent.name} size="lg" />
                      </span>
                      <div {...stylex.props(styles.identity)}>
                        <h3 {...stylex.props(styles.name)}>{agent.name}</h3>
                        <span {...stylex.props(styles.meta)}>
                          {copy.created(copy.formatDate(agent.createdAt), agent.activeKeyCount)}
                        </span>
                      </div>
                      <div {...stylex.props(styles.actions)}>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setMinting(agent)}
                        >
                          {copy.mintKey}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={copy.actionsFor(agent.name)}
                              />
                            }
                          >
                            <MoreHorizontal size={16} aria-hidden />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => onArchive(agent.id)}>
                              {copy.archive}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    <div {...stylex.props(styles.keys)}>{renderKeys(agent)}</div>
                  </section>
                ))
              )}
              {archived.length > 0 ? (
                <div {...stylex.props(styles.card)}>
                  {archived.map((agent) => (
                    <div key={agent.id} {...stylex.props(styles.archivedRow)}>
                      <span {...stylex.props(styles.dim)}>{agent.name}</span>
                      <Badge variant="outline">{copy.archived}</Badge>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      </SettingsGroup>

      <ConnectSections siteUrl={siteUrl} copy={copy.connect} />

      {creating ? (
        <NewAgentDialog copy={copy} onCreate={onCreate} onClose={() => setCreating(false)} />
      ) : null}
      {minting === null ? null : (
        <MintKeyDialog
          key={minting.id}
          agent={minting}
          teams={teams}
          siteUrl={siteUrl}
          copy={copy}
          onMint={(input) => onMint(minting.id, input)}
          onClose={() => setMinting(null)}
        />
      )}
    </SettingsPage>
  );
}

function NewAgentDialog({
  copy,
  onCreate,
  onClose,
}: {
  copy: AgentsCopy;
  onCreate(name: string): Promise<void>;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(trimmed);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent closeLabel={copy.close}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          {...stylex.props(styles.form)}
        >
          <DialogHeader>
            <DialogTitle>{copy.newAgent}</DialogTitle>
            <DialogDescription>{copy.newAgentDescription}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="agent-name">{copy.nameLabel}</FieldLabel>
            <Input
              id="agent-name"
              required
              maxLength={60}
              placeholder={copy.namePlaceholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {error === null ? null : (
            <p role="alert" {...stylex.props(styles.error)}>
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              {copy.cancel}
            </Button>
            <Button type="submit" disabled={name.trim() === "" || busy}>
              {copy.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
