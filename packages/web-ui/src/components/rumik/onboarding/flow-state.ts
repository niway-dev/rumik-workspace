import type { MemberRole } from "@rumik/domain/onboarding";

import type { OnboardingShortcutId } from "./flow-model";

/*
 * What the member has typed and chosen so far. The pre-creation part becomes the workspace; the
 * rest only drives the previews, the invitations and the Getting started writes.
 */

export type TeamRow = { id: string; name: string; key: string; keyEdited: boolean };

export type InviteRow = {
  id: string;
  email: string;
  role: "member" | "admin";
  /** Set once the invitation exists: the link to share. */
  link?: string;
};

/** The try-it card of the Private drafts step: live, edited in a draft, in review, published. */
export type DraftStage = "live" | "draft" | "review" | "published";

/** How Step 5 brings existing work in: an AI agent prompt, terminal Linear CLI, or a clean board. */
export type WorkSource = "agent" | "linear" | "empty";

export type FlowDraft = {
  displayName: string;
  role: MemberRole | null;
  name: string;
  slug: string;
  slugEdited: boolean;
  issuePrefix: string;
  prefixEdited: boolean;
  timezone: string;
  teams: TeamRow[];
  invites: InviteRow[];
  source: WorkSource;
  draftStage: DraftStage;
  scopes: ReadonlyArray<string>;
  snippet: "mcp" | "cli";
  learned: ReadonlyArray<OnboardingShortcutId>;
  /** The shortcut tried last, for the Keyboard preview. */
  lastShortcut: OnboardingShortcutId | null;
};

/** The workspace once it exists on the server. */
export type CreatedWorkspace = {
  workspaceId: string;
  slug: string;
  name: string;
  /** The teams as the server has them, once loaded. Invitations need a team id. */
  teams: ReadonlyArray<{ teamId: string; name: string; key: string }>;
};

/** An inline error the server tied to one field: the field's name and the copy to show under it. */
export type FieldIssue = { field: string; message: string };

let rowSeq = 0;
export function rowId(): string {
  rowSeq += 1;
  return `row-${rowSeq}`;
}

export function hasEmail(row: InviteRow): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email.trim());
}

/** Rows that repeat an earlier row's email: the server would revoke the first one's link. */
export function duplicateInviteIds(rows: ReadonlyArray<InviteRow>): ReadonlySet<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (!hasEmail(row)) continue;
    const email = row.email.trim().toLowerCase();
    if (seen.has(email)) duplicates.add(row.id);
    else seen.add(email);
  }
  return duplicates;
}

/** Two letters for a team or workspace mark: "Core Sync" is CS, "Design" is DE. */
export function markOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "··";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
}
