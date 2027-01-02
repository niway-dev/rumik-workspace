/**
 * Mint a key, then show it once. The secret lives only in this component's state: closing the
 * dialog unmounts it, and nothing else (no query, no storage, no address) ever holds it.
 */
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Button } from "../../../ui/button";
import { Checkbox } from "../../../ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../ui/dialog";
import { Field, FieldLabel } from "../../../ui/field";
import { Input } from "../../../ui/input";
import { ChoiceMenu } from "../../choice-menu";
import { DiscardConfirm } from "../../discard-confirm";
import type {
  AgentScope,
  AgentsCopy,
  AgentView,
  MintedKey,
  MintInput,
  TeamOption,
} from "./agents-copy";
import { ConnectCliBlock, ConnectMcpBlock } from "./connect-blocks";

const DEFAULT_SCOPES: AgentScope[] = ["read", "drafts:write", "lease"];
const SCOPE_ORDER: AgentScope[] = [
  "read",
  "drafts:write",
  "lease",
  "publish",
  "workflow:write",
  "structure:write",
  "people:import",
];
const WARNED_SCOPES: ReadonlySet<AgentScope> = new Set([
  "publish",
  "workflow:write",
  "structure:write",
  "people:import",
]);
const EXPIRY_VALUES = ["90", "30", "365", "none"] as const;
type Expiry = (typeof EXPIRY_VALUES)[number];

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  checks: {
    borderStyle: "none",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    margin: 0,
    padding: 0,
  },
  legend: { fontSize: typeScale.label, fontWeight: 600, marginBlockEnd: "6px", padding: 0 },
  check: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.ui,
    gap: "6px",
  },
  checkHint: { color: v5.ink3, fontSize: typeScale.small },
  warn: { color: v5.dink },
  notice: {
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.small,
    gap: "4px",
    lineHeight: 1.5,
    padding: "10px 12px",
  },
  noticeTitle: { color: v5.ink, fontWeight: 600, margin: 0 },
  noticeLine: { margin: 0 },
  expiry: { alignItems: "flex-start", display: "flex", flexDirection: "column", gap: "6px" },
  expiryLabel: { fontSize: typeScale.label, fontWeight: 600 },
  error: { color: v5.danger, fontSize: typeScale.ui, margin: 0 },
  text: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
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
  revealRow: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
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
  setupTabActive: { backgroundColor: v5.hov, borderColor: v5.line, color: v5.ink },
  setupPanel: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
});

export type MintKeyDialogProps = {
  agent: AgentView;
  /** The teams the member is in: what a key can be scoped to. */
  teams: TeamOption[];
  siteUrl: string;
  copy: AgentsCopy;
  /** Rejects with an `Error` whose message the dialog says; the form stays. */
  onMint(input: MintInput): Promise<MintedKey>;
  onClose(): void;
};

export function MintKeyDialog({
  agent,
  teams,
  siteUrl,
  copy,
  onMint,
  onClose,
}: MintKeyDialogProps) {
  const text = copy.mint;
  const checkId = useId();
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<AgentScope[]>(DEFAULT_SCOPES);
  const [allTeams, setAllTeams] = useState(true);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [personalScope, setPersonalScope] = useState(false);
  const [expiry, setExpiry] = useState<Expiry>("90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minted, setMinted] = useState<MintedKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [setupTab, setSetupTab] = useState<"cli" | "mcp">("cli");

  const toggle = <T,>(list: T[], item: T): T[] =>
    list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
  const canMint = scopes.length > 0 && (allTeams || teamIds.length > 0) && !busy;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const trimmed = label.trim();
      setMinted(
        await onMint({
          ...(trimmed === "" ? {} : { label: trimmed }),
          scopes: SCOPE_ORDER.filter((scope) => scopes.includes(scope)),
          ...(allTeams ? {} : { teamIds }),
          personalScope,
          expiresInDays: expiry === "none" ? null : (Number(expiry) as 30 | 90 | 365),
          ...(scopes.includes("people:import")
            ? { peopleNoticeVersion: text.peopleNoticeVersion }
            : {}),
        }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const check = (
    key: string,
    checked: boolean,
    onChange: () => void,
    name: string,
    hint?: { text: string; warn?: boolean },
    describedBy?: string,
  ) => (
    <label
      key={key}
      id={`${checkId}-${key}`}
      htmlFor={`${checkId}-${key}-box`}
      {...stylex.props(styles.check)}
    >
      <Checkbox
        id={`${checkId}-${key}-box`}
        aria-labelledby={`${checkId}-${key}`}
        aria-describedby={describedBy}
        checked={checked}
        onCheckedChange={onChange}
      />
      <span>{name}</span>
      {hint === undefined ? null : (
        <span {...stylex.props(styles.checkHint, hint.warn === true && styles.warn)}>
          {hint.text}
        </span>
      )}
    </label>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Closing while the mint is in flight would create a key nobody ever sees.
        if (open || busy) return;
        // The key is shown once: Escape, the X or a press outside must not lose it silently.
        if (minted !== null && !copied) setLeaving(true);
        else onClose();
      }}
    >
      <DiscardConfirm
        open={leaving}
        title={text.discardTitle}
        description={text.discardDescription}
        keepLabel={text.goBack}
        discardLabel={text.closeAnyway}
        onKeep={() => setLeaving(false)}
        onDiscard={onClose}
      />
      <DialogContent
        closeLabel={copy.close}
        style={minted === null ? styles.dialogShell : styles.revealDialog}
      >
        {minted === null ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (canMint) void submit();
            }}
            {...stylex.props(styles.form)}
          >
            <DialogHeader>
              <DialogTitle>{text.title(agent.name)}</DialogTitle>
              <DialogDescription>{text.description}</DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor={`${checkId}-label`}>{text.label}</FieldLabel>
              <Input
                id={`${checkId}-label`}
                maxLength={60}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
            <fieldset {...stylex.props(styles.checks)}>
              <legend {...stylex.props(styles.legend)}>{text.scopes}</legend>
              {SCOPE_ORDER.map((scope) =>
                check(
                  scope,
                  scopes.includes(scope),
                  () => setScopes((current) => toggle(current, scope)),
                  scope,
                  {
                    text: text.scopeHints[scope],
                    warn: WARNED_SCOPES.has(scope),
                  },
                  scope === "people:import" ? `${checkId}-notice` : undefined,
                ),
              )}
              {/* Keep it visible before the box is ticked: docs/features/linear-importer.md */}
              <div id={`${checkId}-notice`} {...stylex.props(styles.notice)}>
                <p {...stylex.props(styles.noticeTitle)}>{text.peopleNotice.title}</p>
                {text.peopleNotice.lines.map((line) => (
                  <p key={line} {...stylex.props(styles.noticeLine)}>
                    {line}
                  </p>
                ))}
                <p {...stylex.props(styles.noticeTitle)}>{text.peopleNotice.consent}</p>
              </div>
            </fieldset>
            <fieldset {...stylex.props(styles.checks)}>
              <legend {...stylex.props(styles.legend)}>{text.teams}</legend>
              {check("all", allTeams, () => setAllTeams((current) => !current), text.allTeams)}
              {allTeams
                ? null
                : teams.map((team) =>
                    check(
                      team.teamId,
                      teamIds.includes(team.teamId),
                      () => setTeamIds((current) => toggle(current, team.teamId)),
                      team.name,
                    ),
                  )}
            </fieldset>
            {check(
              "personal",
              personalScope,
              () => setPersonalScope((current) => !current),
              text.personalScope,
              { text: text.personalScopeHint },
            )}
            <div {...stylex.props(styles.expiry)}>
              <span {...stylex.props(styles.expiryLabel)}>{text.expires}</span>
              <ChoiceMenu
                field
                label={text.expires}
                value={expiry}
                options={EXPIRY_VALUES.map((value) => ({
                  value,
                  label: text.expiryOptions[value],
                }))}
                onChange={(value) => setExpiry(value as Expiry)}
              />
            </div>
            {error === null ? null : (
              <p role="alert" {...stylex.props(styles.error)}>
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                {text.cancel}
              </Button>
              <Button type="submit" disabled={!canMint}>
                {text.submit}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div {...stylex.props(styles.form)}>
            <DialogHeader>
              <DialogTitle>{text.revealTitle(agent.name)}</DialogTitle>
              <DialogDescription>{text.revealDescription}</DialogDescription>
            </DialogHeader>
            <div {...stylex.props(styles.revealRow)}>
              <div aria-label={text.newKey} {...stylex.props(styles.reveal)}>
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
                {copied ? text.copied : text.copy}
              </Button>
            </div>
            <div role="tablist" aria-label={text.setupMethod} {...stylex.props(styles.setupTabs)}>
              {(["cli", "mcp"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={setupTab === tab}
                  {...stylex.props(styles.setupTab, setupTab === tab && styles.setupTabActive)}
                  onClick={() => setSetupTab(tab)}
                >
                  {tab.toUpperCase()}
                </button>
              ))}
            </div>
            <div role="tabpanel" {...stylex.props(styles.setupPanel)}>
              <p {...stylex.props(styles.text)}>
                {setupTab === "cli" ? text.cliHint : text.mcpHint}
              </p>
              {setupTab === "cli" ? (
                <ConnectCliBlock siteUrl={siteUrl} apiKey={minted.key} copy={copy.connect} />
              ) : (
                <ConnectMcpBlock siteUrl={siteUrl} apiKey={minted.key} copy={copy.connect} />
              )}
            </div>
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                {text.done}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
