import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState, type FocusEvent } from "react";
import { Button, NewIssueDialog, useUiCopy } from "@rumik/web-ui";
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

export type IssueOverlayHost = ReturnType<typeof useIssueOverlayHost>;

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
  draftState?: DraftState;
  onOpenTrash?: () => void;
  webUrl?: string;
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
          workspaceSlug={host.workspaceSlug}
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
  useEffect(() => {
    if (props.peek == null && props.newIssue?.teamId !== lastPeekTeam) setLastPeekTeam(null);
  }, [props.peek, props.newIssue?.teamId, lastPeekTeam]);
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
          newIssue={sharedTeam ? props.newIssue : null}
          onPeekFocus={() => {
            peekHadFocus.current = true;
          }}
          onPeekBlur={() => {
            peekHadFocus.current = false;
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
  const copy = useUiCopy().issues.screen;
  const request = peek?.teamId === teamId ? peek : null;
  const requestId = request?.issueId ?? null;
  const [override, setOverride] = useState<{ requestId: string; id: string } | null>(null);
  useEffect(() => setOverride(null), [requestId]);
  const currentIssueId =
    requestId === null ? null : override?.requestId === requestId ? override.id : requestId;
  const options: IssueOverlayHostOptions = {
    ...(draftState === undefined ? {} : { draftState }),
    peekId: currentIssueId,
    onClosePeek,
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
  const peekVisible = request !== null && host.peek.shown;

  const closeUnavailable = request === null ? onCloseNewIssue : onClosePeek;
  if (host.warm === undefined) return null;
  if (host.warm === false && !peekVisible) {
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
      {peekVisible ? (
        <div {...stylex.props(styles.peekBox)} onFocus={onPeekFocus} onBlur={onBoxBlur}>
          <IssuePeekPanel
            host={host}
            onClose={onClosePeek}
            onOpenIssue={(token) => {
              const child = host.peek.children.find((entry) => entry.token === token);
              if (child !== undefined && requestId !== null) {
                setOverride({ requestId, id: child.id });
              }
            }}
            {...(onOpenFull === undefined || currentIssueId === null
              ? {}
              : { onOpenFull: () => onOpenFull({ teamId, issueId: currentIssueId }) })}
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

function useCleanFormError(
  host: IssueOverlayHost,
  newIssue: IssueNewIssueRequest | null | undefined,
) {
  useEffect(() => {
    if (newIssue === null || newIssue === undefined) return;
    host.setNewIssueError(null);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [newIssue?.teamId]);
}

const noop = () => {};
