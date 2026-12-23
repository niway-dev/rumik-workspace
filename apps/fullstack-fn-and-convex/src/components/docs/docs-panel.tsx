import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  buildImportDestinations,
  canCompactTree,
  compactTree,
  defaultNewDocSection,
  docKey,
  filterTree,
  recentDocs,
} from "@rumik/domain/docs";
import type { ExplorerSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  DocsExplorerSidebar,
  MarkdownImportDialog,
  markNewDocFocus,
  useCommandHandler,
} from "@rumik/web-ui";
import { useDocsExplorer, useReplicaRows } from "@rumik/sync-react";

import { DocSearchDialog } from "@/components/docs/doc-search-dialog";
import { useDocsActions } from "@/components/docs/use-docs-actions";
import { errorMessage } from "@/lib/convex-errors";
import { parseDocsSearch } from "@/lib/docs/docs-nav";
import { useOnline } from "@/lib/docs/use-online";
import { useDocsNavigate } from "@/lib/docs/use-docs-navigate";
import { useTeamByKey } from "@/hooks/use-workspace";

const COMPACT_KEY = "rumik.docs.compact";

type Props = { slug: string; workspaceId: string; teamKey?: string };

/**
 * The Docs Explorer, rendered in the shared navigation panel when the rail is on Docs. Inbox is
 * the number of docs waiting in review; Agents is the number of live issue leases. "Search
 * documents" in the command menu searches titles. `⌘\` hides the whole panel (the shell owns that
 * key), and the explorer stays mounted so `C` still creates a doc.
 */
export function DocsPanel({ slug, workspaceId, teamKey }: Props) {
  const navigate = useNavigate();
  const goDocs = useDocsNavigate(slug, teamKey);
  const actions = useDocsActions(workspaceId);
  const search = parseDocsSearch(useSearch({ strict: false }) as Record<string, unknown>);
  const team = useTeamByKey(workspaceId, teamKey ?? "", { fromReplica: true });
  const teamId = teamKey !== undefined && team.status === "ready" ? team.teamId : undefined;
  const explorer = useDocsExplorer(teamId === undefined ? {} : { teamId });
  const leases = useReplicaRows("issueLeases");

  const [filter, setFilter] = useState("");
  const [compact, setCompact] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem(COMPACT_KEY) === "1",
  );
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const online = useOnline();
  // The ids of an import row live as long as the sidebar, so retrying a failed file replays it.
  const importIds = useRef(
    new Map<string, { docId: string; operationId: string; bodyOperationId: string }>(),
  );

  // ⌘K belongs to the global command menu; its "Search documents" lands here, as do the landing
  // view's Search docs and Import .md.
  useCommandHandler("search-docs", () => setSearching(true));
  useCommandHandler("import-doc", () => setImporting(true));

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // A new doc is created where the user works (the team on a team's docs, else Drafts), the
  // filter is cleared so the doc is not hidden, and the editor focuses its title on arrival.
  // A second press (or click) while the first create is in flight is ignored: one press, one doc.
  const creatingDoc = useRef(false);
  const createDocAt = (target: { scopeKey: string; folderId?: string }) => {
    if (creatingDoc.current) return;
    creatingDoc.current = true;
    void run(async () => {
      try {
        setFilter("");
        const docId = await actions.createDoc(target);
        markNewDocFocus(docId);
        await goDocs({ doc: docId, tab: "editor" });
      } finally {
        creatingDoc.current = false;
      }
    });
  };
  // On a team's docs the explorer lists every team until the open one resolves; a section is only
  // picked once it is filtered to that team, so a doc never lands in another team by accident.
  const newDocSection =
    explorer.state === "ready" && (teamKey === undefined || teamId !== undefined)
      ? defaultNewDocSection(explorer.sections, { inTeam: teamKey !== undefined })
      : undefined;
  // `C` and "Create new doc" can arrive before the explorer has loaded: the request waits for it.
  const waitingForNewDoc = useRef(false);
  useCommandHandler("new-doc", () => {
    if (newDocSection === undefined) {
      waitingForNewDoc.current = true;
      return;
    }
    createDocAt({ scopeKey: newDocSection.scopeKey });
  });
  useEffect(() => {
    if (!waitingForNewDoc.current || newDocSection === undefined) return;
    waitingForNewDoc.current = false;
    createDocAt({ scopeKey: newDocSection.scopeKey });
  }, [newDocSection?.scopeKey]);

  const sections = useMemo(() => {
    if (explorer.state !== "ready") return [];
    return explorer.sections.map((section: ExplorerSection) => {
      const filtered = filterTree(section.nodes, filter);
      return { ...section, nodes: compact ? compactTree(filtered) : filtered };
    });
  }, [explorer, filter, compact]);
  // The toggle is drawn only when the tree, or what the filter leaves of it, has a chain to join.
  const canCompact =
    explorer.state === "ready" &&
    explorer.sections.some(
      (section) =>
        canCompactTree(section.nodes) || canCompactTree(filterTree(section.nodes, filter)),
    );

  const importDestinations = useMemo(
    () =>
      explorer.state === "ready" ? buildImportDestinations(explorer.sections, explorer.teams) : [],
    [explorer],
  );

  const recent = useMemo(
    () =>
      explorer.state === "ready"
        ? recentDocs(explorer.docs).map((doc) => ({
            id: doc.id,
            key: docKey(doc.number),
            title: doc.title,
          }))
        : [],
    [explorer],
  );

  const inboxCount =
    explorer.state === "ready"
      ? explorer.docs.filter((doc) => doc.status === "in_review").length
      : 0;
  const now = Date.now();
  const agentsCount = (leases ?? []).filter((row) => {
    const holder = row.data.holder as { expiresAt?: unknown } | null | undefined;
    return typeof holder?.expiresAt === "number" && holder.expiresAt > now;
  }).length;

  return (
    <>
      <DocsExplorerSidebar
        sections={sections}
        selectedDocId={search.doc ?? null}
        {...(explorer.state === "ready"
          ? { headline: { detail: `${teamKey ?? "Workspace"} · ${explorer.docs.length}` } }
          : {})}
        filter={filter}
        onFilterChange={setFilter}
        compact={compact}
        canCompact={canCompact}
        onCompactChange={(value) => {
          setCompact(value);
          localStorage.setItem(COMPACT_KEY, value ? "1" : "0");
        }}
        inPanel
        inboxCount={inboxCount}
        agentsCount={agentsCount}
        onOpenInbox={() => void goDocs({ tab: "table" })}
        onOpenAgents={() => void navigate({ to: "/w/$slug/settings/agents", params: { slug } })}
        onExplainScopes={() =>
          void navigate({ to: "/w/$slug/workspace", params: { slug }, hash: "where-things-live" })
        }
        onOpenSearch={() => setSearching(true)}
        onSelectDoc={(docId) => void goDocs({ doc: docId, tab: "editor" })}
        {...(newDocSection === undefined ? {} : { newDocScopeKey: newDocSection.scopeKey })}
        onNewDoc={createDocAt}
        onCreateFolder={(target, name) => void run(() => actions.createFolder({ ...target, name }))}
        onImport={() => setImporting(true)}
      />
      <MarkdownImportDialog
        open={importing}
        onOpenChange={setImporting}
        destinations={importDestinations}
        online={online}
        onImportFile={async (item) => {
          let ids = importIds.current.get(item.entryId);
          if (ids === undefined) {
            ids = {
              docId: newLogicalId(),
              operationId: newLogicalId(),
              bodyOperationId: newLogicalId(),
            };
            importIds.current.set(item.entryId, ids);
          }
          try {
            await actions.importDoc({
              ids,
              scopeKey: item.scopeKey,
              ...(item.folderId === undefined ? {} : { folderId: item.folderId }),
              title: item.fields.title,
              ...(item.fields.status === undefined
                ? {}
                : {
                    status: item.fields.status as
                      | "draft"
                      | "in_review"
                      | "published"
                      | "deprecated",
                  }),
              ...(item.fields.tags === undefined ? {} : { tags: item.fields.tags }),
              content: item.content,
            });
          } catch (error) {
            // The dialog shows the row's reason; keep the ids so a retry replays the same call.
            throw new Error(errorMessage(error));
          }
        }}
      />
      <DocSearchDialog
        open={searching}
        onOpenChange={setSearching}
        recentDocs={recent}
        onSelect={(docId) => {
          setSearching(false);
          void goDocs({ doc: docId, tab: "editor" });
        }}
      />
    </>
  );
}
