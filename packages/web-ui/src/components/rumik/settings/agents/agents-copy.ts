import { PEOPLE_IMPORT_NOTICE, PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { CLI_COMMENTS, type CliComments } from "../../onboarding/commands";
/**
 * The shapes and words of Settings → Agents and keys, shared by the web and the desktop. The
 * English copy is the default; an app that translates passes its own full object.
 */

export type AgentScope =
  | "read"
  | "drafts:write"
  | "publish"
  | "lease"
  | "workflow:write"
  | "structure:write"
  | "people:import";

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
  /** With `people:import`: the version of the notice the dialog showed. */
  peopleNoticeVersion?: string;
};

export type MintedKey = { key: string; keyPrefix: string };

/** To the minute, in the reader's locale: `Dec 12, 2026, 7:51 PM`. */
export function formatMinute(timestamp: number, locale?: string): string {
  return new Date(timestamp).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}

/** The rule shown in the key table: `expired` and `revoked` keys are history, not controls. */
export function keyState(key: AgentKeyView, now: number): "active" | "revoked" | "expired" {
  if (key.revokedAt !== undefined) return "revoked";
  if (key.expiresAt !== undefined && key.expiresAt <= now) return "expired";
  return "active";
}

export type ConnectCopy = {
  cliTitle: string;
  cliBody: string;
  cliBlockLabel: string;
  cliComments: CliComments;
  mcpTitle: string;
  mcpBody: string;
  claudeCode: string;
  otherClients: string;
  mcpCommandLabel: string;
  mcpConfigLabel: string;
  copyCommands: string;
  copyCommand: string;
  copyConfig: string;
  copied: string;
};

export type KeysCopy = {
  /** Names one agent's table for a screen reader. */
  tableLabel(agent: string): string;
  empty: string;
  key: string;
  scopes: string;
  teams: string;
  lastUsed: string;
  expires: string;
  actions: string;
  allTeams: string;
  unknownTeam: string;
  never: string;
  readsDrafts: string;
  revoke: string;
  revokeKey(prefix: string): string;
  revoked: string;
  expired: string;
};

export type MintCopy = {
  title(agent: string): string;
  description: string;
  label: string;
  scopes: string;
  /** What each scope lets the agent do; the scope names themselves are not translated. */
  scopeHints: Record<AgentScope, string>;
  /** Shown beside `people:import`: ticking it is the consent to store people. */
  peopleNotice: { title: string; lines: readonly string[]; consent: string };
  /** The version of `peopleNotice`, sent with the key; see `@rumik/domain/people`. */
  peopleNoticeVersion: string;
  teams: string;
  allTeams: string;
  personalScope: string;
  personalScopeHint: string;
  expires: string;
  expiryOptions: Record<"30" | "90" | "365" | "none", string>;
  cancel: string;
  submit: string;
  revealTitle(agent: string): string;
  revealDescription: string;
  newKey: string;
  copy: string;
  copied: string;
  setupMethod: string;
  cliHint: string;
  mcpHint: string;
  done: string;
  discardTitle: string;
  discardDescription: string;
  goBack: string;
  closeAnyway: string;
};

export type AgentsCopy = {
  title: string;
  description: string;
  newAgent: string;
  newAgentDescription: string;
  nameLabel: string;
  namePlaceholder: string;
  create: string;
  cancel: string;
  /** The close button of a dialog. */
  close: string;
  groupTitle: string;
  /** Beside the group's title: who sees and changes these. */
  groupScope: string;
  loading: string;
  empty: string;
  created(date: string, activeKeys: number): string;
  mintKey: string;
  actionsFor(agent: string): string;
  archive: string;
  archived: string;
  keys: KeysCopy;
  mint: MintCopy;
  connect: ConnectCopy;
  formatDate(timestamp: number): string;
};

export const DEFAULT_AGENTS_COPY: AgentsCopy = {
  title: "Agents and keys",
  description: "Agents act as members of the workspace, each with its own API keys.",
  newAgent: "New agent",
  newAgentDescription: "Give it a name you will recognise, then mint a key for it.",
  nameLabel: "Agent name",
  namePlaceholder: "Claude Code on my laptop",
  create: "Create agent",
  cancel: "Cancel",
  close: "Close",
  groupTitle: "Your agents",
  groupScope: "Only you see and manage these",
  loading: "Loading agents…",
  empty: "No agents yet. Create one, then mint a key for it.",
  created: (date, activeKeys) =>
    `Created ${date} · ${activeKeys} active ${activeKeys === 1 ? "key" : "keys"}`,
  mintKey: "Mint key",
  actionsFor: (agent) => `Actions for ${agent}`,
  archive: "Archive",
  archived: "Archived",
  keys: {
    tableLabel: (agent) => `Keys of ${agent}`,
    empty: "No keys. Mint one to let this agent in.",
    key: "Key",
    scopes: "Scopes",
    teams: "Teams",
    lastUsed: "Last used",
    expires: "Expires",
    actions: "Actions",
    allTeams: "All my teams",
    unknownTeam: "Unknown team",
    never: "Never",
    readsDrafts: "reads your private drafts",
    revoke: "Revoke",
    revokeKey: (prefix) => `Revoke ${prefix}`,
    revoked: "Revoked",
    expired: "Expired",
  },
  mint: {
    title: (agent) => `Mint a key for ${agent}`,
    description: "The key is shown once. Revoke it here at any time.",
    label: "Label (optional)",
    scopes: "Scopes",
    scopeHints: {
      read: "list and read issues",
      "drafts:write": "write into your private drafts",
      lease: "claim an issue and start it",
      publish: "writes live without review",
      "workflow:write": "edits statuses and GitHub rules in your teams",
      "structure:write": "creates labels and teams; never deletes, renames or invites",
      "people:import": "keeps names and emails of imported people; read the notice below",
    },
    peopleNotice: PEOPLE_IMPORT_NOTICE.en,
    peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
    teams: "Teams",
    allTeams: "All my teams",
    personalScope: "Personal scope",
    personalScopeHint: "read your private drafts",
    expires: "Expires",
    expiryOptions: {
      "90": "90 days (default)",
      "30": "30 days",
      "365": "365 days",
      none: "No expiry",
    },
    cancel: "Cancel",
    submit: "Mint key",
    revealTitle: (agent) => `Key for ${agent}`,
    revealDescription:
      "Copy this key now. Once you close this dialog it is hidden forever — Rumik keeps only its hash.",
    newKey: "New key",
    copy: "Copy",
    copied: "Copied",
    setupMethod: "Setup method",
    cliHint: "Run these commands to connect the CLI. The key above is already filled in.",
    mcpHint: "Register the MCP server with Claude Code or another MCP client.",
    done: "Done",
    discardTitle: "Close without copying the key?",
    discardDescription: "The key cannot be shown again. You would have to mint a new one.",
    goBack: "Go back",
    closeAnyway: "Close anyway",
  },
  connect: {
    cliTitle: "Connect the Rumik CLI",
    cliBody:
      "The CLI lets a coding agent read issues, claim and update them, and edit documents with full context. Mint a key above, then run these commands where the agent works.",
    cliBlockLabel: "CLI setup commands",
    cliComments: CLI_COMMENTS,
    mcpTitle: "Connect an MCP client",
    mcpBody:
      "The MCP server gives an agent the same issues, documents and leases as ten tools, with everything in Markdown. It runs on the agent's machine and reads the URL and key from its environment. Mint a key above, then register it.",
    claudeCode: "Claude Code",
    otherClients: "Other MCP clients (mcp.json)",
    mcpCommandLabel: "MCP setup command",
    mcpConfigLabel: "MCP config",
    copyCommands: "Copy commands",
    copyCommand: "Copy command",
    copyConfig: "Copy config",
    copied: "Copied",
  },
  formatDate: (timestamp) => formatMinute(timestamp),
};
