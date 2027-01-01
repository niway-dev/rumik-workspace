import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, type FocusEvent } from "react";
import { Button, NewIssueDialog } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { IssuePeek } from "./issue-peek";
import { UnavailablePeek } from "./unavailable-peek";
import {
  useIssueOverlayHost,
  type DraftState,
  type IssueOverlayHostOptions,
} from "./use-issue-overlay-host";

const styles = stylex.create({
  peekMotion: { display: "flex", flex: "1 1 0", minWidth: 0 },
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

export type IssueOverlayHost = ReturnType<typeof useIssueOverlayHost>;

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
  /** The issue to show in the peek, or null/absent when no peek is open. */
  peek?: IssuePeekRequest | null;
  /** The team whose New issue form is open, or null/absent. */
  newIssue?: IssueNewIssueRequest | null;
  /** Closes the open peek or form. */
  onClose(): void;
  /** Called when the form saved an issue (live or private draft). */
  onCreated?(issueId: string, asDraft: boolean): void;
  /** Opens the issue on its full team screen. */
  onOpenFull?(target: { teamId: string; issueId: string }): void;
  /** Where focus returns when a peek that held it closes (for example the row that opened it). */
  returnFocusTo?: IssueOverlayReturnTarget;
  /** The workspace's draft mode for edits made in the overlay. */
  draftState?: DraftState;
  onOpenTrash?: () => void;
  /** The web app's origin, for Copy link. */
  webUrl?: string;
};

function returnTargetOf(target: IssueOverlayReturnTarget | undefined): HTMLElement | null {
  if (target === null || target === undefined) return null;
  if (typeof target === "function") return target();
  if ("current" in target) return target.current;
  return target;
}

/**
 * The peek of one issue on any desktop screen, wired from its team's host. The team screen uses
 * the same `IssuePeekPanel` inside its layout.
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
  position?: { index: number; total: number } | null;
  onPrevious?(): void;
  onNext?(): void;
  onOpenIssue?(token: string): void;
  onOpenFull?(): void;
}) {
  const { peek } = host;
  if (!peek.shown) return null;
  const item = peek.item;
  return (
    <div {...stylex.props(styles.peekMotion, ...peek.presence.motion)}>
      {item === null && peek.id !== null && peek.leftDraft?.id === peek.id ? (
        <UnavailablePeek text={peek.leftDraft.text} onClose={onClose} />
      ) : null}
      {item === null ? null : (
        <IssuePeek
          key={item.id}
          workspaceId={host.workspace?.id ?? null}
          item={item}
          lease={host.chips.get(item.id) ?? null}
          statuses={peek.statuses}
          members={host.memberRows}
          labels={peek.labels}
          projects={peek.projects}
          sprints={peek.sprints}
          onChange={(patch) => host.change(item, patch)}
          onCopyBranch={() => void host.copyBranch(item, host.inPeek)}
          moveTargets={peek.moveTargets}
          onArchive={() => void host.removeIssue(item, "archive", host.setWriteError)}
          onDelete={() => void host.removeIssue(item, "delete", host.setWriteError)}
          onMove={(toTeamId) => void host.moveIssue(item, toTeamId, host.setWriteError)}
          autoStart={host.autoStart}
          onAutoStartChange={host.setAutoStart}
          notice={peek.notice}
          onClose={onClose}
          onDescriptionLeave={peek.onDescriptionLeave}
          error={peek.error}
          edited={peek.edited}
          draftMode={host.draftMode}
          position={position ?? null}
          {...(onPrevious === undefined ? {} : { onPrevious })}
          {...(onNext === undefined ? {} : { onNext })}
          subIssues={peek.children}
          {...(onOpenIssue === undefined ? {} : { onOpenIssue })}
          onCopyLink={
            peek.link === null ? undefined : () => void host.copyLink(peek.link, host.inPeek)
          }
          onCreateProject={host.workspace === null ? undefined : host.creatable.onCreateProject}
          onCreateLabel={host.workspace === null ? undefined : host.creatable.onCreateLabel}
          {...(onOpenFull === undefined ? {} : { onOpenFull })}
        />
      )}
    </div>
  );
}

/**
 * Issue overlays outside a team screen: the peek for `{ teamId, issueId }` and the New issue form
 * for `{ teamId }`. It registers no `new-issue` command; each screen does that itself.
 */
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
  draftState,
  onOpenTrash,
  webUrl,
  onPeekFocus,
  onPeekBlur,
}: IssueOverlaysProps & {
  teamId: string;
  onPeekFocus(): void;
  onPeekBlur(): void;
}) {
  const peekId = peek?.teamId === teamId ? (peek?.issueId ?? null) : null;
  const options: IssueOverlayHostOptions = {
    ...(draftState === undefined ? {} : { draftState }),
    peekId,
    onClosePeek: onClose,
    ...(onOpenTrash === undefined ? {} : { onOpenTrash }),
    ...(webUrl === undefined ? {} : { webUrl }),
  };
  const host = useIssueOverlayHost(teamId, options);
  useCleanFormError(host, newIssue);
  const onBoxBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Element) || event.currentTarget.contains(next)) return;
    if (!next.hasAttribute("data-peek-backdrop")) onPeekBlur();
  };
  const form = newIssue?.teamId === teamId ? newIssue : null;
  const request = peek?.teamId === teamId ? peek : null;

  if (host.warm === undefined) return null;
  if (host.warm === false) {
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
      {request !== null && host.peek.shown ? (
        <div onFocus={onPeekFocus} onBlur={onBoxBlur}>
          <IssuePeekPanel
            host={host}
            onClose={onClose}
            {...(onOpenFull === undefined
              ? {}
              : { onOpenFull: () => onOpenFull({ teamId, issueId: request.issueId }) })}
          />
        </div>
      ) : null}
      {form === null ? null : (
        <NewIssueDialog
          {...host.newIssueForm({
            initialAssigneeMemberId:
              form.initialAssigneeMemberId === undefined
                ? host.selfMemberId || null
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

function useCleanFormError(
  host: IssueOverlayHost,
  newIssue: IssueNewIssueRequest | null | undefined,
) {
  useEffect(() => {
    if (newIssue === null || newIssue === undefined) return;
    host.setNewIssueError(null);
    // Opening a request for a team starts a fresh form.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [newIssue?.teamId]);
}
