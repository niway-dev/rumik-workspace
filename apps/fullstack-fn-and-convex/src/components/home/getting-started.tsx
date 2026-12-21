import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  GettingStartedCard,
  GettingStartedChip,
  GettingStartedHidden,
  KeysPractice,
  ONBOARDING_SHORTCUTS,
  shortcutKeysLabel,
  type GettingStartedRow,
  type OnboardingShortcutId,
} from "@rumik/web-ui";
import {
  CHECKLIST_ITEMS,
  checklistView,
  type ChecklistItemId,
  type ChecklistView,
  type GettingStarted,
  type GettingStartedPatch,
} from "@rumik/domain/onboarding";
import { useGettingStarted } from "@rumik/sync-react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceAgents } from "@/components/directory/directory-support";

const lessonKeySummary = () => {
  const create = shortcutKeysLabel("createIssue", "web", "mac") ?? "";
  const command = shortcutKeysLabel("commandMenu", "web", "mac") ?? "";
  const search = shortcutKeysLabel("searchIssues", "web", "mac") ?? "";
  const issues = shortcutKeysLabel("goIssues", "web", "mac", { sequenceSeparator: " then " }) ?? "";
  return `${create}, ${command}, ${search} and ${issues}`;
};

const createIssueKey = () => shortcutKeysLabel("createIssue", "web", "mac") ?? "";

/** The words of each item, in the prototype's voice. */
export const CHECKLIST_COPY: Record<
  ChecklistItemId,
  Pick<GettingStartedRow, "label" | "note" | "where" | "cta">
> = {
  workspace: { label: "Create your workspace", where: "Workspace settings", cta: "Open" },
  teams: { label: "Set up your teams", where: "Teams", cta: "Open" },
  invite: { label: "Invite your people", where: "Settings → Members", cta: "Open" },
  keys: { label: "Learn four keys", note: lessonKeySummary(), cta: "Practice" },
  issue: {
    label: "Create your first issue",
    note: `Press ${createIssueKey()} to create an issue. It becomes your team's first issue.`,
    cta: "Create",
  },
  agent: {
    label: "Connect an agent",
    note: "Mint a scoped key, then paste one line into Claude Code.",
    where: "Settings → Agents",
    cta: "Set up",
  },
  github: {
    label: "Connect GitHub",
    note: "Link pull requests by issue key and move issues by your rules.",
    where: "Settings → Integrations",
    cta: "Connect",
  },
};

export const GETTING_STARTED_TITLE = "Getting started";

function headline(view: ChecklistView): string {
  const left = view.total - view.doneCount;
  if (left === 0) return "All done. Hide this card whenever you like.";
  const skipped = view.rows.some((row) => row.skipped && !row.done);
  return skipped
    ? `${left} left. The dashed ones are what you skipped during setup.`
    : `${left} left.`;
}

/** The seven items in their fixed order, for the stone mark and the segments. */
function stonesOf(view: ChecklistView) {
  return CHECKLIST_ITEMS.map((id) => {
    const row = view.rows.find((candidate) => candidate.id === id);
    return { done: row?.done ?? false, skipped: row?.skipped ?? false };
  });
}

/**
 * Which items live data already shows as done: another member or a pending invitation, any issue
 * in the member's teams, an active agent in the workspace, a GitHub installation. The queries run
 * while the stored list is incomplete, hidden or not, so the sidebar chip's count stays right; they
 * stop once every item is done.
 */
function useDerivedItems(
  workspaceId: string,
  enabled: boolean,
  isAdmin: boolean,
  hasIssues: boolean | undefined,
): Partial<Record<ChecklistItemId, boolean>> {
  const args = enabled ? { workspaceId } : "skip";
  const members = useQuery(convexQuery(api.members.listMembers, args));
  // Only an owner or admin may list invitations; for anyone else the members list decides.
  const invitations = useQuery(
    convexQuery(api.invitations.listInvitations, enabled && isAdmin ? { workspaceId } : "skip"),
  );
  const agents = useWorkspaceAgents(workspaceId, enabled);
  const setup = useQuery(convexQuery(api.github.getSetupStatus, args));
  return {
    invite: (members.data?.length ?? 0) > 1 || (invitations.data?.length ?? 0) > 0,
    issue: hasIssues === true,
    agent: (agents?.length ?? 0) > 0,
    github: setup.data?.installation != null,
  };
}

/**
 * Writes the items live data shows as done but the row does not hold yet, once per set, so a later
 * delete (the only member leaves, the issue is archived) does not reopen them.
 */
function useLatch(
  view: ChecklistView | null,
  update: (patch: GettingStartedPatch) => Promise<void>,
) {
  const key = view?.toLatch.join(",") ?? "";
  const sent = useRef("");
  const retries = useRef(0);
  useEffect(() => {
    if (key === "" || sent.current === key) return;
    sent.current = key;
    update({ done: key.split(",") as ChecklistItemId[] }).catch(() => {
      // One retry, on the next change: a write the server keeps refusing must not loop. The card
      // still shows the derived item ticked, and the next visit to Home tries again.
      if (retries.current < 1) {
        retries.current += 1;
        sent.current = "";
      }
    });
  }, [key, update]);
}

function failed(error: unknown) {
  toast.error(error instanceof Error ? error.message : "Could not save. Try again.");
}

type SectionProps = {
  slug: string;
  workspaceId: string;
  /** An owner or admin: only they may list pending invitations. */
  isAdmin: boolean;
  /** Whether Home sees any issue in the member's teams; `undefined` while Home syncs. */
  hasIssues: boolean | undefined;
  onNewIssue: () => void;
};

/**
 * The Getting started card on Home, for a member who ran the first-run flow (see the decisions in
 * `docs/features/workspace-and-teams.md`). Renders nothing for anyone else.
 */
export function GettingStartedSection({
  slug,
  workspaceId,
  isAdmin,
  hasIssues,
  onNewIssue,
}: SectionProps) {
  const { state, update } = useGettingStarted();
  const progress = state.status === "ready" ? state.progress : null;
  const stored = progress === null ? null : checklistView(progress);
  const derived = useDerivedItems(
    workspaceId,
    stored !== null && !stored.complete,
    isAdmin,
    hasIssues,
  );
  const view = progress === null ? null : checklistView(progress, derived);
  useLatch(view, update);
  const navigate = useNavigate();
  const [practicing, setPracticing] = useState(false);

  if (progress === null || view === null) return null;
  // Once everything is done a hidden card is gone for good; the sidebar chip goes with it.
  if (progress.hidden && view.complete) return null;

  const setHidden = (hidden: boolean) => update({ hidden }).catch(failed);

  if (progress.hidden) {
    return (
      <GettingStartedHidden
        text="Getting started is hidden. It stays in the sidebar until every item is done."
        action="Show it again"
        onShow={() => void setHidden(false)}
      />
    );
  }

  const open = (id: string) => {
    switch (id as ChecklistItemId) {
      case "workspace":
        return void navigate({ to: "/w/$slug/workspace", params: { slug } });
      case "teams":
        return void navigate({ to: "/w/$slug/teams", params: { slug } });
      case "invite":
        return void navigate({ to: "/w/$slug/settings/members", params: { slug } });
      case "keys":
        return setPracticing(true);
      case "issue":
        return onNewIssue();
      case "agent":
        return void navigate({ to: "/w/$slug/settings/agents", params: { slug } });
      case "github":
        return void navigate({ to: "/w/$slug/settings/integrations", params: { slug } });
    }
  };

  const rows = view.rows.map((row) => ({ ...row, ...CHECKLIST_COPY[row.id] }));
  return (
    <>
      <GettingStartedCard
        copy={{
          title: GETTING_STARTED_TITLE,
          headline: headline(view),
          skippedBadge: "Skipped in setup",
          hide: "Hide Getting started",
          markLabel: `${view.doneCount} of ${view.total} done`,
        }}
        rows={rows}
        stones={stonesOf(view)}
        doneCount={view.doneCount}
        total={view.total}
        onOpen={open}
        onHide={() => void setHidden(true)}
      />
      {practicing ? (
        <PracticeDialog
          done={progress.done.includes("keys")}
          onLearned={() => update({ done: ["keys"] }).catch(failed)}
          onClose={() => setPracticing(false)}
        />
      ) : null}
    </>
  );
}

function PracticeDialog({
  done,
  onLearned,
  onClose,
}: {
  done: boolean;
  onLearned: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [learned, setLearned] = useState<OnboardingShortcutId[]>(() =>
    done ? ONBOARDING_SHORTCUTS.map((shortcut) => shortcut.id) : [],
  );
  const onShortcut = (id: OnboardingShortcutId) => {
    if (learned.includes(id)) return;
    const next = [...learned, id];
    setLearned(next);
    if (next.length === ONBOARDING_SHORTCUTS.length && !done) void onLearned();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Learn four keys</DialogTitle>
          <DialogDescription>
            Press each one on the pad, or click it. They work everywhere in Rumik.
          </DialogDescription>
        </DialogHeader>
        <KeysPractice learned={learned} onShortcut={onShortcut} />
        <DialogFooter>
          <Button
            variant={learned.length === ONBOARDING_SHORTCUTS.length ? "default" : "outline"}
            onClick={onClose}
          >
            {learned.length === ONBOARDING_SHORTCUTS.length ? "Done" : "Later"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The sidebar chip: shown while the card is hidden and items are left, from the stored row only
 * (Home latches what live data shows, so the count catches up the next time Home opens).
 */
export function GettingStartedSidebarChip({ slug }: { slug: string }) {
  const { state, update } = useGettingStarted();
  const navigate = useNavigate();
  if (state.status !== "ready") return null;
  const view = checklistView(state.progress);
  if (!state.progress.hidden || view.complete) return null;
  return (
    <GettingStartedChip
      title={GETTING_STARTED_TITLE}
      action="Show on Home"
      stones={stonesOf(view)}
      doneCount={view.doneCount}
      total={view.total}
      onShow={() => {
        update({ hidden: false })
          .then(() => navigate({ to: "/w/$slug", params: { slug } }))
          .catch(failed);
      }}
    />
  );
}

/** Whether the member still has board tips to see, and how to dismiss them for good. */
export function useBoardTips(): { active: boolean; dismiss: () => void } {
  const { state, update } = useGettingStarted();
  const progress: GettingStarted | null = state.status === "ready" ? state.progress : null;
  return {
    active: progress !== null && !progress.boardTipsDone,
    dismiss: () => void update({ boardTipsDone: true }).catch(failed),
  };
}
