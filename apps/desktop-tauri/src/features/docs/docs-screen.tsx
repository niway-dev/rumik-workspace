import * as stylex from "@stylexjs/stylex";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData, errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { compactTree, docKey, extractOutline, filterTree } from "@rumik/domain/docs";
import type { ExplorerSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  issueKeyOf,
  useDocSearch,
  useDocsExplorer,
  useReplicaRows,
  useSyncStatus,
} from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  DescriptionEditorView,
  DocInspectorDrawer,
  DocPropertiesStrip,
  DocSearchDialog,
  DocSharePopover,
  DocsExplorerSidebar,
  DocsHeaderBar,
  KnowledgeBankTable,
  NativeSelect,
  type DescriptionEditorHandle,
  type KnowledgeBankRow,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useTabDirtyRegistry } from "@/features/tabs/desktop-tabs-provider";
import { useDocsActions } from "./use-docs-actions";
import { useLiveQuery } from "./use-live-query";

const COMPACT_KEY = "rumik.docs.compact";

const styles = stylex.create({
  page: { display: "flex", flex: "1 1 0", minHeight: 0, minWidth: 0 },
  column: { display: "flex", flex: "1 1 0", flexDirection: "column", minHeight: 0, minWidth: 0 },
  split: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  main: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    overflowY: "auto",
    padding: "20px 32px",
  },
  canvas: { margin: "0 auto", maxWidth: "820px" },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "28px",
    fontWeight: 600,
    outline: "none",
    paddingBlock: "4px",
    width: "100%",
  },
  note: { color: v5.ink3, fontSize: "13px", margin: "8px 0" },
  error: { color: v5.ink2, fontSize: "12.5px", margin: "6px 0" },
  publishRow: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    marginBlock: "6px",
  },
  sidebar: { display: "flex", flex: "0 0 256px", minHeight: 0, width: "256px" },
});

export type DocsLocation = { docId: string | null; tab: "editor" | "table" };

type Props = {
  workspaceId: string;
  /** Set on a team's Docs: the explorer then shows that team's section only. */
  teamId?: string;
  teamKey?: string;
  location: DocsLocation;
  onNavigate(location: DocsLocation): void;
  /** Opens the issue a doc specifies in its team's screen. */
  onOpenIssue(teamId: string, issueId: string): void;
  /** Leaves Docs for the member's first place (the "← Workspace" link). */
  onBack(): void;
  /** The `Agents` badge opens the place where the member's agents are managed. */
  onOpenAgents(): void;
};

/**
 * The desktop Docs tab: the Docs Explorer beside the header, then the Editor or the Knowledge bank
 * table. The explorer reads the replica (works offline); a doc's metadata, body and shares are live
 * and online-only, as on the web. The desktop reduces the web screen in one way: `⌘\` hiding the
 * explorer is not bound, and a folder is named in a dialog because the webview has no `prompt`.
 */
export function DesktopDocsScreen({
  workspaceId,
  teamId,
  teamKey,
  location,
  onNavigate,
  onOpenIssue,
  onBack,
  onOpenAgents,
}: Props) {
  const explorer = useDocsExplorer(teamId === undefined ? {} : { teamId });
  const actions = useDocsActions(workspaceId);
  const leases = useReplicaRows("issueLeases");
  const [filter, setFilter] = useState("");
  const [compact, setCompact] = useState(() => localStorage.getItem(COMPACT_KEY) === "1");
  const [searching, setSearching] = useState(false);
  const [searchText, setSearchText] = useState("");
  const hits = useDocSearch(searchText);
  const [folderFor, setFolderFor] = useState<{
    scopeKey: string;
    parentFolderId?: string;
  } | null>(null);
  const [folderName, setFolderName] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [sharingFor, setSharingFor] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = async (action: () => Promise<void>) => {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(errorMessage(error));
    }
  };

  const sections = useMemo(() => {
    if (explorer.state !== "ready") return [];
    return explorer.sections.map((section: ExplorerSection) => {
      const filtered = filterTree(section.nodes, filter);
      return { ...section, nodes: compact ? compactTree(filtered) : filtered };
    });
  }, [explorer, filter, compact]);
  const inboxCount =
    explorer.state === "ready"
      ? explorer.docs.filter((doc) => doc.status === "in_review").length
      : 0;
  const now = Date.now();
  const agentsCount = (leases ?? []).filter((row) => {
    const holder = row.data.holder as { expiresAt?: unknown } | null | undefined;
    return typeof holder?.expiresAt === "number" && holder.expiresAt > now;
  }).length;

  const docId = location.docId;
  const doc = useLiveQuery(
    api.docs.getDoc,
    location.tab === "editor" && docId !== null ? { workspaceId, docId } : "skip",
  );
  const rootLabel = teamKey === undefined ? "Workspace Docs" : `${teamKey} Docs`;
  // Both are keyed by what the editor shows: another doc, or the same doc after a publish (a new
  // scope and body revision), starts from a fresh revision and a closed Share panel.
  const editorKey = doc ? `${doc.id}|${doc.scopeKey}|${doc.otEpoch}` : null;
  const [revState, setRevState] = useState<{ key: string; rev: number } | null>(null);
  const rev = editorKey !== null && revState?.key === editorKey ? revState.rev : null;
  const onRev = useCallback(
    (next: number) => setRevState({ key: editorKey ?? "", rev: next }),
    [editorKey],
  );
  const canShare =
    location.tab === "editor" &&
    doc !== undefined &&
    doc !== null &&
    doc.scopeKey.startsWith("team:") &&
    doc.access === "write";
  const sharing = editorKey !== null && sharingFor === editorKey;
  const crumb = [
    rootLabel,
    ...(location.tab === "table" ? ["Knowledge bank"] : doc ? [doc.title || "Untitled"] : []),
  ];

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.sidebar)}>
        <DocsExplorerSidebar
          sections={sections}
          selectedDocId={docId}
          filter={filter}
          onFilterChange={setFilter}
          compact={compact}
          onCompactChange={(value) => {
            setCompact(value);
            localStorage.setItem(COMPACT_KEY, value ? "1" : "0");
          }}
          backHref="#"
          onBack={onBack}
          inboxCount={inboxCount}
          agentsCount={agentsCount}
          onOpenAgents={onOpenAgents}
          onOpenInbox={() => onNavigate({ docId, tab: "table" })}
          onOpenSearch={() => setSearching(true)}
          onSelectDoc={(id) => onNavigate({ docId: id, tab: "editor" })}
          onNewDoc={(target) =>
            void run(async () => {
              const id = await actions.createDoc(target);
              onNavigate({ docId: id, tab: "editor" });
            })
          }
          onNewFolder={(target) => {
            setFolderName("");
            setFolderFor(target);
          }}
        />
      </div>
      <div {...stylex.props(styles.column)}>
        <DocsHeaderBar
          breadcrumb={crumb}
          tab={location.tab}
          onTabChange={(tab) => {
            if (tab !== "conflicts") onNavigate({ docId, tab });
          }}
          modePill={location.tab === "editor" && doc ? `Confluence · rev ${rev ?? 0}` : undefined}
          onShare={canShare ? () => setSharingFor(sharing ? null : editorKey) : undefined}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((open) => !open)}
          sharePanel={
            doc && canShare && sharing ? (
              <ShareHost
                workspaceId={workspaceId}
                docId={doc.id}
                sourceScopeKey={doc.scopeKey}
                teamNames={explorer.state === "ready" ? explorer.teamNames : {}}
                onClose={() => setSharingFor(null)}
              />
            ) : null
          }
        />
        {failure === null ? null : (
          <p role="alert" {...stylex.props(styles.error)} style={{ paddingInline: 32 }}>
            {failure}
          </p>
        )}
        {location.tab === "table" ? (
          <TableHost
            explorer={explorer}
            onOpen={(id) => onNavigate({ docId: id, tab: "editor" })}
          />
        ) : docId === null ? (
          <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
            Select a doc in the explorer, or create one with + Doc.
          </p>
        ) : doc === undefined ? (
          <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
            Loading…
          </p>
        ) : doc === null ? (
          <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
            Doc not found, or you cannot read it.
          </p>
        ) : (
          <DocEditor
            key={editorKey}
            workspaceId={workspaceId}
            doc={doc}
            explorer={explorer}
            inspectorOpen={inspectorOpen}
            rev={rev}
            onRev={onRev}
            onOpenIssue={onOpenIssue}
          />
        )}
      </div>
      <DocSearchDialog
        open={searching}
        onOpenChange={setSearching}
        text={searchText}
        onTextChange={setSearchText}
        hits={hits}
        onSelect={(id) => {
          setSearching(false);
          onNavigate({ docId: id, tab: "editor" });
        }}
      />
      {folderFor === null ? null : (
        <FolderNameDialog
          name={folderName}
          onName={setFolderName}
          onCancel={() => setFolderFor(null)}
          onCreate={() => {
            const name = folderName.trim();
            if (name === "") return;
            const target = folderFor;
            setFolderFor(null);
            void run(() => actions.createFolder({ ...target, name }));
          }}
        />
      )}
    </div>
  );
}

function FolderNameDialog(props: {
  name: string;
  onName(name: string): void;
  onCancel(): void;
  onCreate(): void;
}) {
  return (
    <div
      role="dialog"
      aria-label="New folder"
      style={{
        background: "var(--rumik-surface, #fff)",
        border: "1px solid rgba(0,0,0,0.15)",
        borderRadius: 8,
        boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
        left: "50%",
        padding: 16,
        position: "fixed",
        top: "30%",
        transform: "translateX(-50%)",
        width: 320,
        zIndex: 50,
      }}
    >
      <label style={{ display: "block", fontSize: 13, marginBottom: 8 }}>
        Folder name
        <input
          autoFocus
          value={props.name}
          onChange={(event) => props.onName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.onCreate();
            if (event.key === "Escape") props.onCancel();
          }}
          style={{ boxSizing: "border-box", display: "block", font: "inherit", width: "100%" }}
        />
      </label>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
        <button type="button" onClick={props.onCreate}>
          Create
        </button>
      </div>
    </div>
  );
}

function ShareHost(props: {
  workspaceId: string;
  docId: string;
  sourceScopeKey: string;
  teamNames: Record<string, string>;
  onClose(): void;
}) {
  const { workspaceId, docId, sourceScopeKey } = props;
  const actions = useDocsActions(workspaceId);
  const online = useSyncStatus().state !== "offline";
  const grants = useLiveQuery(api.docGrants.listDocGrants, { workspaceId, docId });
  const teams = useLiveQuery(api.teams.listTeams, { workspaceId });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sourceTeamId = sourceScopeKey.slice("team:".length);
  const active = (grants ?? []).filter((grant) => grant.archivedAt === undefined);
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
      grants={active.map((grant) => ({
        id: grant.id,
        teamId: grant.granteeTeamId,
        teamName: props.teamNames[grant.granteeTeamId] ?? "Team",
        role: grant.role,
      }))}
      candidates={(teams ?? [])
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
  explorer,
  onOpen,
}: {
  explorer: ReturnType<typeof useDocsExplorer>;
  onOpen(docId: string): void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const hits = useDocSearch(query);
  const members = useReplicaRows("members");
  const rows = useMemo<KnowledgeBankRow[]>(() => {
    if (explorer.state !== "ready") return [];
    const scopes = new Set(explorer.sections.map((section) => section.scopeKey));
    const names = new Map(
      (members ?? []).map((row) => [row.id, String(row.data.displayName ?? "")]),
    );
    const scopeLabel = (scopeKey: string) =>
      scopeKey === "ws"
        ? "Workspace"
        : scopeKey.startsWith("user:")
          ? "My draft"
          : (explorer.teams.find((team) => `team:${team.id}` === scopeKey)?.name ?? "Team");
    const matching = query.trim() === "" ? null : new Set(hits.map((hit) => hit.id));
    const own = explorer.docs
      .filter((entry) => scopes.has(entry.scopeKey))
      .filter((entry) => matching === null || matching.has(entry.id))
      .map(
        (entry): KnowledgeBankRow => ({
          id: entry.id,
          key: docKey(entry.number),
          title: entry.title,
          status: entry.status,
          scopeLabel: scopeLabel(entry.scopeKey),
          ownerName: names.get(entry.ownerMemberId) ?? "",
          tags: entry.tags,
          ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
        }),
      );
    const needle = query.trim().toLowerCase();
    // The grants to the teams shown here, once per doc: a doc granted to two of the member's teams
    // (or also owned by one of them) is one row, and `key={row.id}` must stay unique.
    const seen = new Set(own.map((row) => row.id));
    const shownTeams = new Set(explorer.teams.map((team) => team.id));
    const shared = explorer.grants
      .filter((grant) => grant.archivedAt === undefined && shownTeams.has(grant.granteeTeamId))
      .filter((grant) => needle === "" || grant.docTitle.toLowerCase().includes(needle))
      .filter((grant) => !seen.has(grant.docId) && seen.add(grant.docId))
      .map(
        (grant): KnowledgeBankRow => ({
          id: grant.docId,
          key: docKey(grant.docNumber),
          title: grant.docTitle,
          status: grant.docStatus,
          scopeLabel: scopeLabel(`team:${grant.granteeTeamId}`),
          ownerName: "",
          tags: [],
          sharedFrom: explorer.teamNames[grant.sourceTeamId] ?? "Team",
        }),
      );
    return [...own, ...shared]
      .filter((row) => status === "" || row.status === status)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [explorer, hits, members, query, status]);
  return (
    <div {...stylex.props(styles.main)}>
      <KnowledgeBankTable
        rows={rows}
        query={query}
        onQueryChange={setQuery}
        statusFilter={status}
        onStatusFilterChange={setStatus}
        onOpen={onOpen}
      />
    </div>
  );
}

type DocViewData = NonNullable<FunctionReturnType<typeof api.docs.getDoc>>;

function DocEditor({
  workspaceId,
  doc,
  explorer,
  inspectorOpen,
  rev,
  onRev,
  onOpenIssue,
}: {
  workspaceId: string;
  doc: DocViewData;
  explorer: ReturnType<typeof useDocsExplorer>;
  inspectorOpen: boolean;
  rev: number | null;
  onRev(rev: number): void;
  onOpenIssue(teamId: string, issueId: string): void;
}) {
  const actions = useDocsActions(workspaceId);
  const client = useConvexClient();
  const online = useSyncStatus().state !== "offline";
  const body = useLiveQuery(api.bodies.getBody, { workspaceId, rootKind: "doc", rootId: doc.id });
  const issues = useReplicaRows("issues");
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const members = useReplicaRows("members");
  const [title, setTitle] = useState(doc.title);
  const [lastTitle, setLastTitle] = useState(doc.title);
  if (doc.title !== lastTitle) {
    setLastTitle(doc.title);
    setTitle(doc.title);
  }
  const [target, setTarget] = useState("ws");
  const [message, setMessage] = useState<string | null>(null);

  // The tabs ask this editor before they unmount it: a switch or a close must not drop typed text.
  const registry = useTabDirtyRegistry();
  const handle = useRef<DescriptionEditorHandle>(null);
  useEffect(
    () =>
      registry?.register({
        isDirty: () => handle.current?.isDirty() ?? false,
        flush: async () => (await handle.current?.flush()) ?? "clean",
      }),
    [registry],
  );

  const bodyData = body as { rev: number; content: unknown } | null | undefined;
  const loadedRev = bodyData === undefined ? undefined : (bodyData?.rev ?? 0);
  useEffect(() => {
    if (loadedRev !== undefined && rev === null) onRev(loadedRev);
  }, [loadedRev, rev, onRev]);

  // Title, properties and Publish are live mutations: offline they are read-only like the body.
  const canWrite = doc.access === "write" && online;
  const readOnlyBody = doc.access === "view" || !online;
  const isDraft = doc.scopeKey.startsWith("user:");
  const ownerName =
    (members ?? []).find((row) => row.id === doc.ownerMemberId)?.data.displayName ?? "";
  const scopeLabel =
    doc.scopeKey === "ws"
      ? "Workspace"
      : isDraft
        ? "My draft"
        : ((explorer.state === "ready"
            ? (explorer.teams.find((team) => `team:${team.id}` === doc.scopeKey)?.name ??
              explorer.teamNames[doc.scopeKey.slice("team:".length)])
            : undefined) ?? "Team");

  const linked = useMemo(
    () =>
      (issues ?? [])
        .filter((row) => row.data.specDocId === doc.id && row.data.archivedAt === undefined)
        .map((row) => ({
          id: row.id,
          key: issueKeyOf(row, workspaces?.[0]) ?? "DRAFT",
          title: String(row.data.title ?? ""),
          teamId: String(row.data.teamId ?? ""),
        })),
    [issues, workspaces, doc.id],
  );
  const teamIds = new Set((teams ?? []).map((team) => team.id));

  const run = async (action: () => Promise<void>, done?: string) => {
    setMessage(null);
    try {
      await action();
      if (done !== undefined) setMessage(done);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  return (
    <div {...stylex.props(styles.split)}>
      <div {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.canvas)}>
          <input
            aria-label="Doc title"
            placeholder="Untitled"
            value={title}
            readOnly={!canWrite}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={() => {
              const next = title.trim();
              if (next === doc.title) return;
              if (next === "") return setTitle(doc.title);
              void run(() => actions.updateDoc(doc.id, { title: next }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") (event.target as HTMLElement).blur();
            }}
            {...stylex.props(styles.title)}
          />
          <DocPropertiesStrip
            status={doc.status}
            onStatusChange={(status) =>
              void run(() =>
                actions.updateDoc(doc.id, {
                  status: status as "draft" | "in_review" | "published" | "deprecated",
                }),
              )
            }
            ownerName={String(ownerName)}
            linkedTicket={
              linked[0] === undefined ? null : { key: linked[0].key, title: linked[0].title }
            }
            scopeLabel={scopeLabel}
            tags={doc.tags}
            onTagsChange={(tags) => void run(() => actions.updateDoc(doc.id, { tags }))}
            readOnly={!canWrite}
          />
          {isDraft && canWrite ? (
            <div {...stylex.props(styles.publishRow)}>
              <span>Publish to</span>
              <NativeSelect
                aria-label="Publish to"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="ws">Workspace</option>
                {(explorer.state === "ready" ? explorer.teams : []).map((team) => (
                  <option key={team.id} value={`team:${team.id}`}>
                    {team.name}
                  </option>
                ))}
              </NativeSelect>
              <button
                type="button"
                onClick={() =>
                  void run(async () => {
                    // Publish restarts the body at revision 1: typed text must be saved first.
                    if ((await handle.current?.flush()) === "blocked") {
                      throw new Error("Save or reload your edits before publishing.");
                    }
                    await actions.publishDoc(doc.id, target);
                  }, "Published")
                }
              >
                Publish
              </button>
            </div>
          ) : null}
          {online ? null : (
            <p {...stylex.props(styles.note)}>Doc bodies are online-only: reconnect to edit.</p>
          )}
          {message === null ? null : (
            <p role="status" {...stylex.props(styles.note)}>
              {message}
            </p>
          )}
          {body === undefined ? (
            <p {...stylex.props(styles.note)}>Loading…</p>
          ) : (
            <DescriptionEditorView
              editorHandleRef={handle}
              onDirtyChange={() => registry?.notify()}
              heading={null}
              ariaLabel="Doc body"
              noun="doc"
              body={bodyData}
              readOnly={readOnlyBody}
              readOnlyNotice={
                doc.access === "view" ? "You can read this doc, not edit it." : undefined
              }
              onNotify={(text) => setMessage(text)}
              onSave={async ({ content, baseRev }) => {
                try {
                  const result = await client.mutation(api.bodies.saveBody, {
                    workspaceId,
                    operationId: newLogicalId(),
                    rootKind: "doc",
                    rootId: doc.id,
                    baseRev,
                    content: content as never,
                  });
                  onRev(result.rev);
                  return { status: "saved", rev: result.rev };
                } catch (error) {
                  if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
                  setMessage(errorMessage(error));
                  return { status: "failed" };
                }
              }}
              onReload={async () => {
                try {
                  // Reload asks the server: the caller discards the typed text when this succeeds.
                  const fresh = (await client.query(api.bodies.getBody, {
                    workspaceId,
                    rootKind: "doc",
                    rootId: doc.id,
                  })) as { rev: number; content: unknown } | null;
                  if (fresh !== null) onRev(fresh.rev);
                  return fresh;
                } catch {
                  return undefined;
                }
              }}
            />
          )}
        </div>
      </div>
      {inspectorOpen ? (
        <DocInspectorDrawer
          outline={extractOutline(bodyData?.content)}
          revision={rev ?? 0}
          syncLabel={online ? "Online" : "Offline"}
          linkedIssues={linked.map((issue) => ({
            id: issue.id,
            key: issue.key,
            title: issue.title,
          }))}
          onOpenIssue={(issueId) => {
            const issue = linked.find((entry) => entry.id === issueId);
            if (issue === undefined || !teamIds.has(issue.teamId)) return;
            onOpenIssue(issue.teamId, issue.id);
          }}
        />
      ) : null}
    </div>
  );
}
