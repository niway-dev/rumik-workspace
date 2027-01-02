import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState, type ComponentProps, type FocusEvent } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { isCopyBranchShortcut } from "@rumik/sync-react";
import {
  Button,
  NewIssueDialog,
  UNSYNCED_LABEL,
  currentOs,
  isDialogOpen,
  isOverlayOpen,
  isPlainEscape,
  matchesShortcut,
  useUiCopy,
} from "@rumik/web-ui";
import { PeekDrawer } from "./peek-drawer";
import {
  useIssueOverlayHost,
  type IssueOverlayHost,
  type WebIssueOverlayHostOptions,
} from "./use-issue-overlay-host";

const styles = stylex.create({
  peekBox: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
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
  onClosePeek(): void;
  onCloseNewIssue(): void;
  onCreated?(issueId: string, asDraft: boolean): void;
  onOpenFull?(target: { teamId: string; issueId: string }): void;
  returnFocusTo?: IssueOverlayReturnTarget;
  draftMode?: boolean;
  onOpenTrash?: () => void;
  issuePageUrl?: WebIssueOverlayHostOptions["issuePageUrl"];
  slug?: string;
  onOpenDoc?: WebIssueOverlayHostOptions["onOpenDoc"];
};

function returnTargetOf(target: IssueOverlayReturnTarget | undefined): HTMLElement | null {
  if (target === null || target === undefined) return null;
  if (typeof target === "function") return target();
  if ("current" in target) return target.current;
  return target;
}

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
  const sheet = host.peek.sheet;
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
      teamKey: host.team.key,
      ...(host.slug === undefined ? {} : { slug: host.slug }),
      ...(host.onOpenDoc === undefined ? {} : { onOpenDoc: host.onOpenDoc }),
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

/** See docs/features/issues.md (issue overlays outside a team screen). */
export function IssueOverlays(props: IssueOverlaysProps) {
  const peekIssueId = props.peek?.issueId ?? null;
  const lastPeekId = useRef<string | null>(null);
  const peekHadFocus = useRef(false);
  const returnTo = useRef(props.returnFocusTo);
  returnTo.current = props.returnFocusTo;

  useEffect(() => {
    if (peekIssueId !== null) {
      lastPeekId.current = peekIssueId;
      return;
    }
    const closed = lastPeekId.current;
    lastPeekId.current = null;
    if (closed === null || !peekHadFocus.current) return;
    peekHadFocus.current = false;
    returnTargetOf(returnTo.current)?.focus();
  }, [peekIssueId]);

  const [lastPeekTeam, setLastPeekTeam] = useState<string | null>(() => props.peek?.teamId ?? null);
  useEffect(() => {
    if (props.peek !== null && props.peek !== undefined) {
      setLastPeekTeam(props.peek.teamId);
    }
  }, [props.peek?.teamId]);
  const peekTeamId = props.peek?.teamId ?? lastPeekTeam ?? undefined;
  const newIssueTeamId = props.newIssue?.teamId;
  const sharedTeam = peekTeamId !== undefined && newIssueTeamId === peekTeamId;
  return (
    <>
      {peekTeamId === undefined ? null : (
        <IssueOverlaysInner
          key={`peek:${peekTeamId}`}
          {...props}
          teamId={peekTeamId}
          peek={props.peek?.teamId === peekTeamId ? props.peek : null}
          newIssue={sharedTeam ? props.newIssue : null}
          handlesPeekKeys
          onPeekFocus={() => {
            peekHadFocus.current = true;
          }}
          onPeekBlur={() => {
            peekHadFocus.current = false;
          }}
          onPeekExited={() => {
            if (props.newIssue?.teamId !== peekTeamId) setLastPeekTeam(null);
          }}
        />
      )}
      {newIssueTeamId === undefined || sharedTeam ? null : (
        <IssueOverlaysInner
          key={`form:${newIssueTeamId}`}
          {...props}
          teamId={newIssueTeamId}
          peek={null}
          newIssue={props.newIssue}
          handlesPeekKeys={false}
          onPeekFocus={noop}
          onPeekBlur={noop}
        />
      )}
    </>
  );
}

function IssueOverlaysInner({
  teamId,
  peek,
  newIssue,
  onClosePeek,
  onCloseNewIssue,
  onCreated,
  onOpenFull,
  draftMode,
  onOpenTrash,
  issuePageUrl,
  slug,
  onOpenDoc,
  handlesPeekKeys,
  onPeekFocus,
  onPeekBlur,
  onPeekExited,
}: IssueOverlaysProps & {
  teamId: string;
  handlesPeekKeys: boolean;
  onPeekFocus(): void;
  onPeekBlur(): void;
  onPeekExited?(): void;
}) {
  const copy = useUiCopy().issues.screen;
  const request = peek?.teamId === teamId ? peek : null;
  const requestToken = request?.issueId ?? null;
  const [override, setOverride] = useState<{ requestToken: string; token: string } | null>(null);
  useEffect(() => setOverride(null), [requestToken]);
  const activeToken =
    requestToken === null
      ? undefined
      : override?.requestToken === requestToken
        ? override.token
        : requestToken;
  const options: WebIssueOverlayHostOptions = {
    peek: activeToken,
    onClosePeek,
    ...(onOpenTrash === undefined ? {} : { onOpenTrash }),
    ...(issuePageUrl === undefined ? {} : { issuePageUrl }),
    ...(slug === undefined ? {} : { slug }),
    ...(onOpenDoc === undefined ? {} : { onOpenDoc }),
    ...(draftMode === undefined ? {} : { initialDraftMode: draftMode }),
  };
  const host = useIssueOverlayHost(teamId, options);
  useEffect(() => {
    if (draftMode !== undefined) host.setDraftMode(draftMode);
  }, [draftMode, host.setDraftMode]);
  const keysRef = useRef({
    open: host.peek.open,
    issue: host.peek.issue,
    copyBranch: host.copyBranch,
    onClosePeek,
  });
  keysRef.current = {
    open: host.peek.open,
    issue: host.peek.issue,
    copyBranch: host.copyBranch,
    onClosePeek,
  };
  useEffect(() => {
    if (!handlesPeekKeys) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isCopyBranchShortcut(event)) {
        const state = keysRef.current;
        if (!state.open || isDialogOpen(document)) return;
        if (state.issue?.key == null) return;
        event.preventDefault();
        void state.copyBranch(state.issue);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const closeKey =
        isPlainEscape(event) && matchesShortcut("close", event, { app: "web", os: currentOs() });
      if (!closeKey || !keysRef.current.open) return;
      if (isOverlayOpen(document) || isDialogOpen(document)) return;
      keysRef.current.onClosePeek();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [handlesPeekKeys]);
  const form = newIssue?.teamId === teamId ? newIssue : null;
  const onBoxBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Element) || event.currentTarget.contains(next)) return;
    if (!next.hasAttribute("data-peek-backdrop")) onPeekBlur();
  };
  const lastRequestRef = useRef<IssuePeekRequest | null>(null);
  if (request !== null) lastRequestRef.current = request;
  const shownRequest = request ?? lastRequestRef.current;
  const currentIssueToken =
    activeToken ??
    (shownRequest === null
      ? null
      : override?.requestToken === shownRequest.issueId
        ? override.token
        : shownRequest.issueId);
  const peekMounted = request !== null || host.peek.sheet.mounted;
  useEffect(() => {
    if (request === null && !host.peek.sheet.mounted) onPeekExited?.();
  }, [request, host.peek.sheet.mounted, onPeekExited]);

  const closeUnavailable = request === null ? onCloseNewIssue : onClosePeek;
  if (host.warmScope === undefined) return null;
  if (host.warmScope === false) {
    return (
      <div {...stylex.props(styles.unavailable)} role="alert">
        <header {...stylex.props(styles.unavailableHead)}>
          <Button variant="ghost" size="icon-sm" aria-label={copy.close} onClick={closeUnavailable}>
            ×
          </Button>
        </header>
        <div {...stylex.props(styles.unavailableBody)}>
          <p {...stylex.props(styles.unavailableText)}>{copy.notAvailableHere}</p>
          {onOpenFull === undefined || request === null ? null : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenFull({ teamId, issueId: request.issueId })}
            >
              {copy.openInTeam}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {!peekMounted ? null : (
        <div {...stylex.props(styles.peekBox)} onFocus={onPeekFocus} onBlur={onBoxBlur}>
          <IssuePeekPanel
            host={host}
            onClose={onClosePeek}
            position={null}
            onOpenIssue={(token) => {
              if (requestToken !== null) setOverride({ requestToken, token });
            }}
            {...(onOpenFull === undefined || currentIssueToken === null
              ? {}
              : { onOpenFull: () => onOpenFull({ teamId, issueId: currentIssueToken }) })}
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
              if (!open) onCloseNewIssue();
            },
            onCreated: (issueId, asDraft) => onCreated?.(issueId, asDraft),
          })}
          open
        />
      )}
    </>
  );
}

const noop = () => {};
