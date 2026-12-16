import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { buildImportDestinations, compactTree, filterTree } from "@rumik/domain/docs";
import type { ExplorerSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { DocsExplorerSidebar, MarkdownImportDialog, useCommandHandler } from "@rumik/web-ui";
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
 * The Docs Explorer: the one contextual sidebar Docs swaps in for the workspace sidebar. Inbox is
 * the number of docs waiting in review; Agents is the number of live issue leases. "Search documents"
 * in the command menu searches titles, `⌘\` hides the sidebar.
 */
export function DocsSidebar({ slug, workspaceId, teamKey }: Props) {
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
  const [hidden, setHidden] = useState(false);
  const [importing, setImporting] = useState(false);
  const online = useOnline();
  // The ids of an import row live as long as the sidebar, so retrying a failed file replays it.
  const importIds = useRef(
    new Map<string, { docId: string; operationId: string; bodyOperationId: string }>(),
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === "\\") {
        event.preventDefault();
        setHidden((current) => !current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // ⌘K belongs to the global command menu; its "Search documents" lands here.
  useCommandHandler("search-docs", () => setSearching(true));

  const sections = useMemo(() => {
    if (explorer.state !== "ready") return [];
    return explorer.sections.map((section: ExplorerSection) => {
      const filtered = filterTree(section.nodes, filter);
      return { ...section, nodes: compact ? compactTree(filtered) : filtered };
    });
  }, [explorer, filter, compact]);

  const importDestinations = useMemo(
    () =>
      explorer.state === "ready" ? buildImportDestinations(explorer.sections, explorer.teams) : [],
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

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  if (hidden) return null;
  return (
    <>
      <DocsExplorerSidebar
        sections={sections}
        selectedDocId={search.doc ?? null}
        filter={filter}
        onFilterChange={setFilter}
        compact={compact}
        onCompactChange={(value) => {
          setCompact(value);
          localStorage.setItem(COMPACT_KEY, value ? "1" : "0");
        }}
        backHref={`/w/${slug}`}
        onBack={() => void navigate({ to: "/w/$slug", params: { slug } })}
        inboxCount={inboxCount}
        agentsCount={agentsCount}
        onOpenInbox={() => void goDocs({ tab: "table" })}
        onOpenAgents={() => void navigate({ to: "/w/$slug/settings/agents", params: { slug } })}
        onOpenSearch={() => setSearching(true)}
        onSelectDoc={(docId) => void goDocs({ doc: docId, tab: "editor" })}
        onNewDoc={(target) =>
          void run(async () => {
            const docId = await actions.createDoc(target);
            await goDocs({ doc: docId, tab: "editor" });
          })
        }
        onNewFolder={(target) => {
          const name = window.prompt("Folder name")?.trim();
          if (name === undefined || name === "") return;
          void run(() => actions.createFolder({ ...target, name }));
        }}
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
        onSelect={(docId) => {
          setSearching(false);
          void goDocs({ doc: docId, tab: "editor" });
        }}
      />
    </>
  );
}
