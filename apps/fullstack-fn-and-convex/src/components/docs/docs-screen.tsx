import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useConvex, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { extractOutline } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  DocsPageEditor,
  currentOs,
  shortcutKeysLabel,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DocOutlineEntry,
  Button,
  DocDeleteDialog,
  DocDraftBanner,
  toastRemoved,
  toastUndoFailed,
  type DocSplitControl,
  DocSplitDialog,
  DocInspectorDrawer,
  DocTimelinePanel,
  DocPropertiesStrip,
  DocSharePopover,
  DocsLanding,
  DocTitleField,
  DocsScreenLayout,
  docsBreadcrumb,
  docStatusLabel,
  buildDocScopeOptions,
  docScopeMove,
  locateDoc,
  KnowledgeBankTable,
  DocMergeView,
  OrphanedDocDrafts,
  UnpublishedNoAccessBanner,
  buildDocumentLinkInput,
  buildKnowledgeBankRows,
  docScopeLabel,
  type TagFilter,
  consumeNewDocFocus,
  describeDocAudience,
  docsInScopes,
  tagFilterLabel,
  useDocsEditorMenus,
  useDocumentLinks,
  DocsTourDone,
  DocsTourStrip,
  useDocsTourStart,
  useForgetGoneDocsTour,
  useCommandRegistry,
  useOptimisticStatus,
  useOptimisticTags,
} from "@rumik/web-ui";
import { I18nProvider, messages, useDocTimelineCopy } from "@rumik/i18n";
import { detectLocaleWeb, persistLocaleWeb } from "@rumik/i18n/web";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import {
  audienceCopy,
  buildLinkedIssues,
  buildTeamsByMember,
  createConvexDocCollabApi,
  isOtActive,
  replicaDocView,
  resolveLiveDoc,
  resolveNewDocSection,
  useDocCollab,
  useDocPrivateDraft,
  usePrivateDraftEditor,
  editModeRefusal,
  editorBodyOf,
  type DocPrivateDraft,
  useDocSearch,
  useDocDelete,
  useDocSplit,
  usePublishUndo,
  type PublishUndoDoc,
  useDocAudience,
  useDocOwnerNames,
  useDocUnpublishedBanner,
  useDocsExplorer,
  useLoadedBodies,
  useMinuteNow,
  useOfflineDraft,
  useOfflineDraftActions,
  useOrphanedDrafts,
  useReplicaRows,
  useSettledOnline,
  useDocTimeline,
  useSoloMovePlanner,
  useSyncEngine,
} from "@rumik/sync-react";

import { useDocRowMenus } from "@/components/docs/use-doc-row-menus";
import { useDocsActions } from "@/components/docs/use-docs-actions";
import { useDocImageUpload, useDocImageUrls } from "@/hooks/use-doc-images";
import { errorData, errorMessage } from "@/lib/convex-errors";
import type { DocsSearch } from "@/lib/docs/docs-nav";
import { useOnline } from "@/lib/docs/use-online";
import { useDocsNavigate } from "@/lib/docs/use-docs-navigate";
import { useLinkedIssues } from "@/lib/docs/use-linked-issues";

const styles = stylex.create({
  split: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  main: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    overflowY: "auto",
    // The block controls hang in the 68px before the column: this scroller clips what leaves its
    // padding box, so the start padding keeps them whole at every width (and in read-only, where
    // they are not drawn, the page does not move).
    padding: "20px 32px 20px 68px",
  },
  // One measure for the title, the properties and the page: 78 characters of 16px body text.
  canvas: { fontSize: "16px", margin: "0 auto", maxWidth: "78ch" },
  note: { color: v5.ink3, fontSize: typeScale.ui, margin: "8px 0" },
  tagFilter: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
    marginBottom: "10px",
  },
  tagFilterClear: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textDecorationLine: "underline",
  },
});

/** Blocks <-> Markdown for the conflict view: the editor's own dialect. */
const MERGE_CODEC = { toMarkdown: blocksToMarkdown, toBlocks: markdownToBlocks };

type Props = {
  slug: string;
  workspaceId: string;
  /** Present in a team's Docs; Workspace Docs lists every joined team. */
  teamKey?: string;
  teamId?: string;
  search: DocsSearch;
};

/** The Docs workspace page: header, then the Editor or the Knowledge bank table. */
export function DocsScreen(props: Props) {
  const [initialLocale] = useState(detectLocaleWeb);
  return (
    <I18nProvider
      initialLocale={initialLocale}
      messagesByLocale={messages}
      onLocaleChange={persistLocaleWeb}
    >
      <DocsScreenBody {...props} />
    </I18nProvider>
  );
}

function DocsScreenBody({ slug, workspaceId, teamKey, teamId, search }: Props) {
  const goDocs = useDocsNavigate(slug, teamKey);
  const explorer = useDocsExplorer(teamId === undefined ? {} : { teamId });
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 960,
  );
  const [sharingFor, setSharingFor] = useState<string | null>(null);
  // A click on `#tag` in a doc: the Knowledge bank then lists the readable docs that carry it.
  const [tagFilter, setTagFilter] = useState<TagFilter | null>(null);

  const docQuery = useQuery(
    convexQuery(
      api.docs.getDoc,
      search.doc === undefined ? "skip" : { workspaceId, docId: search.doc },
    ),
  );
  const isOnline = useOnline();
  // Offline, a doc that was never opened has no live answer: the warm replica still lists it, and
  // a doc with an offline draft can be edited from it (the draft proves the member could write).
  const replicaDocId = search.doc ?? "";
  const replicaDoc =
    explorer.state === "ready"
      ? explorer.docs.find((entry) => entry.id === replicaDocId)
      : undefined;
  const replicaDraft = useOfflineDraft(replicaDocId);
  const doc =
    search.doc === undefined
      ? undefined
      : resolveLiveDoc(docQuery.data, () =>
          isOnline || replicaDoc === undefined
            ? undefined
            : (replicaDocView(replicaDoc, replicaDraft != null) as unknown as DocViewData),
        );

  useForgetGoneDocsTour({
    workspaceId,
    explorer,
    docId: search.doc,
    gone: docQuery.data === null || doc?.archivedAt !== undefined,
  });

  // Both are keyed by what the editor shows: another doc, or the same doc after a publish (a new
  // scope and body revision), starts from a fresh revision and a closed Share panel.
  const editorKey = doc ? `${doc.id}|${doc.scopeKey}` : null;
  // Like the Share panel, the timeline belongs to the document it was opened on.
  const [timelineFor, setTimelineFor] = useState<string | null>(null);
  const timelineOpen = editorKey !== null && search.tab === "editor" && timelineFor === editorKey;
  const timelineTitle = useDocTimelineCopy().copy.title;
  // The editor writes its typed text into the draft before the reconnect merge starts.
  const editorHandle = useRef<DescriptionEditorHandle>(null);
  const online = useSettledOnline(isOnline, editorHandle);
  const convex = useConvex();
  // Bumped when a reconnect merge saved the doc: the editor reloads the merged body.
  const [mergeEpoch, setMergeEpoch] = useState(0);
  const [revState, setRevState] = useState<{ key: string; rev: number } | null>(null);
  const rev = editorKey !== null && revState?.key === editorKey ? revState.rev : null;
  const onRev = useCallback(
    (next: number) => setRevState({ key: editorKey ?? "", rev: next }),
    [editorKey],
  );
  // What the editor reports of its live session, for the header's mode pill.
  const [liveState, setLiveState] = useState<{
    key: string;
    active: boolean;
    sessions: number;
  } | null>(null);
  const onLive = useCallback(
    (next: { active: boolean; sessions: number }) =>
      setLiveState((current) =>
        current?.key === (editorKey ?? "") &&
        current.active === next.active &&
        current.sessions === next.sessions
          ? current
          : { key: editorKey ?? "", ...next },
      ),
    [editorKey],
  );
  const live = editorKey !== null && liveState?.key === editorKey ? liveState : null;
  const openDocId = search.doc ?? null;
  const publishedBody = useQuery(
    convexQuery(
      api.bodies.getBody,
      doc ? { workspaceId, rootKind: "doc" as const, rootId: doc.id } : "skip",
    ),
  );
  const publishedRev = (publishedBody.data as { rev: number } | null | undefined)?.rev;
  const privateDraft = useDocPrivateDraft({
    client: convex,
    workspaceId,
    doc: doc ?? null,
    online,
    ...(publishedRev === undefined ? {} : { publishedRev }),
    editor: editorHandle,
    onNotify: (message) => toast(message),
  });
  const setDocEditMode = useMutation(api.docs.setDocEditMode);
  const {
    merge,
    review,
    showConflicts,
    setConflictsOpen,
    discardTokenRef,
    onDiscardMergeView,
    banner: draftBannerProps,
    noAccessBanner,
  } = useDocUnpublishedBanner({
    client: convex,
    workspaceId,
    docId: openDocId,
    doc,
    replicaDraft,
    online,
    inEditorTab: search.tab === "editor",
    codec: MERGE_CODEC,
    onPublished: (next, source) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      toast.success(
        source === "draft"
          ? "Your offline edits were merged and published"
          : "Your draft was published",
      );
    },
    onMergeEpoch: () => setMergeEpoch((epoch) => epoch + 1),
    privateDraft,
    ...(publishedRev === undefined ? {} : { publishedRev }),
  });
  const split = useDocSplit({
    client: convex,
    workspaceId,
    doc: doc ?? null,
    online,
    memberId: explorer.state === "ready" ? explorer.memberId : undefined,
    editor: editorHandle,
    flushDevice: privateDraft.flushDevice,
    onSplit: ({ rev: next, count }) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      toast.success(`Split into ${count} documents`);
    },
  });
  const mergeFiles = useDocImageUrls(
    workspaceId,
    doc?.id ?? "",
    !online || doc === undefined || doc === null || !showConflicts,
  );
  // A doc in the Trash is still answered by the server: the screen says where it went.
  const trashed = doc?.deletedAt !== undefined;
  // What the header offers its actions on.
  const headerDoc = trashed ? undefined : doc;
  const navigate = useNavigate();
  const openTrash = () => void navigate({ to: "/w/$slug/trash", params: { slug } });
  // The doc this screen shows right now: a delete that ends after it moved on navigates nowhere.
  const shownDocId = useRef<string | null>(null);
  useEffect(() => {
    shownDocId.current = openDocId;
    return () => {
      shownDocId.current = null;
    };
  }, [openDocId]);
  const docDelete = useDocDelete({
    client: convex,
    workspaceId,
    doc: search.tab === "editor" ? (headerDoc ?? null) : null,
    online,
    describeError: errorMessage,
    onDeleted: ({ docId, title, undo }) => {
      if (shownDocId.current === docId) void goDocs({ tab: "editor" });
      toastRemoved({
        message: `“${title}” moved to Trash`,
        onUndo: undo,
        onOpenTrash: openTrash,
      });
    },
    onFailed: (message) => toast.error(message),
    onUndoFailed: (message) => toastUndoFailed({ message, onOpenTrash: openTrash }),
  });
  const undoDoc =
    headerDoc != null && !headerDoc.scopeKey.startsWith("user:") && search.tab === "editor"
      ? headerDoc
      : null;
  const undoAvailable = useQuery(
    convexQuery(
      api.docs.getPublishUndo,
      undoDoc === null ? "skip" : { workspaceId, docId: undoDoc.id },
    ),
  );
  const publishUndo = usePublishUndo({
    client: convex,
    workspaceId,
    doc: undoDoc,
    available: undoAvailable.data,
    online,
    editor: editorHandle,
    flushDevice: privateDraft.flushDevice,
    describeError: errorMessage,
    onUndone: ({ title }) =>
      toast.success(
        `“${title || "Untitled"}” is back in your private drafts. Anyone who opened it has already seen it.`,
      ),
    onFailed: (message) => toast.error(message),
  });
  const canShare =
    search.tab === "editor" &&
    headerDoc !== undefined &&
    headerDoc !== null &&
    headerDoc.scopeKey.startsWith("team:") &&
    headerDoc.access === "write";
  const sharing = editorKey !== null && sharingFor === editorKey;
  const crumb = docsBreadcrumb({
    root: teamKey ?? "Workspace",
    tab: search.tab,
    doc: doc && explorer.state === "ready" ? locateDoc(explorer.sections, doc.id) : null,
    ...(doc ? { openDocLabel: doc.title || "Untitled" } : {}),
  });

  return (
    <DocsScreenLayout
      header={{
        breadcrumb: crumb,
        tab: showConflicts ? "conflicts" : search.tab,
        conflictCount: merge.conflictCount,
        ...(merge.source === "proposal" && review !== null
          ? { conflictsLabel: review.tabLabel }
          : {}),
        onTabChange: (tab) => {
          if (tab === "conflicts") {
            setConflictsOpen(true);
            // The tab opens over the editor: from the table, go back to it first.
            if (search.tab !== "editor") void goDocs({ doc: search.doc, tab: "editor" });
            return;
          }
          setConflictsOpen(false);
          void goDocs({ doc: search.doc, tab });
        },
        ...(headerDoc && headerDoc.scopeKey.startsWith("user:") ? { privateDraft: true } : {}),
        ...(search.tab === "editor" && headerDoc && !headerDoc.scopeKey.startsWith("user:")
          ? {
              draftStatus: privateDraft.status,
              editMode: {
                mode: headerDoc.editMode === "publish" ? ("publish" as const) : ("live" as const),
                onChange: (mode: "live" | "publish") =>
                  void setDocEditMode({
                    workspaceId,
                    operationId: newLogicalId(),
                    docId: headerDoc.id,
                    mode,
                  }).catch((error: unknown) => toast.error(errorMessage(error))),
                ...editModeRefusal(headerDoc, online),
              },
            }
          : {}),
        ...(search.tab === "editor" && headerDoc
          ? {
              revision: rev ?? 0,
              sync: {
                label:
                  live?.active === true
                    ? `HOT · Convex OT${live.sessions > 1 ? ` · ${live.sessions} editing` : ""}`
                    : online
                      ? "Online"
                      : "Offline",
                live: live?.active === true,
              },
            }
          : {}),
        ...(search.tab === "editor" && headerDoc ? { split: split.action } : {}),
        ...(publishUndo.action === undefined ? {} : { undoPublish: publishUndo.action }),
        ...(docDelete.action === undefined ? {} : { remove: docDelete.action }),
        ...(canShare ? { onShare: () => setSharingFor(sharing ? null : editorKey) } : {}),
        ...(search.tab === "editor" && headerDoc
          ? {
              timeline: {
                label: timelineTitle,
                open: timelineOpen,
                onToggle: () => setTimelineFor(timelineOpen ? null : editorKey),
              },
            }
          : {}),
        // The timeline takes the inspector's place: asking for the inspector closes it.
        inspectorOpen: inspectorOpen && !timelineOpen,
        onToggleInspector: () => {
          setInspectorOpen((open) => timelineOpen || !open);
          setTimelineFor(null);
        },
        sharePanel:
          doc && canShare && sharing ? (
            <ShareHost
              workspaceId={workspaceId}
              docId={doc.id}
              sourceScopeKey={doc.scopeKey}
              teamNames={explorer.state === "ready" ? explorer.teamNames : {}}
              onClose={() => setSharingFor(null)}
            />
          ) : null,
      }}
      banner={
        <>
          <UnpublishedNoAccessBanner {...noAccessBanner} />
          <OrphanedDrafts />
        </>
      }
      overlays={
        <>
          <DocSplitDialog {...split.dialog} />
          <DocDeleteDialog {...docDelete.confirm} />
        </>
      }
    >
      {showConflicts && review !== null ? (
        <DocMergeView
          title={doc?.title || undefined}
          hunks={merge.hunks}
          resolutions={merge.resolutions}
          errors={merge.errors}
          onResolve={merge.resolve}
          onClearResolution={merge.clearResolution}
          attachments={{
            urls: mergeFiles?.urls,
            files: mergeFiles?.files,
            offline: !online,
            loading: online && mergeFiles === undefined,
          }}
          publishing={merge.publishing}
          publishError={merge.publishError}
          onPublish={() => void merge.publish()}
          labels={review}
          onClose={() => setConflictsOpen(false)}
          onDiscardDraft={onDiscardMergeView}
        />
      ) : search.tab === "table" ? (
        <TableHost
          slug={slug}
          workspaceId={workspaceId}
          {...(teamKey === undefined ? {} : { teamKey })}
          explorer={explorer}
          tagFilter={tagFilter}
          onClearTagFilter={() => setTagFilter(null)}
          onOpen={(docId) => void goDocs({ doc: docId, tab: "editor" })}
        />
      ) : search.doc === undefined ? (
        <Landing
          workspaceId={workspaceId}
          explorer={explorer}
          {...(teamKey === undefined ? {} : { teamKey })}
          {...(teamId === undefined ? {} : { teamId })}
          offline={!isOnline}
          onOpen={(docId) => void goDocs({ doc: docId, tab: "editor" })}
          onOpenTable={() => void goDocs({ tab: "table" })}
        />
      ) : doc === undefined ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          Loading…
        </p>
      ) : doc === null ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          Doc not found, or you cannot read it.
        </p>
      ) : trashed ? (
        <div style={{ padding: "20px 32px" }}>
          {/* Text typed offline is still on this device: keep the way to it. */}
          {draftBannerProps === null ? null : <DocDraftBanner {...draftBannerProps} />}
          <p {...stylex.props(styles.note)}>
            This doc was moved to Trash. Someone who can edit it can restore it from Trash.
          </p>
          <Button variant="outline" size="sm" onClick={openTrash}>
            Open Trash
          </Button>
        </div>
      ) : (
        <DocEditor
          key={`${editorKey}|${mergeEpoch}|${privateDraft.epoch}`}
          slug={slug}
          workspaceId={workspaceId}
          doc={doc}
          liveServerDoc={doc === docQuery.data && !docQuery.isError}
          explorer={explorer}
          onOpenDoc={(docId) => void goDocs({ doc: docId, tab: "editor" })}
          onTagFilter={(filter) => {
            setTagFilter(filter);
            void goDocs({ doc: search.doc, tab: "table" });
          }}
          inspectorOpen={inspectorOpen}
          timelineOpen={timelineOpen}
          onCloseTimeline={() => setTimelineFor(null)}
          online={online}
          rev={rev}
          onRev={onRev}
          onLive={onLive}
          handleRef={editorHandle}
          discardTokenRef={discardTokenRef}
          privateDraft={privateDraft}
          mergePending={merge.hasDraft && online && !privateDraft.active}
          hasOfflineDraft={merge.hasDraft && !privateDraft.active}
          split={split.action}
          onPublished={(published, destination) =>
            toastRemoved({
              message: `Published to ${destination}`,
              onUndo: () => publishUndo.undo(published),
            })
          }
          unpublishedBanner={
            draftBannerProps === null ? null : <DocDraftBanner {...draftBannerProps} />
          }
        />
      )}
    </DocsScreenLayout>
  );
}

/** The view with no doc open. Its actions are commands the Docs panel beside the screen runs. */
function Landing({
  teamKey,
  teamId,
  workspaceId,
  ...props
}: {
  workspaceId: string;
  explorer: ReturnType<typeof useDocsExplorer>;
  teamKey?: string;
  teamId?: string;
  offline: boolean;
  onOpen(docId: string): void;
  onOpenTable(): void;
}) {
  const registry = useCommandRegistry();
  const os = currentOs();
  const memberNames = useDocOwnerNames(props.explorer);
  const now = useMinuteNow();
  const actions = useDocsActions(workspaceId);
  const { engine } = useSyncEngine();
  const tour = useDocsTourStart({
    workspaceId,
    memberId: props.explorer.state === "ready" ? props.explorer.memberId : undefined,
    create: actions.importDoc,
    sync: () => engine.syncOnce(),
    open: props.onOpen,
    message: errorMessage,
  });
  const createTarget = resolveNewDocSection(props.explorer, {
    ...(teamId === undefined ? {} : { teamId }),
    ...(teamKey === undefined ? {} : { teamKey }),
  });
  return (
    <DocsLanding
      {...props}
      now={now}
      {...(createTarget === undefined ? {} : { createTarget })}
      {...(memberNames === undefined ? {} : { memberNames })}
      {...(tour === undefined ? {} : { tour })}
      onNewDoc={() => void registry?.request("new-doc", { wait: false })}
      onImport={() => void registry?.request("import-doc", { wait: false })}
      onSearch={() => void registry?.request("open-command-menu", { wait: false })}
      newMenuKeys={shortcutKeysLabel("newMenu", "web", os)}
      commandMenuKeys={shortcutKeysLabel("commandMenu", "web", os)}
    />
  );
}

/** Offline edits of docs the member lost access to: exported or discarded by hand. */
function OrphanedDrafts() {
  const orphans = useOrphanedDrafts();
  const actions = useOfflineDraftActions();
  return <OrphanedDocDrafts drafts={orphans} onDiscard={(docId) => void actions.discard(docId)} />;
}

type DocViewData = NonNullable<FunctionReturnType<typeof api.docs.getDoc>>;

function ShareHost(props: {
  workspaceId: string;
  docId: string;
  sourceScopeKey: string;
  teamNames: Record<string, string>;
  onClose(): void;
}) {
  const { workspaceId, docId, sourceScopeKey } = props;
  const actions = useDocsActions(workspaceId);
  const online = useOnline();
  const grants = useQuery(convexQuery(api.docGrants.listDocGrants, { workspaceId, docId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sourceTeamId = sourceScopeKey.slice("team:".length);
  const active = (grants.data ?? []).filter((grant) => grant.archivedAt === undefined);
  // The sharing list is only known online and once it has loaded; the scope part needs no server.
  const audience = useDocAudience(
    { scopeKey: sourceScopeKey },
    { grants: online && grants.data !== undefined ? active : undefined },
  );
  const audienceLine = audienceCopy(audience, { online, describe: describeDocAudience });
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DocSharePopover
      open
      onClose={props.onClose}
      busy={busy}
      error={error}
      unavailableReason={online ? undefined : "Sharing needs a connection."}
      audience={audienceLine}
      grants={active.map((grant) => ({
        id: grant.id,
        teamId: grant.granteeTeamId,
        teamName: props.teamNames[grant.granteeTeamId] ?? "Team",
        role: grant.role,
      }))}
      candidates={(teams.data ?? [])
        .filter(
          (team) =>
            team.teamId !== sourceTeamId &&
            !active.some((grant) => grant.granteeTeamId === team.teamId),
        )
        .map((team) => ({ id: team.teamId, name: team.name }))}
      onGrant={({ teamId, role }) =>
        void run(() => actions.grant({ docId, granteeTeamId: teamId, role }))
      }
      onRevoke={(grantId) => {
        const grant = active.find((entry) => entry.id === grantId);
        if (grant !== undefined) {
          void run(() => actions.revoke({ docId, granteeTeamId: grant.granteeTeamId }));
        }
      }}
    />
  );
}

function TableHost({
  slug,
  workspaceId,
  teamKey,
  explorer,
  tagFilter,
  onClearTagFilter,
  onOpen,
}: {
  slug: string;
  workspaceId: string;
  teamKey?: string;
  explorer: ReturnType<typeof useDocsExplorer>;
  /** Show only the readable docs that carry this tag (manual, or typed in the clicked doc). */
  tagFilter: TagFilter | null;
  onClearTagFilter(): void;
  onOpen(docId: string): void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const { hits } = useDocSearch(query);
  const members = useReplicaRows("members");
  const rowMenus = useDocRowMenus({ slug, workspaceId, teamKey, explorer });
  const rows = useMemo(
    () => buildKnowledgeBankRows({ explorer, members, hits, query, status, tagFilter }),
    [explorer, hits, members, query, status, tagFilter],
  );
  return (
    <div {...stylex.props(styles.main)}>
      {tagFilter === null ? null : (
        <p {...stylex.props(styles.tagFilter)} role="status">
          <span>
            Docs tagged <strong>{tagFilterLabel(tagFilter)}</strong>
          </span>
          <button type="button" onClick={onClearTagFilter} {...stylex.props(styles.tagFilterClear)}>
            Clear filter
          </button>
        </p>
      )}
      <KnowledgeBankTable
        rows={rows}
        query={query}
        onQueryChange={setQuery}
        statusFilter={status}
        onStatusFilterChange={setStatus}
        onOpen={onOpen}
        rowActions={rowMenus.rowActions}
        sections={explorer.state === "ready" ? explorer.sections : []}
      />
      {rowMenus.dialog}
    </div>
  );
}

function DocEditor({
  slug,
  workspaceId,
  doc,
  liveServerDoc,
  explorer,
  onOpenDoc,
  onTagFilter,
  inspectorOpen,
  timelineOpen,
  onCloseTimeline,
  online,
  rev,
  onRev,
  onLive,
  handleRef,
  discardTokenRef,
  privateDraft,
  mergePending,
  hasOfflineDraft,
  unpublishedBanner,
  split,
  onPublished,
}: {
  slug: string;
  workspaceId: string;
  doc: DocViewData;
  /**
   * `doc` is the server's current live answer, not a replica copy made while offline. Only then is
   * its `otSession` an answer: the solo block-move gate never opens on a guess.
   */
  liveServerDoc: boolean;
  explorer: ReturnType<typeof useDocsExplorer>;
  /** Opens a doc in this Docs workspace (a link target, or the recovery link of a failed link). */
  onOpenDoc(docId: string): void;
  /** A writer clicked `#tag`: show the readable docs that carry it. */
  onTagFilter(filter: TagFilter): void;
  inspectorOpen: boolean;
  /** The timeline is shown in the inspector's place. */
  timelineOpen: boolean;
  onCloseTimeline(): void;
  /** Online once the typed text was written into the draft: `useSettledOnline` of the screen. */
  online: boolean;
  rev: number | null;
  onRev(rev: number): void;
  /** The live session as the header shows it. */
  onLive(status: { active: boolean; sessions: number }): void;
  /** The editor's handle, shared with the screen so it can flush before a merge. */
  handleRef: RefObject<DescriptionEditorHandle | null>;
  discardTokenRef: RefObject<number>;
  /** While `active`, the editor writes to the member's private draft, never to the body. */
  privateDraft: DocPrivateDraft;
  /** Online with an offline draft not merged yet: the editor waits for the merge. */
  mergePending: boolean;
  hasOfflineDraft: boolean;
  unpublishedBanner?: ReactNode;
  split: DocSplitControl;
  onPublished(doc: PublishUndoDoc, destination: string): void;
}) {
  const navigate = useNavigate();
  const actions = useDocsActions(workspaceId);
  const saveBody = useMutation(api.bodies.saveBody);
  const convexClient = useConvex();
  const body = useQuery(
    convexQuery(api.bodies.getBody, { workspaceId, rootKind: "doc", rootId: doc.id }),
  );
  const issues = useLinkedIssues(doc.id);
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const members = useReplicaRows("members");
  const teamMembers = useReplicaRows("teamMembers");
  const [title, setTitle] = useState(doc.title);
  const [lastTitle, setLastTitle] = useState(doc.title);
  if (doc.title !== lastTitle) {
    setLastTitle(doc.title);
    setTitle(doc.title);
  }
  // A doc just created from New doc opens with the caret in its (empty) title.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const docId = doc.id;
  useEffect(() => {
    if (consumeNewDocFocus(docId)) titleRef.current?.focus();
  }, [docId]);

  const draft = useOfflineDraft(doc.id);
  const draftActions = useOfflineDraftActions();
  const mountDiscardToken = useRef(discardTokenRef.current);
  const serverBody = body.data as { rev: number; content: unknown } | null | undefined;
  const loadedBodies = useLoadedBodies(serverBody);
  // Offline edits stay on screen until a reconnect merge publishes them.
  // While the draft is still being read (`undefined`) nothing loads: the editor takes its first
  // body once, and the server's copy would hide the offline text that is about to arrive.
  const isPrivate = privateDraft.active;
  const bodyData = editorBodyOf(draft, privateDraft, serverBody);
  const loadedRev = bodyData === undefined ? undefined : (bodyData?.rev ?? 0);
  useEffect(() => {
    if (loadedRev !== undefined && rev === null) onRev(loadedRev);
  }, [loadedRev, rev, onRev]);

  // Title, properties and Publish are live mutations: offline they are read-only like the body.
  // Cross-team `edit` grants can edit the body (including links and solo moves), not metadata.
  const canWrite = doc.access === "write" && online;
  const canEditBodyOnline = (doc.access === "write" || doc.access === "edit") && online;
  const handle = handleRef;
  // Offline editing needs a body that was loaded online: its text is the merge base.
  const offlineEditable = !online && doc.access === "write" && bodyData !== undefined;
  const readOnlyBody =
    doc.access === "view" ||
    (!online && !offlineEditable) ||
    (online && mergePending) ||
    !privateDraft.ready ||
    privateDraft.publishing;
  // Images are a live call (an upload, a signed URL): offline the page says so and shows alt text.
  const uploadImage = useDocImageUpload(workspaceId);
  const resolvedFiles = useDocImageUrls(workspaceId, doc.id, !online);
  const images = useMemo(
    () => ({
      unavailable: online ? null : "You're offline. Images need a connection.",
      upload: (file: File, onProgress?: (fraction: number) => void) =>
        uploadImage(file, docId, onProgress),
      urls: resolvedFiles?.urls,
      files: resolvedFiles?.files,
      offline: !online,
      notify: (message: string) => toast.error(message),
    }),
    [online, uploadImage, docId, resolvedFiles],
  );
  // Live collaboration (Layer 7.4): presence, and OT once a second editor is here. Only for a doc
  // this member can edit, while online and with no offline draft waiting for its merge.
  const [port, setPort] = useState<DescriptionEditorPort | null>(null);
  const timelineText = useDocTimelineCopy();
  const timeline = useDocTimeline({
    client: convexClient,
    workspaceId,
    docId: doc.id,
    online,
    open: timelineOpen,
    editor: () => handle.current,
  });
  const memberNames = useMemo(
    () => new Map((members ?? []).map((row) => [row.id, String(row.data.displayName ?? "")])),
    [members],
  );
  const tourProgress = {
    workspaceId,
    memberId: explorer.state === "ready" ? explorer.memberId : undefined,
    docId: doc.id,
    port,
    rev,
  };
  // The headings and inline `#tags` of the text in the editor, as typed.
  const [liveOutline, setLiveOutline] = useState<DocOutlineEntry[] | null>(null);
  const [activeHeading, setActiveHeading] = useState<number | null>(null);
  const [liveInlineTags, setLiveInlineTags] = useState<string[] | null>(null);
  const collabApi = useMemo(
    () => createConvexDocCollabApi(convexClient, { workspaceId, docId: doc.id }),
    [convexClient, workspaceId, doc.id],
  );
  const collab = useDocCollab({
    api: collabApi,
    port,
    // A private draft never joins a live session: only presence, so it shows who has the doc open.
    enabled:
      doc.access !== "view" &&
      doc.archivedAt === undefined &&
      online &&
      (isPrivate || (!mergePending && draft === null)),
    liveEditing: !isPrivate,
    otSessionEpoch: doc.otSession?.epoch,
    // Only the server's own live answer says "no session": a replica copy is "unknown".
    otSessionKnown: liveServerDoc,
    // The real socket: the online flag above stays true when only Convex drops, and the cached
    // session answer is only trusted after a round trip on the current connection.
    connection: convexClient,
    onDiverged: (edit) => {
      if (isPrivate) {
        void privateDraft.save({
          content: edit.content,
          rev: edit.baseRev,
          publishedBase: edit.baseContent,
        });
        return;
      }
      // The session could not take the typed text (a merge conflict, or a refused change): keep it
      // as an offline draft, which the reconnect merge publishes or turns into a conflict to review.
      void draftActions
        .save({
          docId: doc.id,
          scopeKey: doc.scopeKey,
          baseBodyRev: edit.baseRev,
          baseContent: edit.baseContent,
          draftContent: edit.content,
        })
        .then(
          () =>
            toast(
              edit.reason === "rejected"
                ? "Your latest text could not be sent to the live session: it is saved as a draft."
                : "Your unsaved text conflicts with a collaborator's edit: review the conflict.",
            ),
          (error: unknown) => toast.error(errorMessage(error)),
        );
    },
    onFailure: (error) => {
      if (isPrivate || errorData(error)?.reason === "PUBLISH_MODE") return;
      toast.error(`Live collaboration stopped: ${errorMessage(error)}`);
    },
  });

  const keepPrivate = usePrivateDraftEditor({
    draft: privateDraft,
    port,
    editor: handle,
    publishedAt: loadedBodies.contentOf,
  });

  // Block moves are solo-only. `canMoveSolo()` is true only for a mounted, enabled (online, writer,
  // not archived, no merge waiting) editor whose live server doc says no session exists
  // (`otSessionKnown`) with nothing attached or leaving; the planner adds the editor state, the
  // write permission and the connection. All of it is read when a gesture asks.
  const movePlanner = useSoloMovePlanner(
    () =>
      port === null
        ? null
        : {
            state: port.getState(),
            readOnly: readOnlyBody || !canEditBodyOnline,
            online,
            collaboration: collab.canMoveSolo() ? "solo" : "live",
          },
    // The planner also reads the real socket at each gesture: `online` stays true when only
    // Convex drops.
    convexClient,
  );
  const isDraft = doc.scopeKey.startsWith("user:");
  const peers = (collab.presence?.members ?? []).map(
    (id) => (members ?? []).find((row) => row.id === id)?.data.displayName ?? "Someone",
  );
  const sessions = collab.presence?.sessions ?? 0;
  const editing = Math.max(peers.length, sessions);
  useEffect(() => onLive({ active: collab.active, sessions }), [onLive, collab.active, sessions]);
  const ownerName =
    (members ?? []).find((row) => row.id === doc.ownerMemberId)?.data.displayName ?? "";
  const scopeLabel = docScopeLabel(doc.scopeKey, explorer);

  const scopeOptions = useMemo(
    () => (explorer.state === "ready" ? buildDocScopeOptions({ teams: explorer.memberTeams }) : []),
    [explorer],
  );

  const linked = useMemo(
    () => buildLinkedIssues(issues, workspaces?.[0], teams),
    [issues, workspaces, teams],
  );
  const linkedSpec = linked.find((issue) => issue.isSpec) ?? null;

  const run = async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      if (done !== undefined) toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // Status and tags show as set while the write is in flight; a refused write puts them back.
  const docStatus = useOptimisticStatus(doc.id, doc.status, doc.rev, async (status) => {
    try {
      const patch = { status: status as "draft" | "in_review" | "published" | "deprecated" };
      return (await actions.updateDoc(doc.id, patch)).rev;
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  });
  const docTags = useOptimisticTags(doc.id, doc.tags, doc.rev, async (tags) => {
    try {
      return (await actions.updateDoc(doc.id, { tags })).rev;
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  });

  // Document references (Layer 3): what the writer may link to, from the replica the screen
  // already holds, so a suggestion never reads a doc the viewer cannot read. A writer's click on
  // `[[Ghost Title]]` finds the doc, asks when several match, and creates one only on confirmation.
  const linkInput = useMemo(
    () =>
      buildDocumentLinkInput(
        {
          id: doc.id,
          scopeKey: doc.scopeKey,
          ...(doc.folderId === undefined ? {} : { folderId: doc.folderId }),
        },
        explorer,
      ),
    [doc.id, doc.scopeKey, doc.folderId, explorer],
  );
  // `#` tags, `@` people and the `/` Web link, from what the replica already holds.
  const tagDocs = useMemo(
    () => (explorer.state === "ready" ? docsInScopes(explorer.docs, explorer.sections) : undefined),
    [explorer],
  );
  const teamsByMember = useMemo(() => buildTeamsByMember(teams, teamMembers), [teams, teamMembers]);
  const menus = useDocsEditorMenus({
    docId: doc.id,
    members,
    teamsByMember,
    docs: tagDocs,
    onTagFilter,
  });
  const links = useDocumentLinks({
    input: linkInput,
    ready: explorer.state === "ready",
    canWrite: canEditBodyOnline && !readOnlyBody,
    sourceScopeWritable:
      doc.access === "write" &&
      (isDraft ||
        doc.scopeKey === "ws" ||
        (explorer.state === "ready" &&
          explorer.sections.some(
            (section) => section.kind !== "shared" && section.scopeKey === doc.scopeKey,
          ))),
    ...(explorer.state === "ready" ? { draftScopeKey: `user:${explorer.memberId}` } : {}),
    newId: newLogicalId,
    createLinkedDoc: actions.createLinkedDoc,
    createdForIntent: actions.createdForIntent,
    openDoc: onOpenDoc,
    notify: (message, action) =>
      toast(
        message,
        action === undefined ? undefined : { action: { label: action.label, onClick: action.run } },
      ),
    errorMessage,
  });

  return (
    <div {...stylex.props(styles.split)}>
      <div {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.canvas)}>
          <DocsTourStrip {...tourProgress} />
          <DocTitleField
            ref={titleRef}
            aria-label="Doc title"
            placeholder="Untitled"
            value={title}
            readOnly={!canWrite}
            onChange={setTitle}
            onBlur={() => {
              const next = title.trim();
              if (next === doc.title) return;
              if (next === "") return setTitle(doc.title);
              void run(() => actions.updateDoc(doc.id, { title: next }));
            }}
          />
          <DocPropertiesStrip
            status={docStatus.status}
            onStatusChange={docStatus.change}
            ownerName={String(ownerName)}
            linkedTicket={
              linkedSpec === null ? null : { key: linkedSpec.key, title: linkedSpec.title }
            }
            onOpenLinkedTicket={
              linkedSpec === null || linkedSpec.teamKey === ""
                ? undefined
                : () => {
                    void navigate({
                      to: "/w/$slug/team/$teamKey/issues",
                      params: { slug, teamKey: linkedSpec.teamKey },
                      search: { layout: "board", peek: linkedSpec.key },
                    });
                  }
            }
            scopeLabel={scopeLabel}
            scopeKey={doc.scopeKey}
            scopeOptions={scopeOptions}
            onScopeChange={(toScopeKey) => {
              const publishes = docScopeMove(doc.scopeKey, toScopeKey) === "publish";
              const destination = scopeOptions.find((option) => option.scopeKey === toScopeKey);
              void run(
                async () => {
                  // A move restarts or re-keys the editor: typed text must be saved first.
                  if ((await handle.current?.flush()) === "blocked") {
                    throw new Error("Save or reload your edits before moving this doc.");
                  }
                  await actions.moveDocScope(doc.id, doc.scopeKey, toScopeKey);
                  if (publishes) {
                    onPublished(
                      { id: doc.id, title: doc.title },
                      destination?.label ?? "Workspace",
                    );
                  }
                },
                publishes ? undefined : "Moved",
              );
            }}
            tags={docTags.tags}
            onTagsChange={docTags.change}
            inlineTags={liveInlineTags ?? doc.inlineTags}
            onInlineTagClick={(tag) => onTagFilter({ tag, docId: doc.id })}
            readOnly={!canWrite}
          />
          {isDraft ? (
            <p {...stylex.props(styles.note)}>
              Private draft — only you can see this doc.{" "}
              {online
                ? "Publish it from the Scope menu when ready."
                : "Publishing needs a connection."}
            </p>
          ) : null}
          {online ? null : !offlineEditable ? (
            <p {...stylex.props(styles.note)}>
              Open this doc while online once to edit it offline.
            </p>
          ) : !hasOfflineDraft ? (
            <p {...stylex.props(styles.note)}>
              {isPrivate
                ? "You are offline: your edits stay on this device until you publish them."
                : "You are offline: your edits stay on this device and merge when you reconnect."}
            </p>
          ) : null}
          {unpublishedBanner}
          {peers.length > 1 || (collab.presence?.sessions ?? 0) > 1 ? (
            <p {...stylex.props(styles.note)} aria-live="polite">
              Editing now: {peers.join(", ")}
              {collab.active ? " · live" : ""}
            </p>
          ) : null}
          <DocsPageEditor
            onOutlineChange={setLiveOutline}
            onActiveHeadingChange={setActiveHeading}
            onInlineTagsChange={setLiveInlineTags}
            menus={menus}
            members={members}
            blockMovePlanner={movePlanner}
            serverOversized={doc.otSession?.oversized === true}
            split={split}
            images={images}
            body={bodyData}
            readOnly={readOnlyBody}
            onResolveGhostLink={
              canEditBodyOnline && !readOnlyBody ? links.resolveGhostLink : undefined
            }
            {...links.viewProps}
            ref={handle}
            onCollabPort={setPort}
            collab={{
              active: collab.active,
              flush: collab.flush,
              hasUnsynced: collab.hasUnsynced,
            }}
            readOnlyNotice={
              doc.access === "view" ? "You can read this doc, not edit it." : undefined
            }
            onNotify={(message, kind) => (kind === "error" ? toast.error(message) : toast(message))}
            onSave={async ({ content, baseRev }) => {
              if (isPrivate) return keepPrivate(content, baseRev);
              if (!online || (draft !== null && draft !== undefined)) {
                // Offline, or a draft is still waiting for its merge: keep the text on this
                // device. The first save fixes the merge base.
                try {
                  // The merge base is the body the editor loaded (`baseRev`), which may be older
                  // than what the server query shows now. A later save keeps the first base.
                  const baseContent =
                    draft !== null && draft !== undefined
                      ? draft.baseContent
                      : loadedBodies.contentOf(baseRev);
                  if (baseContent === undefined) {
                    toast.error("Reload this doc while online before editing it offline.");
                    return { status: "failed" };
                  }
                  if (discardTokenRef.current !== mountDiscardToken.current) {
                    return { status: "failed" };
                  }
                  const wrote = await draftActions.save(
                    {
                      docId: doc.id,
                      scopeKey: doc.scopeKey,
                      baseBodyRev: draft?.baseBodyRev ?? baseRev,
                      baseContent,
                      draftContent: content,
                    },
                    { shouldWrite: () => discardTokenRef.current === mountDiscardToken.current },
                  );
                  return wrote ? { status: "saved", rev: baseRev } : { status: "failed" };
                } catch (error) {
                  toast.error(errorMessage(error));
                  return { status: "failed" };
                }
              }
              try {
                const result = await saveBody({
                  workspaceId,
                  operationId: newLogicalId(),
                  rootKind: "doc",
                  rootId: doc.id,
                  baseRev,
                  content: content as never,
                });
                onRev(result.rev);
                loadedBodies.remember(result.rev, content);
                return { status: "saved", rev: result.rev };
              } catch (error) {
                if (isOtActive(error)) return { status: "failed" };
                // The mode changed before this screen heard of it: the text is a draft, no error.
                if (errorData(error)?.reason === "PUBLISH_MODE") {
                  return keepPrivate(content, baseRev);
                }
                if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
                toast.error(errorMessage(error));
                return { status: "failed" };
              }
            }}
            onReload={async () => {
              const fresh = await body.refetch();
              if (fresh.isError || fresh.data === undefined) return undefined;
              const data = fresh.data as { rev: number; content: unknown } | null;
              if (data !== null) {
                onRev(data.rev);
                loadedBodies.remember(data.rev, data.content);
              }
              return data;
            }}
          />
          <DocsTourDone {...tourProgress} />
          {links.dialog}
          {menus.dialog}
        </div>
      </div>
      {timelineOpen ? (
        <DocTimelinePanel
          timeline={timeline}
          canGoBack={doc.access !== "view" && doc.archivedAt === undefined}
          blockedReason={readOnlyBody || !canEditBodyOnline ? timelineText.readOnly : undefined}
          // Going back replaces the text of the member's own draft: ask first.
          confirmReplace={isPrivate && privateDraft.status !== null}
          editsAreShared={!isPrivate && !doc.scopeKey.startsWith("user:")}
          memberNames={memberNames}
          formatTime={timelineText.formatTime}
          formatDay={timelineText.formatDay}
          attachments={{
            urls: resolvedFiles?.urls,
            files: resolvedFiles?.files,
            offline: !online,
            loading: online && resolvedFiles === undefined,
          }}
          onClose={onCloseTimeline}
          copy={timelineText.copy}
        />
      ) : inspectorOpen ? (
        <DocInspectorDrawer
          outline={liveOutline ?? extractOutline(bodyData?.content)}
          activeHeading={activeHeading}
          onSelectHeading={(entry) => {
            if (entry.index !== undefined) handle.current?.revealHeading(entry.index);
          }}
          properties={{
            status: {
              label: docStatusLabel(docStatus.status),
              published: docStatus.status === "published",
            },
            owner: String(ownerName),
            scope: scopeLabel,
          }}
          revision={rev ?? 0}
          syncLabel={online ? "Online" : "Offline"}
          presenceLabel={
            editing > 1 ? `${editing} editing${collab.active ? " · live" : ""}` : "Solo"
          }
          linkedIssues={linked.map((issue) => ({
            id: issue.id,
            key: issue.key,
            title: issue.title,
            statusName: issue.statusName,
            statusCategory: issue.statusCategory,
            isSpec: issue.isSpec,
          }))}
          onOpenIssue={(issueId) => {
            const issue = linked.find((entry) => entry.id === issueId);
            if (issue === undefined || issue.teamKey === "") return;
            void navigate({
              to: "/w/$slug/team/$teamKey/issues",
              params: { slug, teamKey: issue.teamKey },
              search: { layout: "board", peek: issue.key },
            });
          }}
        />
      ) : null}
    </div>
  );
}
