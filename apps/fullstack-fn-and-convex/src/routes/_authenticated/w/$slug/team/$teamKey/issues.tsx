import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button, PageHeader } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Board } from "@/components/issues/board";
import { DraftBar } from "@/components/issues/draft-bar";
import { IssueList } from "@/components/issues/list";
import { NewIssueDialog, type NewIssueValues } from "@/components/issues/new-issue-dialog";
import { PeekDrawer } from "@/components/issues/peek-drawer";
import { Notice } from "@/components/page";
import { useOpenDraft } from "@/hooks/use-draft";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorMessage } from "@/lib/convex-errors";
import {
  buildBoard,
  draftSummary,
  mergeOps,
  publishErrorMessage,
  type IssueLike,
} from "@/lib/issue-board";

type Layout = "board" | "list";

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/issues")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { layout: Layout; peek: string | undefined } => ({
    layout: search.layout === "list" ? "list" : "board",
    peek: typeof search.peek === "string" ? search.peek : undefined,
  }),
  component: TeamIssuesPage,
});

const styles = stylex.create({
  content: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  scroll: { flex: "1 1 0", minWidth: 0, overflow: "auto" },
  tabs: {
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "2px",
    padding: "2px",
  },
  tab: {
    backgroundColor: "transparent",
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    height: "24px",
    paddingInline: "10px",
  },
  tabOn: { backgroundColor: v5.hov, color: v5.ink },
  hint: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10.5px", marginLeft: "6px" },
  accent: { color: v5Accent.acc },
});

function TeamIssuesPage() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return <TeamLoader slug={slug} teamKey={teamKey} workspaceId={workspace.workspaceId} />;
}

function TeamLoader(props: { slug: string; teamKey: string; workspaceId: string }) {
  const { slug, workspaceId } = props;
  const team = useTeamByKey(workspaceId, props.teamKey);
  if (team.status === "loading") return null;
  if (team.status === "missing") {
    return (
      <Notice>
        <p>Team not found</p>
        <Link to="/w/$slug/teams" params={{ slug }}>
          All teams
        </Link>
      </Notice>
    );
  }
  return <TeamIssues key={team.teamId} workspaceId={workspaceId} team={team} />;
}

/** True when the keystroke belongs to a text field: shortcuts stay out of the way. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.closest("[contenteditable]") !== null ||
    target.closest('[role="menu"]') !== null
  );
}

function TeamIssues({
  workspaceId,
  team,
}: {
  workspaceId: string;
  team: { teamId: string; name: string; key: string; defaultStatusId: string | null };
}) {
  const { teamId } = team;
  const { layout, peek } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const statuses = useQuery(convexQuery(api.statuses.listStatuses, { workspaceId, teamId }));
  const issues = useQuery(convexQuery(api.issues.listTeamIssues, { workspaceId, teamId }));
  const labelRows = useQuery(convexQuery(api.labels.listLabels, { workspaceId }));
  const members = useQuery(convexQuery(api.members.listMembers, { workspaceId }));
  const projectRows = useQuery(convexQuery(api.projects.listProjects, { workspaceId }));
  const peeked = useQuery(
    convexQuery(api.issues.getIssueByKey, peek === undefined ? "skip" : { workspaceId, key: peek }),
  );

  const draft = useOpenDraft(workspaceId);
  const createIssue = useMutation(api.issues.createIssue);
  const updateIssue = useMutation(api.issues.updateIssue);
  const appendOp = useMutation(api.changesets.appendChangesetOp);

  const [draftMode, setDraftMode] = useState(false);
  const [dialog, setDialog] = useState<{ open: boolean; statusId: string | null }>({
    open: false,
    statusId: null,
  });
  const [busy, setBusy] = useState(false);

  const scope = scopeKey.team(teamId);
  // Labels and projects of the team's own scope and of the workspace.
  const labels = useMemo(
    () => (labelRows.data ?? []).filter((row) => row.scopeKey === "ws" || row.scopeKey === scope),
    [labelRows.data, scope],
  );
  const projects = useMemo(
    () => (projectRows.data ?? []).filter((row) => row.scopeKey === "ws" || row.scopeKey === scope),
    [projectRows.data, scope],
  );
  const ops = draft.changeset?.ops ?? [];

  const columns = useMemo(
    () =>
      buildBoard({
        teamId,
        defaultStatusId: team.defaultStatusId,
        statuses: statuses.data ?? [],
        issues: (issues.data ?? []) as IssueLike[],
        labels,
        members: members.data ?? [],
        ops,
      }),
    [teamId, team.defaultStatusId, statuses.data, issues.data, labels, members.data, ops],
  );

  const setSearch = (next: { layout?: Layout; peek?: string | undefined }) =>
    void navigate({ search: (prev) => ({ ...prev, ...next }), replace: true });

  const openNewIssue = (statusId?: string) =>
    setDialog({
      open: true,
      statusId: statusId ?? team.defaultStatusId ?? columns[0]?.status.id ?? null,
    });

  // `C` opens the dialog; `Esc` closes the peek unless the title field, a menu or the dialog took it.
  const onKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  onKeyDownRef.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.toLowerCase() === "c" && !isTyping(event.target) && !dialog.open) {
      event.preventDefault();
      openNewIssue();
    } else if (event.key === "Escape" && peek !== undefined && !dialog.open) {
      if (document.querySelector('[data-slot="dropdown-menu-content"]') !== null) return;
      setSearch({ peek: undefined });
    }
  };
  // One listener for the page's life: re-adding it on every render would move it after a menu's own
  // Esc handler, which unmounts the menu before this check and closes the peek too.
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDownRef.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const submitNewIssue = async (values: NewIssueValues, asDraft: boolean) => {
    try {
      if (asDraft) {
        const changesetId = await draft.ensure();
        await appendOp({
          workspaceId,
          operationId: values.operationId,
          changesetId,
          op: {
            opType: "create",
            targetKind: "issue",
            targetId: values.issueId,
            targetScopeKey: scope,
            patch: {
              issueId: values.issueId,
              teamId,
              title: values.title,
              statusId: values.statusId,
              priority: values.priority,
              labelIds: values.labelIds,
              ...(values.assigneeMemberId === null
                ? {}
                : { assigneeMemberId: values.assigneeMemberId }),
            },
          },
        });
        toast.success("Added to your private draft");
      } else {
        await createIssue({
          workspaceId,
          operationId: values.operationId,
          issueId: values.issueId,
          teamId,
          title: values.title,
          statusId: values.statusId,
          priority: values.priority,
          labelIds: values.labelIds,
          ...(values.assigneeMemberId === null
            ? {}
            : { assigneeMemberId: values.assigneeMemberId }),
        });
        toast.success("Issue created");
      }
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  const saveEdit = async (issue: IssueLike, patch: Record<string, unknown>) => {
    try {
      if (draftMode) {
        const changesetId = await draft.ensure();
        await appendOp({
          workspaceId,
          operationId: newLogicalId(),
          changesetId,
          op: {
            opType: "update",
            targetKind: "issue",
            targetId: issue.id,
            targetScopeKey: scopeKey.team(issue.teamId),
            baseRev: issue.rev,
            patch,
          },
        });
      } else {
        await updateIssue({
          workspaceId,
          operationId: newLogicalId(),
          issueId: issue.id,
          patch,
        });
      }
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  const run = async (action: () => Promise<unknown>, success: string, onError = errorMessage) => {
    setBusy(true);
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(onError(error));
    } finally {
      setBusy(false);
    }
  };

  const loadError = statuses.error ?? issues.error;
  if (loadError) {
    return (
      <Notice>
        <p>{errorMessage(loadError)}</p>
      </Notice>
    );
  }

  const summary = ops.length > 0 ? draftSummary(ops) : null;
  const peekIssue = peek === undefined ? undefined : (peeked.data as IssueLike | null | undefined);
  const updateOps = ops.filter((op) => op.opType === "update");
  const peekEdited = peekIssue != null && updateOps.some((op) => op.targetId === peekIssue.id);
  const drafted = peekIssue != null && peekEdited ? mergeOps(updateOps, peekIssue.id) : {};

  return (
    <>
      <PageHeader
        title={`${team.name} · Issues`}
        actions={
          <>
            <div role="group" aria-label="Layout" {...stylex.props(styles.tabs)}>
              {(["board", "list"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={layout === value}
                  onClick={() => setSearch({ layout: value })}
                  {...stylex.props(styles.tab, layout === value && styles.tabOn)}
                >
                  {value === "board" ? "Board" : "List"}
                </button>
              ))}
            </div>
            <Button size="sm" onClick={() => openNewIssue()}>
              New issue
              <span {...stylex.props(styles.hint)}>C</span>
            </Button>
          </>
        }
      />
      <div {...stylex.props(styles.content)}>
        <div {...stylex.props(styles.scroll)}>
          {layout === "list" ? (
            <IssueList
              columns={columns}
              selectedKey={peek}
              onOpen={(key) => setSearch({ peek: key })}
            />
          ) : (
            <Board
              columns={columns}
              selectedKey={peek}
              onOpen={(key) => setSearch({ peek: key })}
              onAdd={(statusId) => openNewIssue(statusId)}
            />
          )}
        </div>
        {peek === undefined ? null : (
          <PeekDrawer
            workspaceId={workspaceId}
            peekKey={peek}
            issue={peekIssue}
            drafted={drafted}
            edited={peekEdited}
            draftMode={draftMode}
            statuses={statuses.data ?? []}
            labels={labels}
            members={members.data ?? []}
            projects={projects}
            onSave={saveEdit}
            onClose={() => setSearch({ peek: undefined })}
          />
        )}
      </div>

      <NewIssueDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((prev) => ({ ...prev, open }))}
        teamName={team.name}
        statuses={statuses.data ?? []}
        initialStatusId={dialog.statusId ?? columns[0]?.status.id ?? ""}
        labels={labels}
        members={members.data ?? []}
        draftMode={draftMode}
        onSubmit={submitNewIssue}
      />

      <DraftBar
        draftMode={draftMode}
        onDraftModeChange={setDraftMode}
        summary={summary}
        busy={busy || !draft.ready}
        onDiscard={() => void run(() => draft.discard(), "Draft discarded")}
        onPublish={() => void run(() => draft.publish(), "Draft published", publishErrorMessage)}
      />
    </>
  );
}
