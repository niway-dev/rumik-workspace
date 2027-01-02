import * as stylex from "@stylexjs/stylex";
import { useRef, useState, type KeyboardEvent } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { useUiCopy } from "../../../lib/copy/context";
import type { AppId } from "../../../lib/navigation/areas";
import { Button } from "../../ui/button";

import { CommandBox, connectCliCommands, connectMcpCommand } from "./commands";
import { sanitizeKey } from "./derive";
import {
  AGENT_SCOPES,
  ROLE_OPTIONS,
  STEP_COPY,
  STONE_STEP_IDS,
  TEAM_SUGGESTIONS,
  importAgentPrompt,
  importLinearCommands,
  onboardingShortcuts,
  shortcutOf,
  summaryNote,
  type OnboardingShortcutId,
  type StepId,
  type StepRecords,
} from "./flow-model";
import {
  duplicateInviteIds,
  hasEmail,
  markOf,
  type CreatedWorkspace,
  type FieldIssue,
  type FlowDraft,
  type InviteRow,
  type TeamRow,
  type WorkSource,
} from "./flow-state";
import { ICONS, Icon, Keys, Pick, SelectField, TextField, ui } from "./flow-ui";
import { PromptViewer } from "./prompt-viewer";
import { TimeZoneField } from "./time-zone-field";

const styles = stylex.create({
  split: { display: "flex", flexWrap: "wrap", gap: "14px" },
  narrow: { flexBasis: "96px", flexGrow: 0, flexShrink: 1 },
  wide: { flexBasis: "160px", flexGrow: 2, flexShrink: 1, minWidth: 0 },
  fieldset: {
    borderWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    margin: 0,
    padding: 0,
  },
  legend: { marginBottom: "8px", padding: 0 },
  teamGrid: {
    alignItems: "center",
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "30px minmax(0, 1fr) 84px 32px",
  },
  inviteGrid: {
    alignItems: "center",
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "minmax(0, 1fr) 104px auto",
  },
  bigMark: {
    borderRadius: radii.control,
    fontSize: typeScale.small,
    height: "30px",
    width: "30px",
  },
  grow: { flexGrow: 1 },
  price: {
    color: v5.ink,
    flexShrink: 0,
    fontSize: "18px",
    fontWeight: 500,
    letterSpacing: "-0.02em",
  },
  noteText: { display: "flex", flexDirection: "column", gap: "2px" },
  strong: { color: v5.ink, fontWeight: 500 },
  card: {
    alignItems: "flex-start",
    backgroundColor: v5.surf,
    borderColor: { default: v5.line, ":hover": v5.line2 },
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    font: "inherit",
    gap: "12px",
    paddingBlock: "12px",
    paddingInline: "14px",
    textAlign: "left",
    width: "100%",
  },
  cardOn: { borderColor: v5Accent.acc, boxShadow: `0 0 0 3px ${v5Accent.accSoft}` },
  cardIcon: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    height: "32px",
    justifyContent: "center",
    width: "32px",
  },
  cardText: { display: "flex", flexDirection: "column", flexGrow: 1, gap: "3px", minWidth: 0 },
  cardNote: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5 },
  radio: {
    borderColor: v5.line2,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `inset 0 0 0 4px ${v5.surf}`,
    flexShrink: 0,
    height: "16px",
    marginTop: "8px",
    width: "16px",
  },
  radioOn: { backgroundColor: v5Accent.acc, borderColor: v5Accent.acc },
  beats: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  beat: {
    borderColor: "transparent",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "12px",
    paddingBlock: "10px",
    paddingInline: "12px",
  },
  beatOn: { backgroundColor: v5.surf, borderColor: v5.line2 },
  ind: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "22px",
    justifyContent: "center",
    width: "22px",
  },
  indOn: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc },
  indPast: { backgroundColor: v5.ink, borderColor: v5.ink, color: v5.bg },
  beatText: { display: "flex", flexDirection: "column", gap: "2px", paddingTop: "2px" },
  dim: { color: v5.ink2 },
  scopeRow: { alignItems: "center", display: "flex", gap: "10px", minHeight: "30px" },
  scopeId: { color: v5.ink, fontFamily: v5.fontMono, fontSize: typeScale.small, width: "96px" },
  scopeOn: { color: v5.live },
  scopeOff: { color: v5.ink3 },
  seg: {
    alignSelf: "flex-start",
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    gap: "2px",
    padding: "2px",
  },
  segButton: {
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    font: "inherit",
    fontSize: typeScale.small,
    height: "24px",
    paddingInline: "9px",
  },
  segOn: { backgroundColor: v5.hov, color: v5.ink },
  facts: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  fact: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "14px",
    paddingBlock: "11px",
  },
  factKey: {
    color: v5.ink,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    width: "112px",
  },
  factValue: { color: v5.ink2, fontSize: typeScale.label },
  shortcut: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    font: "inherit",
    gap: "12px",
    minHeight: "44px",
    paddingInline: "12px",
    textAlign: "left",
    width: "100%",
  },
  shortcutOn: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc },
  shortcutKeys: { width: "74px" },
  learned: { color: v5.live },
  pad: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: { default: v5.line2, ":focus-visible": v5Accent.acc },
    borderRadius: radii.card,
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    font: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    paddingBlock: "18px",
    paddingInline: "14px",
    width: "100%",
  },
  summary: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  summaryRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "10px",
    minHeight: "34px",
  },
  dot: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.bg,
    display: "inline-flex",
    flexShrink: 0,
    height: "18px",
    justifyContent: "center",
    width: "18px",
  },
  dotDone: { backgroundColor: v5.ink, borderColor: v5.ink },
  dotSkipped: { backgroundColor: v5.dbadge, borderColor: v5.dline, borderStyle: "dashed" },
  summaryLabel: { color: v5.ink2, flexGrow: 1 },
  summaryLabelDone: { color: v5.ink },
  summaryNote: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  summaryNoteSkipped: { color: v5.dink },
  linkButton: { alignSelf: "flex-start", textDecorationLine: "none" },
  copyField: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  copyUrl: { flexGrow: 1, minWidth: "min(220px, 100%)", overflowWrap: "anywhere" },
  wrapButton: {
    height: "auto",
    lineHeight: 1.4,
    maxWidth: "100%",
    minHeight: "32px",
    paddingBlock: "6px",
    textAlign: "left",
    whiteSpace: "normal",
  },
});

/** What the GitHub step needs from `github:getSetupStatus`. */
export type OnboardingGithubSetup = { configured: boolean; manifestSetupAllowed: boolean };

export type StepFormProps = {
  step: StepId;
  draft: FlowDraft;
  set: (patch: Partial<FlowDraft>) => void;
  created: CreatedWorkspace | null;
  /** `undefined` while loading, skipped or failed. */
  githubSetup?: OnboardingGithubSetup;
  issue: FieldIssue | null;
  deviceZone: string;
  /** The host the workspace URL starts with, like `app.rumik.dev`. */
  host: string;
  /** The web base URL (`https://app.rumik.dev`), for desktop's copyable settings links. */
  webUrl: string;
  /** The app the flow runs in: desktop has no browser opener and its own Settings. */
  app: AppId;
  /** The Convex site URL the CLI and MCP snippets point at. */
  siteUrl: string;
  records: StepRecords;
  /** True after a reload mid-flow, when the skips made before it are no longer known here. */
  resumed?: boolean;
  onName: (value: string) => void;
  onSlug: (value: string) => void;
  onPrefix: (value: string) => void;
  onTeam: (id: string, patch: Partial<TeamRow>) => void;
  onAddTeam: (name: string, key: string) => void;
  onRemoveTeam: (id: string) => void;
  onInvite: (id: string, patch: Partial<InviteRow>) => void;
  onAddInvite: () => void;
  onRemoveInvite: (id: string) => void;
  onCreateLinks: () => void;
  linksBusy: boolean;
  onShortcut: (id: OnboardingShortcutId) => void;
  onDraftAction: () => void;
};

/** The form column of one step. Pre-creation steps turn read-only once the workspace exists. */
export function StepForm(props: StepFormProps) {
  const { step } = props;
  return (
    <div key={step} {...stylex.props(ui.stack, ui.enter)}>
      {step === "welcome" && <WelcomeForm {...props} />}
      {step === "workspace" && <WorkspaceForm {...props} />}
      {step === "teams" && <TeamsForm {...props} />}
      {step === "invite" && <InviteForm {...props} />}
      {step === "work" && <WorkForm {...props} />}
      {step === "drafts" && <DraftsForm {...props} />}
      {step === "agents" && <AgentsForm {...props} />}
      {step === "docs" && <DocsForm {...props} />}
      {step === "github" && <GithubForm {...props} />}
      {step === "keys" && <KeysForm {...props} />}
      {step === "done" && <DoneSummary records={props.records} resumed={props.resumed} />}
    </div>
  );
}

function CreatedNote({ created }: { created: CreatedWorkspace | null }) {
  if (created === null) return null;
  return (
    <div {...stylex.props(ui.note)}>
      <Icon d={ICONS.check} size={15} />
      <span>
        Created. Rename the workspace, teams or URL later in its settings; old links keep working.
      </span>
    </div>
  );
}

function WelcomeForm({ draft, set, created }: StepFormProps) {
  return (
    <>
      <TextField
        id="ob-name"
        label="Your name"
        autoComplete="name"
        placeholder="Ada Lovelace"
        value={draft.displayName}
        disabled={created !== null}
        autoFocus={created === null}
        onChange={(displayName) => set({ displayName })}
        help="How teammates and agents see you."
      />
      <fieldset {...stylex.props(styles.fieldset)} disabled={created !== null}>
        <legend {...stylex.props(ui.label, styles.legend)}>What do you do?</legend>
        <div {...stylex.props(ui.row)}>
          {ROLE_OPTIONS.map((option) => (
            <Pick
              key={option.id}
              pressed={draft.role === option.id}
              onClick={() => set({ role: draft.role === option.id ? null : option.id })}
            >
              {option.label}
            </Pick>
          ))}
        </div>
        <span {...stylex.props(ui.help)}>Only used to order the tips on Home. Optional.</span>
      </fieldset>
    </>
  );
}

function WorkspaceForm({
  draft,
  set,
  created,
  issue,
  deviceZone,
  host,
  onName,
  onSlug,
  onPrefix,
}: StepFormProps) {
  const locked = created !== null;
  const prefix = draft.issuePrefix || "CS";
  return (
    <>
      <TextField
        id="workspace-name"
        label="Workspace name"
        placeholder="Rumik Core"
        value={draft.name}
        disabled={locked}
        autoFocus={!locked}
        onChange={onName}
      />
      <TextField
        id="workspace-slug"
        label="URL"
        prefix={`${host}/w/`}
        mono
        placeholder="rumik-core"
        value={draft.slug}
        disabled={locked}
        onChange={onSlug}
        error={issue?.field === "slug" ? issue.message : undefined}
        help="Lowercase letters, numbers and hyphens."
      />
      <div {...stylex.props(styles.split)}>
        <div {...stylex.props(styles.narrow)}>
          <TextField
            id="issue-prefix"
            label="Issue prefix"
            mono
            upper
            maxLength={5}
            placeholder="RMK"
            value={draft.issuePrefix}
            disabled={locked}
            onChange={(value) => onPrefix(sanitizeKey(value))}
          />
        </div>
        <div {...stylex.props(styles.wide, ui.field)}>
          <label htmlFor="timezone" {...stylex.props(ui.label)}>
            Time zone
          </label>
          {locked ? (
            <TextField id="timezone" value={draft.timezone} disabled onChange={() => undefined} />
          ) : (
            <TimeZoneField
              id="timezone"
              value={draft.timezone}
              deviceZone={deviceZone}
              onValueChange={(timezone) => set({ timezone })}
            />
          )}
        </div>
      </div>
      <span {...stylex.props(ui.help)}>
        Every issue starts with it: <code {...stylex.props(ui.code)}>{prefix}-1</code>,{" "}
        <code {...stylex.props(ui.code)}>{prefix}-2</code>. Two to five capital letters. The time
        zone decides which day is Today for members who haven't set their own, and when sprints
        close.
      </span>
      <CreatedNote created={created} />
    </>
  );
}

function TeamsForm({ draft, created, issue, onTeam, onAddTeam, onRemoveTeam }: StepFormProps) {
  const locked = created !== null;
  const used = new Set(draft.teams.map((team) => team.key));
  const suggestions = TEAM_SUGGESTIONS.filter((team) => !used.has(team.key));
  return (
    <>
      <div {...stylex.props(ui.field)}>
        <span {...stylex.props(styles.teamGrid)} aria-hidden="true">
          <span />
          <span {...stylex.props(ui.label)}>Team</span>
          <span {...stylex.props(ui.label)}>Key</span>
          <span />
        </span>
        {draft.teams.map((team, index) => (
          <div key={team.id} {...stylex.props(styles.teamGrid)}>
            <span aria-hidden="true" {...stylex.props(ui.teamMark, styles.bigMark)}>
              {markOf(team.name)}
            </span>
            <TextField
              id={`team-name-${team.id}`}
              ariaLabel={index === 0 ? "First team name" : `Team ${index + 1} name`}
              placeholder="Core"
              value={team.name}
              disabled={locked}
              autoFocus={!locked && index === 0}
              onChange={(name) => onTeam(team.id, { name })}
            />
            <TextField
              id={`team-key-${team.id}`}
              ariaLabel={index === 0 ? "Team key" : `Team ${index + 1} key`}
              mono
              upper
              maxLength={5}
              placeholder="CORE"
              value={team.key}
              disabled={locked}
              error={index === 0 && issue?.field === "key" ? issue.message : undefined}
              onChange={(key) => onTeam(team.id, { key: sanitizeKey(key), keyEdited: true })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${team.name || "this team"}`}
              disabled={locked || draft.teams.length === 1}
              onClick={() => onRemoveTeam(team.id)}
            >
              <Icon d={ICONS.close} />
            </Button>
          </div>
        ))}
      </div>
      {!locked && suggestions.length > 0 && (
        <div {...stylex.props(ui.field)}>
          <span {...stylex.props(ui.cap)}>Add a team</span>
          <div {...stylex.props(ui.row)}>
            {suggestions.map((team) => (
              <Pick key={team.key} onClick={() => onAddTeam(team.name, team.key)}>
                <Icon d={ICONS.plus} size={11} />
                {team.name}
                <span {...stylex.props(ui.mono, ui.help)}>{team.key}</span>
              </Pick>
            ))}
            <Pick onClick={() => onAddTeam("", "")} ariaLabel="Add an empty team row">
              <Icon d={ICONS.plus} size={11} />
              Other
            </Pick>
          </div>
        </div>
      )}
      <span {...stylex.props(ui.help)}>
        A key is a short code used in links and menus, like{" "}
        <code {...stylex.props(ui.code)}>/team/{draft.teams[0]?.key || "CORE"}</code>. Issues keep
        the workspace prefix.
      </span>
      <div {...stylex.props(ui.note)}>
        <Icon d={ICONS.info} size={15} />
        <span>
          Admins read every team. Everyone else reads only the teams they join, and each device
          syncs only those.
        </span>
      </div>
      <CreatedNote created={created} />
    </>
  );
}

function firstTeamName(draft: FlowDraft, created: CreatedWorkspace | null): string {
  return draft.teams[0]?.name || created?.teams[0]?.name || "your first team";
}

function InviteForm({
  draft,
  created,
  onInvite,
  onAddInvite,
  onRemoveInvite,
  onCreateLinks,
  linksBusy,
}: StepFormProps) {
  const pending = draft.invites.filter((row) => hasEmail(row) && row.link === undefined).length;
  const repeated = duplicateInviteIds(draft.invites);
  return (
    <>
      <div {...stylex.props(ui.field)}>
        <span {...stylex.props(styles.inviteGrid)} aria-hidden="true">
          <span {...stylex.props(ui.label)}>Email</span>
          <span {...stylex.props(ui.label)}>Role</span>
          <span />
        </span>
        {draft.invites.map((row, index) => (
          <div key={row.id} {...stylex.props(styles.inviteGrid)}>
            <TextField
              id={`invite-${row.id}`}
              type="email"
              ariaLabel={`Email ${index + 1}`}
              placeholder="name@company.com"
              value={row.email}
              error={repeated.has(row.id) ? "Already listed above" : undefined}
              disabled={row.link !== undefined}
              autoFocus={index === 0}
              onChange={(email) => onInvite(row.id, { email })}
            />
            <SelectField
              ariaLabel={`Role ${index + 1}`}
              value={row.role}
              disabled={row.link !== undefined}
              onChange={(role) => onInvite(row.id, { role: role === "admin" ? "admin" : "member" })}
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
            {row.link !== undefined ? (
              <CopyButton
                text={row.link}
                label="Copy link"
                ariaLabel={`Copy the link for ${row.email}`}
              />
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove invitation ${index + 1}`}
                onClick={() => onRemoveInvite(row.id)}
              >
                <Icon d={ICONS.close} />
              </Button>
            )}
          </div>
        ))}
        <span {...stylex.props(ui.row)}>
          <Button type="button" variant="ghost" size="sm" onClick={onAddInvite}>
            <Icon d={ICONS.plus} size={12} />
            Add another
          </Button>
          <span {...stylex.props(styles.grow)} />
          <span {...stylex.props(ui.help)}>Joins team</span>
          <span {...stylex.props(ui.chip)}>
            <span aria-hidden="true" {...stylex.props(ui.teamMark)}>
              {markOf(firstTeamName(draft, created))}
            </span>
            {firstTeamName(draft, created)}
          </span>
        </span>
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={pending === 0 || linksBusy || created === null || created.teams.length === 0}
        onClick={onCreateLinks}
        style={styles.linkButton}
      >
        <Icon d={ICONS.link} />
        {linksBusy
          ? "Creating links..."
          : pending > 1
            ? `Create ${pending} invitation links`
            : "Create invitation link"}
      </Button>
      <div {...stylex.props(ui.note)}>
        <span {...stylex.props(ui.mono, styles.price)}>$0</span>
        <span {...stylex.props(styles.noteText)}>
          <span {...stylex.props(styles.strong)}>No seat fees</span>
          <span>Invite your whole team and every agent. The core is open source.</span>
        </span>
      </div>
      <span {...stylex.props(ui.help)}>
        Each link is bound to one email, works once, and expires in 7 days. Rumik may also email it
        when this workspace has email set up, so copy the link to be sure it gets there.
      </span>
    </>
  );
}

/** A small outline button that copies text and says so for a moment. */
export function CopyButton({
  text,
  label = "Copy",
  ariaLabel,
}: {
  text: string;
  label?: string;
  ariaLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={ariaLabel}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          },
          () => undefined,
        );
      }}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

/** A web URL the desktop can only copy: no browser opener, so the person opens it themselves. */
function CopyField({ url, label }: { url: string; label: string }) {
  return (
    <div {...stylex.props(styles.copyField)}>
      <code {...stylex.props(ui.code, styles.copyUrl)}>{url}</code>
      <CopyButton text={url} label="Copy link" ariaLabel={label} />
    </div>
  );
}

const SOURCES: ReadonlyArray<{
  id: WorkSource;
  label: string;
  note: string;
  icon: string;
  recommended?: boolean;
}> = [
  {
    id: "agent",
    label: "Import with your AI agent",
    note: "Paste one prompt into Claude Code, Codex, Gemini or any coding agent to learn Rumik and migrate from Linear or any other tracker.",
    icon: ICONS.agent,
    recommended: true,
  },
  {
    id: "linear",
    label: "Import from Linear in the terminal",
    note: "Run the complete CLI setup yourself, dry-run the Linear import, then run it for real.",
    icon: ICONS.upload,
  },
  {
    id: "empty",
    label: "Start empty",
    note: "A clean board. Press C to create the first issue.",
    icon: ICONS.plus,
  },
];

function WorkForm({ draft, set, created, siteUrl, app, webUrl }: StepFormProps) {
  const teamKey = draft.teams[0]?.key || created?.teams[0]?.key || "CORE";
  const slug = created?.slug ?? draft.slug;
  return (
    <>
      <div role="radiogroup" aria-label="Where to start" {...stylex.props(ui.field)}>
        {SOURCES.map((source) => {
          const on = draft.source === source.id;
          return (
            <button
              key={source.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => set({ source: source.id })}
              {...stylex.props(styles.card, on && styles.cardOn)}
            >
              <span {...stylex.props(styles.cardIcon)}>
                <Icon d={source.icon} size={15} />
              </span>
              <span {...stylex.props(styles.cardText)}>
                <span {...stylex.props(ui.row)}>
                  <span {...stylex.props(styles.strong)}>{source.label}</span>
                  {source.recommended === true && (
                    <span {...stylex.props(ui.chip)}>Recommended</span>
                  )}
                </span>
                <span {...stylex.props(styles.cardNote)}>{source.note}</span>
              </span>
              <span aria-hidden="true" {...stylex.props(styles.radio, on && styles.radioOn)} />
            </button>
          );
        })}
      </div>
      {draft.source === "agent" && (
        <div {...stylex.props(ui.field)}>
          <span {...stylex.props(ui.help)}>
            Copy this into Claude Code, Codex, Gemini or any coding agent. The prompt contains no
            key: the agent asks you for one with <code {...stylex.props(ui.code)}>publish</code>{" "}
            scope and dry-runs the migration first. Use View prompt to read all of it.
          </span>
          <PromptViewer
            text={importAgentPrompt({ siteUrl, teamKey, workspaceSlug: slug })}
            title="AI import prompt"
            description="Read it first, then paste it into your coding agent. It contains no key."
          />
        </div>
      )}
      {draft.source === "linear" && (
        <div {...stylex.props(ui.field)}>
          {app === "desktop" ? (
            <>
              <span {...stylex.props(ui.help)}>
                {webUrl === ""
                  ? "Agent keys are managed on the workspace's web app, which has no address configured for this workspace."
                  : "Agent keys are managed on the web. Open this link in a browser and create one."}
              </span>
              {webUrl === "" ? null : (
                <CopyField url={`${webUrl}/w/${slug}/settings/agents`} label="Copy Agents link" />
              )}
            </>
          ) : (
            <Button
              variant="outline"
              style={styles.linkButton}
              render={<a href={`/w/${slug}/settings/agents`} target="_blank" rel="noreferrer" />}
            >
              <Icon d={ICONS.agent} size={14} />
              Get a key in Settings → Agents
              <Icon d={ICONS.external} size={12} />
            </Button>
          )}
          <span {...stylex.props(ui.help)}>
            Mint a key with the <code {...stylex.props(ui.code)}>publish</code> scope: it is
            required for the live import and comments. Without it, issues stage as private drafts
            and comments are skipped.
          </span>
          <span {...stylex.props(ui.help)}>
            The import runs from the Rumik CLI in order. Replace{" "}
            <code {...stylex.props(ui.code)}>ENG</code> with your Linear team key; the first import
            command is a dry run.
          </span>
          <CommandBox
            text={`${connectCliCommands({ siteUrl })}\n\n${importLinearCommands(teamKey)}`}
            ariaLabel="Linear import commands"
            label="Copy commands"
          />
        </div>
      )}
      {draft.source === "empty" && (
        <span {...stylex.props(ui.help)}>
          Your board starts empty. Getting started on Home walks you to the first issue.
        </span>
      )}
    </>
  );
}

const BEATS = [
  [
    "Turn on My drafts — or let an agent propose",
    "Normal edits are live. Flip on My drafts to stage privately; agent proposals always wait here.",
  ],
  ["Review the diff", "See exactly what changes, and whether live moved meanwhile."],
  ["Publish when ready", "One click and the team sees it. Until then, nobody does."],
] as const;

const BEAT_OF = { live: 0, draft: 1, review: 2, published: 3 } as const;
const DRAFT_ACTION = {
  live: "Turn on My drafts",
  draft: "Review the change",
  review: "Publish 1 change",
  published: "Try it again",
} as const;

function DraftsForm({ draft, onDraftAction }: StepFormProps) {
  const active = BEAT_OF[draft.draftStage];
  return (
    <>
      <ol {...stylex.props(styles.beats)}>
        {BEATS.map(([label, note], index) => {
          const past = index < active;
          const on = index === active;
          return (
            <li key={label} {...stylex.props(styles.beat, on && styles.beatOn)}>
              <span {...stylex.props(styles.ind, on && styles.indOn, past && styles.indPast)}>
                {past ? <Icon d={ICONS.check} size={11} strokeWidth={2} /> : index + 1}
              </span>
              <span {...stylex.props(styles.beatText)}>
                <span {...stylex.props(on || past ? styles.strong : styles.dim)}>{label}</span>
                <span {...stylex.props(styles.cardNote)}>{note}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <span {...stylex.props(ui.row)}>
        <Button type="button" variant="outline" onClick={onDraftAction}>
          {DRAFT_ACTION[draft.draftStage]}
        </Button>
        <span {...stylex.props(ui.help)}>or use the buttons in the preview</span>
      </span>
    </>
  );
}

function AgentsForm({ draft, set, created, siteUrl, app, webUrl }: StepFormProps) {
  const slug = created?.slug ?? draft.slug;
  const agentsUrl = `${webUrl}/w/${slug}/settings/agents`;
  const snippet =
    draft.snippet === "mcp" ? connectMcpCommand({ siteUrl }) : connectCliCommands({ siteUrl });
  return (
    <>
      <fieldset {...stylex.props(styles.fieldset)}>
        <legend {...stylex.props(ui.label, styles.legend)}>What a key can do</legend>
        {AGENT_SCOPES.map((scope) => (
          <span key={scope.id} {...stylex.props(styles.scopeRow)}>
            <span {...stylex.props(scope.risky ? styles.scopeOff : styles.scopeOn)}>
              <Icon d={scope.risky ? ICONS.circle : ICONS.check} size={13} strokeWidth={2} />
            </span>
            <span {...stylex.props(styles.scopeId)}>{scope.id}</span>
            <span {...stylex.props(scope.risky ? styles.scopeOff : styles.dim)}>
              {scope.note}
              {scope.risky ? " · off unless you grant it" : ""}
            </span>
          </span>
        ))}
      </fieldset>
      {app === "desktop" ? (
        <>
          <span {...stylex.props(ui.help)}>
            {webUrl === ""
              ? "Agent keys are managed on the workspace's web app, which has no address configured for this workspace."
              : "Agent keys are managed on the web. Open this link in a browser to create one, then paste it into one tool:"}
          </span>
          {webUrl === "" ? null : <CopyField url={agentsUrl} label="Copy Agents link" />}
        </>
      ) : (
        <>
          <Button
            variant="outline"
            style={styles.linkButton}
            render={<a href={agentsUrl} target="_blank" rel="noreferrer" />}
          >
            <Icon d={ICONS.agent} />
            Create an agent key
            <Icon d={ICONS.external} size={12} />
          </Button>
          <span {...stylex.props(ui.help)}>
            Opens Settings → Agents in a new tab. The key is shown once; Rumik stores only its hash.
            Then paste it into one tool:
          </span>
        </>
      )}
      <div role="group" aria-label="Setup snippet" {...stylex.props(styles.seg)}>
        {(
          [
            ["mcp", "Claude Code · MCP"],
            ["cli", "CLI"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={draft.snippet === id}
            onClick={() => set({ snippet: id })}
            {...stylex.props(styles.segButton, draft.snippet === id && styles.segOn)}
          >
            {label}
          </button>
        ))}
      </div>
      <CommandBox text={snippet} ariaLabel="Agent setup commands" />
    </>
  );
}

function DocsForm({ app }: StepFormProps) {
  return (
    <>
      <ul {...stylex.props(styles.facts)}>
        {(
          [
            ["Properties", "Status, owner, tags and the issue it specifies."],
            ["Live editing", "Edit together, or offline in a private draft."],
            ["Same context", "Agents read specs as Markdown through the same key."],
          ] as const
        ).map(([key, value]) => (
          <li key={key} {...stylex.props(styles.fact)}>
            <span {...stylex.props(styles.factKey)}>{key}</span>
            <span {...stylex.props(styles.factValue)}>{value}</span>
          </li>
        ))}
      </ul>
      <div {...stylex.props(ui.note)}>
        <Icon d={ICONS.folder} size={15} />
        <span>
          {app === "desktop" ? (
            <>
              On Desktop, every doc is also a <code {...stylex.props(ui.code)}>.md</code> file in a
              folder you choose, kept in step both ways. Pick the folder under Settings → Markdown
              mirror.
            </>
          ) : (
            <>
              On the desktop app, every doc is also a <code {...stylex.props(ui.code)}>.md</code>{" "}
              file in a folder you choose, kept in step both ways. Pick the folder in the desktop
              app's settings.
            </>
          )}
        </span>
      </div>
    </>
  );
}

function GithubForm({ draft, created, githubSetup, app, webUrl }: StepFormProps) {
  const slug = created?.slug ?? draft.slug;
  const prefix = draft.issuePrefix || "RMK";
  const team = firstTeamName(draft, created);
  const integrationsUrl = `${webUrl}/w/${slug}/settings/integrations`;
  const unavailable =
    githubSetup !== undefined && !githubSetup.configured && !githubSetup.manifestSetupAllowed;
  return (
    <>
      {unavailable && (
        <div {...stylex.props(ui.note)}>
          <Icon d={ICONS.pr} size={15} />
          <span>
            The GitHub App is not set up on this deployment yet — you can skip for now and still
            copy branch names from every issue.
          </span>
        </div>
      )}
      {app === "desktop" ? (
        <>
          {webUrl !== "" && <CopyField url={integrationsUrl} label="Copy Integrations link" />}
          <span {...stylex.props(ui.help)}>
            {webUrl === ""
              ? "The workspace's web app address is not configured for this workspace, so the GitHub App settings cannot be opened from here."
              : unavailable
                ? "Open this link in a browser to see the setup instructions."
                : "Open this link in a browser to connect the GitHub App. The App only reads: Rumik never writes to your repositories."}
          </span>
        </>
      ) : unavailable ? (
        <Button
          variant="outline"
          style={[styles.linkButton, styles.wrapButton]}
          render={<a href={integrationsUrl} target="_blank" rel="noreferrer" />}
        >
          <Icon d={ICONS.pr} size={14} />
          View setup instructions in Settings → Integrations
          <Icon d={ICONS.external} size={12} />
        </Button>
      ) : githubSetup === undefined ? (
        <span {...stylex.props(ui.help)}>Checking GitHub App availability…</span>
      ) : (
        <>
          <Button
            style={styles.linkButton}
            render={<a href={integrationsUrl} target="_blank" rel="noreferrer" />}
          >
            <Icon d={ICONS.pr} size={14} />
            Connect the GitHub App
            <Icon d={ICONS.external} size={12} />
          </Button>
          <span {...stylex.props(ui.help)}>
            Opens Settings → Integrations in a new tab. The App only reads: Rumik never writes to
            your repositories.
          </span>
        </>
      )}
      <TextField
        id="ob-branch"
        label="Branch name template"
        mono
        value="{type}/{key}-{slug}"
        disabled
        onChange={() => undefined}
        help={
          <>
            {prefix}-11 becomes{" "}
            <code {...stylex.props(ui.code)}>feat/{prefix.toLowerCase()}-11-tiered-sync</code>. A
            pull request that names the key links itself.
          </>
        }
      />
      <fieldset {...stylex.props(styles.fieldset)}>
        <legend {...stylex.props(ui.label, styles.legend)}>Status rules · team {team}</legend>
        {(
          [
            ["PR opened", "In Review"],
            ["PR merged", "Done"],
          ] as const
        ).map(([when, to]) => (
          <span key={when} {...stylex.props(styles.scopeRow)}>
            <span {...stylex.props(styles.dim)}>{when}</span>
            <Icon d={ICONS.arrowRight} size={12} />
            <span {...stylex.props(ui.chip)}>{to}</span>
          </span>
        ))}
        <span {...stylex.props(ui.help)}>Set them per team once the App is connected.</span>
      </fieldset>
    </>
  );
}

function KeysForm({ draft, onShortcut, app }: StepFormProps) {
  return <KeysPractice learned={draft.learned} onShortcut={onShortcut} app={app} />;
}

/** The four shortcuts and the practice pad: the Keys step, and the Practice dialog on Home. */
export function KeysPractice({
  learned: learnedIds,
  onShortcut,
  app = "web",
}: {
  learned: readonly OnboardingShortcutId[];
  onShortcut: (id: OnboardingShortcutId) => void;
  app?: AppId;
}) {
  const copy = useUiCopy().gettingStarted.practice;
  const previous = useRef<string | null>(null);
  const shortcuts = onboardingShortcuts(app);
  const onPractice = (event: KeyboardEvent<HTMLButtonElement>) => {
    // Enter and Space still press the pad; Tab still leaves it.
    if (event.key === "Enter" || event.key === " " || event.key === "Tab") return;
    const id = shortcutOf(event, previous.current, app);
    previous.current = event.key.toLowerCase();
    if (id === null) return;
    event.preventDefault();
    event.stopPropagation();
    onShortcut(id);
  };
  return (
    <>
      <div {...stylex.props(ui.field)}>
        {shortcuts.map((shortcut) => {
          const learned = learnedIds.includes(shortcut.id);
          return (
            <button
              key={shortcut.id}
              type="button"
              aria-pressed={learned}
              onClick={() => onShortcut(shortcut.id)}
              {...stylex.props(styles.shortcut, learned && styles.shortcutOn)}
            >
              <span {...stylex.props(styles.shortcutKeys)}>
                <Keys keys={shortcut.keys} />
              </span>
              <span {...stylex.props(styles.grow)}>{copy.shortcuts[shortcut.id]}</span>
              {learned && (
                <span {...stylex.props(styles.learned)}>
                  <Icon d={ICONS.check} size={14} strokeWidth={2} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <button type="button" onKeyDown={onPractice} {...stylex.props(styles.pad)}>
        <span {...stylex.props(styles.strong)}>{copy.pad}</span>
        <span aria-live="polite">
          {copy.progress({ learned: learnedIds.length, total: shortcuts.length })}
        </span>
      </button>
    </>
  );
}

function DoneSummary({ records, resumed }: { records: StepRecords; resumed?: boolean }) {
  const skipped = STONE_STEP_IDS.filter((id) => records[id] === "skipped").length;
  return (
    <>
      <ul {...stylex.props(styles.summary)}>
        {STONE_STEP_IDS.map((id) => {
          const record = records[id];
          return (
            <li key={id} {...stylex.props(styles.summaryRow)}>
              <span
                {...stylex.props(
                  styles.dot,
                  record === "done" && styles.dotDone,
                  record === "skipped" && styles.dotSkipped,
                )}
              >
                {record === "done" && <Icon d={ICONS.check} size={10} strokeWidth={2.2} />}
              </span>
              <span
                {...stylex.props(styles.summaryLabel, record === "done" && styles.summaryLabelDone)}
              >
                {STEP_COPY[id].label}
              </span>
              <span
                {...stylex.props(
                  styles.summaryNote,
                  record === "skipped" && styles.summaryNoteSkipped,
                )}
              >
                {summaryNote(record)}
              </span>
            </li>
          );
        })}
      </ul>
      <span {...stylex.props(ui.help)}>
        {skipped > 0
          ? `${skipped} skipped. Each one is a line in Getting started on Home, and you can hide that list once you are done.`
          : resumed
            ? "Anything you skipped before the reload is a line in Getting started on Home."
            : "Nothing skipped. The Getting started list will still be on Home until you hide it."}
      </span>
    </>
  );
}
