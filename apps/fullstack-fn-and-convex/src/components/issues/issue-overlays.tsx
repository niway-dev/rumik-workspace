import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, type ComponentProps, type FocusEvent } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { Button, NewIssueDialog, UNSYNCED_LABEL, useSheetPresence } from "@rumik/web-ui";
import { PeekDrawer } from "./peek-drawer";
import {
  useIssueOverlayHost,
  type IssueOverlayHost,
  type WebIssueOverlayHostOptions,
} from "./use-issue-overlay-host";

const styles = stylex.create({
  unavailable: {
    backgroundColor: v5.bg,
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minWidth: 0,
  },
  unavailableHead: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    height: "44px",
    justifyContent: "flex-end",
    paddingInline: "16px",
  },
  unavailableBody: { display: "flex", flexDirection: "column", gap: "12px", padding: "20px" },
  unavailableText: { fontSize: typeScale.ui, margin: 0 },
});

export type { IssueOverlayHost } from "./use-issue-overlay-host";

export type IssuePeekRequest = { teamId: string; issueId: string };
export type IssueNewIssueRequest = {
  teamId: string;
  /** The member the form starts assigned to; omitted starts it assigned to this member. */
  initialAssigneeMemberId?: string | null;
};

export type IssueOverlayReturnTarget =
  | HTMLElement
  | { current: HTMLElement | null }
  | (() => HTMLElement | null)
  | null;

export type IssueOverlaysProps = {
  peek?: IssuePeekRequest | null;
  newIssue?: IssueNewIssueRequest | null;
  onClose(): void;
  onCreated?(issueId: string, asDraft: boolean): void;
  onOpenFull?(target: { teamId: string; issueId: string }): void;
  returnFocusTo?: IssueOverlayReturnTarget;
  draftMode?: boolean;
  onOpenTrash?: () => void;
};

function returnTargetOf(target: IssueOverlayReturnTarget | undefined): HTMLElement | null {
  if (target === null || target === undefined) return null;
  if (typeof target === "function") return target();
  if ("current" in target) return target.current;
  return target;
}

/**
 * The web peek and New issue form for one team, wired from its host. The team screen uses the
 * same `IssuePeekPanel` inside its layout.
 */
export function IssuePeekPanel({
  host,
  onClose,
  position,
  onPrevious,
  onNext,
  onOpenIssue,
  onOpenFull,
}: {
  host: IssueOverlayHost;
  onClose(): void;
  position: { index: number; total: number } | null;
  onPrevious?(): void;
  onNext?(): void;
  onOpenIssue(token: string): void;
  onOpenFull?(): void;
}) {
  const sheet = useSheetPresence(host.peek.open, "panel-right");
  const lastPeekRef = useRef<ComponentProps<typeof PeekDrawer> | null>(null);
  const issue = host.peek.issue;
  const token = host.peek.token;
  const buildProps = (): ComponentProps<typeof PeekDrawer> | null => {
    if (!host.peek.open || token === undefined) return null;
    const peekKey = issue?.unsynced === true ? UNSYNCED_LABEL : (issue?.key ?? token);
    const actionsDisabledReason = host.actionsReasonOf(issue?.unsynced === true);
    const deleteDisabledReason = host.deleteReasonOf(issue?.unsynced === true);
    return {
      workspaceId: host.workspaceId,
      peekKey,
      issue,
      drafted: host.peek.drafted,
      edited: host.peek.edited,
      draftMode: host.draftMode,
      readOnly: host.readOnly,
      warm: host.warm,
      canCreate: host.online,
      lease: host.peek.lease,
      canRelease: host.peek.canRelease,
      onRelease: host.releaseLease,
      statuses: host.data.statuses,
      labels: host.data.labels,
      members: host.data.members,
      projects: host.data.projects,
      sprints: host.data.sprints,
      onSave: host.saveEdit,
      position,
      ...(onPrevious === undefined ? {} : { onPrevious }),
      ...(onNext === undefined ? {} : { onNext }),
      subIssues: host.peek.subIssues,
      onOpenIssue,
      onCopyLink: () => host.copyPeekLink(issue?.key ?? token),
      onCopyId: () => host.copyId(issue),
      onCopyBranch: () => void host.copyBranch(issue),
      moveTargets: host.data.moveTargets,
      actionsDisabledReason,
      deleteDisabledReason,
      onArchive: () => {
        if (issue != null) void host.removeIssue(issue, "archive");
      },
      onDelete: () => {
        if (issue != null) void host.removeIssue(issue, "delete");
      },
      onMove: (toTeamId) => {
        if (issue != null) void host.moveIssueToTeam(issue, toTeamId);
      },
      autoStart: host.autoStart,
      onAutoStartChange: host.setAutoStart,
      onClose,
      ...(onOpenFull === undefined ? {} : { onOpenFull }),
    };
  };
  const peekProps = buildProps();
  // Only an issue that resolved is worth keeping for the exit slide: an archived or unknown one
  // would flash "Issue not found" while the drawer leaves.
  if (peekProps !== null && peekProps.issue != null) lastPeekRef.current = peekProps;
  const peekToShow = peekProps ?? lastPeekRef.current;
  if (!sheet.mounted || peekToShow === null) return null;
  return (
    <PeekDrawer
      {...peekToShow}
      motion={sheet.motion}
      leaving={!host.peek.open}
      onTransitionEnd={sheet.onTransitionEnd}
    />
  );
}

/** Issue overlays outside a team screen: the peek for `{ teamId, issueId }` and the New issue form for `{ teamId }`. */
export function IssueOverlays(props: IssueOverlaysProps) {
  const peekIssueId = props.peek?.issueId ?? null;
  const teamId = props.peek?.teamId ?? props.newIssue?.teamId;
  const lastPeekId = useRef<string | null>(null);
  const peekHadFocus = useRef(false);
  const returnTo = useRef(props.returnFocusTo);
  returnTo.current = props.returnFocusTo;

  useEffect(() => {
    if (peekIssueId !== null) {
      lastPeekId.current = peekIssueId;
      peekHadFocus.current = false;
      return;
    }
    const closed = lastPeekId.current;
    lastPeekId.current = null;
    if (closed === null || !peekHadFocus.current) return;
    peekHadFocus.current = false;
    returnTargetOf(returnTo.current)?.focus();
  }, [peekIssueId]);

  if (teamId === undefined) return null;
  return (
    <IssueOverlaysInner
      {...props}
      teamId={teamId}
      onPeekFocus={() => {
        peekHadFocus.current = true;
      }}
      onPeekBlur={() => {
        peekHadFocus.current = false;
      }}
    />
  );
}

function IssueOverlaysInner({
  teamId,
  peek,
  newIssue,
  onClose,
  onCreated,
  onOpenFull,
  draftMode,
  onOpenTrash,
  onPeekFocus,
  onPeekBlur,
}: IssueOverlaysProps & {
  teamId: string;
  onPeekFocus(): void;
  onPeekBlur(): void;
}) {
  const peekToken = peek?.teamId === teamId ? peek?.issueId : undefined;
  const options: WebIssueOverlayHostOptions = {
    peek: peekToken,
    onClosePeek: onClose,
    ...(onOpenTrash === undefined ? {} : { onOpenTrash }),
    ...(draftMode === undefined ? {} : { initialDraftMode: draftMode }),
  };
  const host = useIssueOverlayHost(teamId, options);
  const form = newIssue?.teamId === teamId ? newIssue : null;
  const request = peek?.teamId === teamId ? peek : null;
  const onBoxBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Element) || event.currentTarget.contains(next)) return;
    if (!next.hasAttribute("data-peek-backdrop")) onPeekBlur();
  };

  if (host.warmScope === undefined) return null;
  if (host.warmScope === false) {
    return (
      <div {...stylex.props(styles.unavailable)} role="alert">
        <header {...stylex.props(styles.unavailableHead)}>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
            ×
          </Button>
        </header>
        <div {...stylex.props(styles.unavailableBody)}>
          <p {...stylex.props(styles.unavailableText)}>Not available here</p>
          {onOpenFull === undefined || request === null ? null : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenFull({ teamId, issueId: request.issueId })}
            >
              Open in team
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {request === null || !host.peek.open ? null : (
        <div onFocus={onPeekFocus} onBlur={onBoxBlur}>
          <IssuePeekPanel
            host={host}
            onClose={onClose}
            position={null}
            onOpenIssue={(token) => {
              // The same team's issue opens in the same overlay when the caller asks.
              if (onOpenFull !== undefined) onOpenFull({ teamId, issueId: token });
            }}
            {...(onOpenFull === undefined
              ? {}
              : { onOpenFull: () => onOpenFull({ teamId, issueId: request.issueId }) })}
          />
        </div>
      )}
      {form === null ? null : (
        <NewIssueDialog
          {...host.newIssueForm({
            initialAssigneeMemberId:
              form.initialAssigneeMemberId === undefined
                ? host.data.memberId || null
                : form.initialAssigneeMemberId,
            onOpenChange: (open) => {
              if (!open) onClose();
            },
            onCreated: (issueId, asDraft) => onCreated?.(issueId, asDraft),
          })}
          open
        />
      )}
    </>
  );
}
