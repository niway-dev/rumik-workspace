import * as stylex from "@stylexjs/stylex";
import { useConvex } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { I18nProvider, messages, useLocale, useTranslations } from "@rumik/i18n";
import { detectLocaleWeb, persistLocaleWeb } from "@rumik/i18n/web";
import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  NOTE_BODY_LIMIT_BYTES,
  mergeReviewCopy,
  noteBodySize,
  noteDraftExport,
  useNoteActions,
  useNoteBody,
  useNoteSearch,
  useNotes,
  useOfflineNoteDraftActions,
  useOfflineNoteDrafts,
  useOfflineNoteMerge,
  useOrphanedNoteDrafts,
  useSettledOnline,
  useSyncStatus,
  type NoteBodySize,
  type NoteRow,
  createNoteBlockMovePlanner,
} from "@rumik/sync-react";
import {
  DocMergeView,
  OrphanedDraftsNotice,
  Skeleton,
  type DescriptionEditorHandle,
} from "@rumik/web-ui";
import {
  DescriptionEditorView,
  EmptyNoteStart,
  NoteToolbar,
  type NoteContentSummary,
  type RecordingBlockHost,
} from "@rumik/web-ui";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { formatNoteDate } from "./note-format";
import { NotesPanelPortal, useNotesPanelHost } from "./notes-panel-host";
import { recordingLabels } from "./recording-labels";
import { useWebNoteServer } from "./use-web-note-server";

const MERGE_CODEC = { toMarkdown: blocksToMarkdown, toBlocks: markdownToBlocks };

const styles = stylex.create({
  root: { display: "flex", flex: "1 1 auto", flexDirection: "column", minHeight: 0 },
  split: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  list: {
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 300px",
    flexDirection: "column",
    gap: "8px",
    minHeight: 0,
    overflowY: "auto",
    padding: "12px",
  },
  listInPanel: { borderRightStyle: "none", flex: "1 1 auto", width: "100%" },
  listHead: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  heading: { color: v5.ink, fontSize: "14px", fontWeight: 600, margin: 0 },
  search: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    padding: "6px 8px",
    width: "100%",
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    gap: "2px",
    padding: "8px",
    textAlign: "left",
    width: "100%",
  },
  rowSelected: { backgroundColor: v5.dbadge, color: v5.dink },
  rowTop: { alignItems: "center", display: "flex", gap: "6px", justifyContent: "space-between" },
  rowTitle: {
    fontSize: "13px",
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  excerpt: {
    color: v5.ink3,
    fontSize: "12px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pill: {
    backgroundColor: v5.chip,
    borderRadius: "999px",
    color: v5.ink2,
    flex: "0 0 auto",
    fontSize: "11px",
    padding: "1px 8px",
  },
  button: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    padding: "4px 10px",
  },
  linkButton: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "13px",
    padding: 0,
    textDecorationLine: "underline",
  },
  main: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    overflowY: "auto",
    padding: "20px 32px 20px 68px",
  },
  canvas: { fontSize: "16px", margin: "0 auto", maxWidth: "78ch" },
  note: { color: v5.ink3, fontSize: "13px", margin: "8px 0" },
  warning: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "13px",
    margin: "8px 0",
    padding: "8px 10px",
  },
  error: {
    borderColor: v5.danger,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.danger,
    fontSize: "13px",
    margin: "8px 0",
    padding: "8px 10px",
  },
  meta: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    margin: "4px 0 12px",
  },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "28px",
    fontWeight: 600,
    outline: "none",
    padding: 0,
    width: "100%",
  },
  badge: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "11.5px",
    padding: "1px 8px",
  },
  skeletonShort: { height: "120px" },
  skeletonBody: { height: "160px" },
  toolbar: { margin: "0 0 12px" },
  spacer: { flex: "1 1 auto" },
});

/** Recordings made on the desktop show their text here; playing and recording stay there. */
function useRecordingHost(): RecordingBlockHost {
  const t = useTranslations("notes");
  const recorderT = useTranslations("recorder");
  const locale = useLocale();
  return useMemo(() => ({ labels: recordingLabels(t, recorderT, locale) }), [t, recorderT, locale]);
}

const COPY = {
  recordingCount: (count: number) => `${count} recordings`,
  title: "Notes",
  searchLabel: "Search notes",
  searchPlaceholder: "Search notes",
  listLabel: "Notes",
  loading: "Loading notes",
  empty: "No notes yet. Create one with New → Note.",
  noResults: "No notes match your search.",
  select: "Select a note, or create one from New → Note.",
  untitledFallback: (date: string) => `Note · ${date}`,
  emptyExcerpt: "Empty note",
  titleLabel: "Note title",
  titlePlaceholder: (date: string) => `Note · ${date}`,
  bodyLabel: "Note body",
  modes: { quick: "Quick", meeting: "Meeting" },
  private: "Private · Only you",
  archive: "Archive note",
  loadingBody: "Loading note",
  unavailable:
    "This note's text is not available offline on this device until it is opened once online.",
  offlineNotice: "You are offline: your edits stay on this device and merge when you reconnect.",
  nearLimit: (size: string, limit: string) =>
    `This note is close to the size limit (${size} of ${limit}). Consider starting a new note soon.`,
  overLimit:
    "This note is too large to sync; the text is kept on this device. Start a new note to continue.",
  merging: "Merging your offline edits…",
  tryAgain: "Try again",
  notFound: "Note not found, or it is not available on this device.",
  saveFailed: (reason: string) => `The note could not be saved: ${reason}`,
  newNote: "New note",
  pendingDrafts: (count: number) =>
    `${count} offline ${count === 1 ? "edit is" : "edits are"} waiting to merge.`,
  orphanedItem: (id: string) => `Offline text of note ${id}`,
  orphanedIntro:
    "Some notes you wrote on this device are no longer in your list, because you lost access or the server refused them. The text is kept on this device until you export or discard it.",
  orphanedRegion: "Offline notes you can no longer sync",
  export: "Export",
  discard: "Discard",
  conflictsBanner: (count: number) =>
    count === 1
      ? "Your offline edit conflicts with the server copy."
      : `Your offline edits have ${count} conflicts.`,
  reviewAction: "Review",
};

function titleOf(note: NoteRow): string {
  if (note.title !== "") return note.title;
  return COPY.untitledFallback(formatNoteDate(note.createdAt));
}

/**
 * The web app has no app-wide i18n provider yet, so the notes screen brings its own: the language
 * of a recording card's words follows the same cookie and browser language as the other web pages.
 */
export function WebNotesScreen(props: {
  workspaceId: string;
  noteId: string | null;
  onNavigate(noteId: string | null): void;
}) {
  const [initialLocale] = useState(detectLocaleWeb);
  return (
    <I18nProvider
      initialLocale={initialLocale}
      messagesByLocale={messages}
      onLocaleChange={persistLocaleWeb}
    >
      <WebNotesScreenBody {...props} />
    </I18nProvider>
  );
}

function WebNotesScreenBody({
  workspaceId,
  noteId,
  onNavigate,
}: {
  workspaceId: string;
  noteId: string | null;
  onNavigate(noteId: string | null): void;
}) {
  const notes = useNotes();
  const [search, setSearch] = useState("");
  const hits = useNoteSearch(search);
  const server = useWebNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const drafts = useOfflineNoteDrafts();
  const [failure, setFailure] = useState<string | null>(null);
  const creating = useRef(false);
  const panelHost = useNotesPanelHost();
  const inPanel = panelHost !== undefined;

  const create = useCallback(async () => {
    if (creating.current) return;
    creating.current = true;
    setFailure(null);
    try {
      setSearch("");
      const created = await actions.createNote();
      onNavigate(created.noteId);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      creating.current = false;
    }
  }, [actions, onNavigate]);

  const shown = useMemo(() => {
    if (notes === undefined) return undefined;
    if (search.trim() === "") return notes;
    const live = new Set(notes.map((note) => note.id));
    return hits.filter((note) => live.has(note.id) && note.archivedAt === undefined);
  }, [notes, hits, search]);

  const list = (
    <nav aria-label={COPY.listLabel} {...stylex.props(styles.list, inPanel && styles.listInPanel)}>
      {inPanel ? null : (
        <div {...stylex.props(styles.listHead)}>
          <h2 {...stylex.props(styles.heading)}>{COPY.title}</h2>
        </div>
      )}
      <div {...stylex.props(styles.listHead)}>
        <button type="button" onClick={() => void create()} {...stylex.props(styles.button)}>
          {COPY.newNote}
        </button>
      </div>
      <input
        type="search"
        aria-label={COPY.searchLabel}
        placeholder={COPY.searchPlaceholder}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        {...stylex.props(styles.search)}
      />
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {failure}
        </p>
      )}
      {shown === undefined ? (
        <p {...stylex.props(styles.note)}>{COPY.loading}</p>
      ) : shown.length === 0 ? (
        <p {...stylex.props(styles.note)}>{search.trim() === "" ? COPY.empty : COPY.noResults}</p>
      ) : (
        <ul {...stylex.props(styles.rows)}>
          {shown.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                aria-current={note.id === noteId ? "true" : undefined}
                onClick={() => onNavigate(note.id)}
                {...stylex.props(styles.row, note.id === noteId && styles.rowSelected)}
              >
                <span {...stylex.props(styles.rowTop)}>
                  <span {...stylex.props(styles.rowTitle)}>{titleOf(note)}</span>
                  <span {...stylex.props(styles.pill)}>{COPY.modes[note.mode]}</span>
                </span>
                <span {...stylex.props(styles.excerpt)}>{note.excerpt ?? COPY.emptyExcerpt}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );

  return (
    <div {...stylex.props(styles.root)}>
      <OrphanedNotes />
      {drafts !== undefined && drafts.length > 0 ? (
        <p role="status" {...stylex.props(styles.note)} style={{ paddingInline: "12px" }}>
          {COPY.pendingDrafts(drafts.length)}
        </p>
      ) : null}
      {inPanel ? <NotesPanelPortal>{list}</NotesPanelPortal> : null}
      <div {...stylex.props(styles.split)}>
        {inPanel ? null : list}
        <div {...stylex.props(styles.main)}>
          {noteId === null ? (
            <p {...stylex.props(styles.note)}>{COPY.select}</p>
          ) : (
            <WebNoteView
              key={noteId}
              workspaceId={workspaceId}
              noteId={noteId}
              notes={notes}
              onArchived={() => onNavigate(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function OrphanedNotes() {
  const orphans = useOrphanedNoteDrafts();
  const drafts = useOfflineNoteDraftActions();
  if (orphans === undefined || orphans.length === 0) return null;
  return (
    <OrphanedDraftsNotice
      copy={{
        region: COPY.orphanedRegion,
        intro: COPY.orphanedIntro,
        export: COPY.export,
        discard: COPY.discard,
      }}
      items={orphans.map((draft) => ({
        docId: draft.noteId,
        label: COPY.orphanedItem(draft.noteId),
      }))}
      onExport={(id) => {
        const draft = orphans.find((entry) => entry.noteId === id);
        if (draft === undefined) return;
        const file = noteDraftExport(draft);
        const url = URL.createObjectURL(new Blob([file.text], { type: file.mime }));
        const link = document.createElement("a");
        link.href = url;
        link.download = file.filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }}
      onDiscard={(id) => void drafts.discard(id)}
    />
  );
}

function WebNoteView({
  workspaceId,
  noteId,
  notes,
  onArchived,
}: {
  workspaceId: string;
  noteId: string;
  notes: NoteRow[] | undefined;
  onArchived(): void;
}) {
  const client = useConvex();
  const server = useWebNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const note = notes?.find((entry) => entry.id === noteId);
  const handle = useRef<DescriptionEditorHandle>(null);
  // What the editor holds; `null` until the body is in it.
  const [content, setContent] = useState<NoteContentSummary | null>(null);
  const mergePendingRef = useRef(false);
  const planner = useMemo(() => createNoteBlockMovePlanner(() => mergePendingRef.current), []);
  const recordingHost = useRecordingHost();
  const isOnline = useSyncStatus().state !== "offline";
  const online = useSettledOnline(isOnline, handle);
  const body = useNoteBody(noteId, server, online);
  const [message, setMessage] = useState<string | null>(null);
  const [mergeEpoch, setMergeEpoch] = useState(0);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [typed, setTyped] = useState<NoteBodySize | null>(null);
  const lastSaved = useRef<{ rev: number; content: unknown } | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  const merge = useOfflineNoteMerge({
    noteId,
    online,
    codec: MERGE_CODEC,
    onPublished: () => {
      lastSaved.current = null;
      setTyped(null);
      setMergeEpoch((epoch) => epoch + 1);
      setMessage(null);
    },
    deps: {
      loadBody: async (id) =>
        (await client.query(api.notes.getNoteBody, { workspaceId, noteId: id })) as {
          rev: number;
          content: unknown;
        } | null,
      saveBody: async ({ noteId: id, baseRev, content }) => {
        const saved = await client.mutation(api.notes.saveNoteBody, {
          workspaceId,
          operationId: newLogicalId(),
          noteId: id,
          baseRev,
          content,
        });
        return { rev: (saved as { rev: number }).rev };
      },
      isConflict: (error) => errorData(error)?.code === "CONFLICT",
    },
  });
  const review = merge.reviewing ? mergeReviewCopy(merge) : null;

  const [title, setTitle] = useState(note?.title ?? "");
  const [lastTitle, setLastTitle] = useState(note?.title ?? "");
  if (note !== undefined && note.title !== lastTitle) {
    setLastTitle(note.title);
    setTitle(note.title);
  }
  // Save an unsaved title when leaving this note (another note selected, or the route left).
  const titleDraft = useRef({ noteId, title, saved: note?.title });
  titleDraft.current = { noteId, title, saved: note?.title };
  const saveTitle = useRef(actions.updateNote);
  saveTitle.current = actions.updateNote;
  useEffect(
    () => () => {
      const { noteId: id, title: typedTitle, saved } = titleDraft.current;
      if (saved === undefined || typedTitle === saved) return;
      void saveTitle.current(id, { title: typedTitle }).catch(() => undefined);
    },
    [],
  );

  if (notes === undefined)
    return <Skeleton aria-label={COPY.loadingBody} style={styles.skeletonShort} />;
  if (note === undefined) return <p {...stylex.props(styles.note)}>{COPY.notFound}</p>;

  const placeholder = COPY.titlePlaceholder(formatNoteDate(note.createdAt));
  const size: NoteBodySize | null = typed ?? (body.status === "ready" ? body : null);
  const mergePending = merge.hasDraft && online;
  mergePendingRef.current = mergePending;
  const recordings = content?.recordings.length ?? 0;

  if (conflictsOpen && merge.reviewing && review !== null) {
    return (
      <DocMergeView
        title={title || note.title || undefined}
        hunks={merge.hunks}
        resolutions={merge.resolutions}
        errors={merge.errors}
        resolver={undefined}
        onResolve={merge.resolve}
        onClearResolution={merge.clearResolution}
        publishing={merge.publishing}
        publishError={merge.publishError}
        onPublish={() => void merge.publish()}
        labels={review}
        onClose={() => setConflictsOpen(false)}
        onDiscardDraft={() => {
          setConflictsOpen(false);
          void merge.discardDraft().then(() => setMergeEpoch((epoch) => epoch + 1));
        }}
      />
    );
  }

  return (
    <div {...stylex.props(styles.canvas)}>
      <input
        aria-label={COPY.titleLabel}
        placeholder={placeholder}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => {
          if (title === note.title) return;
          void actions
            .updateNote(noteId, { title })
            .catch((error: unknown) => setMessage(errorMessage(error)));
        }}
        {...stylex.props(styles.title)}
      />
      <div {...stylex.props(styles.meta)}>
        <span {...stylex.props(styles.pill)}>
          {recordings > 1
            ? COPY.recordingCount(recordings)
            : COPY.modes[content?.kind === "meeting" ? "meeting" : note.mode]}
        </span>
        <span {...stylex.props(styles.badge)}>{COPY.private}</span>
        <span {...stylex.props(styles.spacer)} />
        <button
          type="button"
          onClick={() =>
            void actions
              .archiveNote(noteId)
              .then(onArchived, (error: unknown) => setMessage(errorMessage(error)))
          }
          {...stylex.props(styles.button)}
        >
          {COPY.archive}
        </button>
      </div>
      {/* The web records nothing: the toolbar only writes. */}
      <div {...stylex.props(styles.toolbar)}>
        <NoteToolbar
          onCommand={(command, options) => void handle.current?.runCommand(command, options)}
          disabled={content === null || mergePending}
        />
      </div>
      {size?.overLimit === true ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {COPY.overLimit}
        </p>
      ) : size?.nearLimit === true ? (
        <p role="status" {...stylex.props(styles.warning)}>
          {COPY.nearLimit(
            `${Math.round(size.bodyBytes / 1024)} KiB`,
            `${NOTE_BODY_LIMIT_BYTES / 1024} KiB`,
          )}
        </p>
      ) : null}
      {online ? null : <p {...stylex.props(styles.note)}>{COPY.offlineNotice}</p>}
      {online && review !== null ? (
        <p {...stylex.props(styles.note)}>
          {COPY.conflictsBanner(merge.conflictCount)}{" "}
          <button
            type="button"
            onClick={() => setConflictsOpen(true)}
            {...stylex.props(styles.linkButton)}
          >
            {COPY.reviewAction}
          </button>
        </p>
      ) : online && mergePending ? (
        <p {...stylex.props(styles.note)}>
          {merge.publishError ?? merge.reconcileError ?? COPY.merging}{" "}
          {merge.publishError !== undefined || merge.reconcileError !== undefined ? (
            <button
              type="button"
              onClick={() => void merge.reconcile()}
              {...stylex.props(styles.linkButton)}
            >
              {COPY.tryAgain}
            </button>
          ) : null}
        </p>
      ) : null}
      {message === null ? null : (
        <p role="status" {...stylex.props(styles.note)}>
          {message}
        </p>
      )}
      {body.status === "loading" ? (
        <Skeleton aria-label={COPY.loadingBody} style={styles.skeletonBody} />
      ) : body.status === "unavailable" ? (
        <p role="status" {...stylex.props(styles.note)}>
          {COPY.unavailable}
        </p>
      ) : (
        <DescriptionEditorView
          key={`${noteId}|${mergeEpoch}`}
          editorHandleRef={handle}
          presentation="page"
          heading={null}
          ariaLabel={COPY.bodyLabel}
          noun="note"
          body={{ rev: body.baseRev, content: body.content }}
          readOnly={online && mergePending}
          blockMovePlanner={planner}
          recordingBlock={recordingHost}
          onContentSummaryChange={setContent}
          emptyState={<EmptyNoteStart onWrite={() => void handle.current?.focus()} />}
          onNotify={(text) => setMessage(text)}
          onSave={async ({ content, baseRev }) => {
            setTyped(noteBodySize(content));
            const current = bodyRef.current;
            const baseContent =
              lastSaved.current !== null && lastSaved.current.rev === baseRev
                ? lastSaved.current.content
                : current.status === "ready"
                  ? current.baseContent
                  : content;
            try {
              const result = await actions.saveNoteBody({
                noteId,
                content,
                baseRev,
                baseContent,
              });
              if (result.mode === "saved") {
                lastSaved.current = { rev: result.rev, content };
                return { status: "saved", rev: result.rev };
              }
              setTyped({
                bodyBytes: result.bodyBytes,
                nearLimit: result.nearLimit,
                overLimit: result.overLimit,
              });
              return { status: "saved", rev: baseRev };
            } catch (error) {
              setMessage(COPY.saveFailed(errorMessage(error)));
              return { status: "failed" };
            }
          }}
          onReload={async () => {
            try {
              const fresh = await server.getNoteBody(noteId);
              return fresh === null ? null : { rev: fresh.rev, content: fresh.content };
            } catch {
              return undefined;
            }
          }}
        />
      )}
    </div>
  );
}
