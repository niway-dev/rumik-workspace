import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  buildImportDestinations,
  canCompactTree,
  compactTree,
  defaultNewDocSection,
} from "@rumik/domain/docs";
import type { ExplorerSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  DocsExplorerSidebar,
  MarkdownImportDialog,
  currentOs,
  markNewDocFocus,
  shortcutKeysLabel,
  useCommandHandler,
  useCommandRegistry,
  useDocsTreePreferences,
} from "@rumik/web-ui";
import { useDocsExplorer, useReplicaRows } from "@rumik/sync-react";

import { useDocsActions } from "@/components/docs/use-docs-actions";
import { errorMessage } from "@/lib/convex-errors";
import { parseDocsSearch } from "@/lib/docs/docs-nav";
import { useOnline } from "@/lib/docs/use-online";
import { useDocsNavigate } from "@/lib/docs/use-docs-navigate";
import { useTeamByKey } from "@/hooks/use-workspace";

type Props = { slug: string; workspaceId: string; teamKey?: string };

/**
 * The Docs Explorer, rendered in the shared navigation panel when the rail is on Docs. Inbox is
 * the number of docs waiting in review; Agents is the number of live issue leases. The command
 * menu searches doc titles. `⌘\` hides the whole panel (the shell owns that key), and the
 * explorer stays mounted so `C` still creates a doc.
 */
export function DocsPanel({ slug, workspaceId, teamKey }: Props) {
  const navigate = useNavigate();
  const goDocs = useDocsNavigate(slug, teamKey);
  const actions = useDocsActions(workspaceId);
  const registry = useCommandRegistry();
  const search = parseDocsSearch(useSearch({ strict: false }) as Record<string, unknown>);
  const team = useTeamByKey(workspaceId, teamKey ?? "", { fromReplica: true });
  const teamId = teamKey !== undefined && team.status === "ready" ? team.teamId : undefined;
  const { compact, setCompact, sort, setSort } = useDocsTreePreferences();
  const explorer = useDocsExplorer(teamId === undefined ? { sort } : { teamId, sort });
  const leases = useReplicaRows("issueLeases");

  const [importing, setImporting] = useState(false);
  const online = useOnline();
  // The ids of an import row live as long as the sidebar, so retrying a failed file replays it.
  const importIds = useRef(
    new Map<string, { docId: string; operationId: string; bodyOperationId: string }>(),
  );

  // The landing view's Import .md lands here.
  useCommandHandler("import-doc", () => setImporting(true));

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // A new doc is created where the user works (the team on a team's docs, else Drafts), and the
  // editor focuses its title on arrival.
  // A second press (or click) while the first create is in flight is ignored: one press, one doc.
  const creatingDoc = useRef(false);
  const createDocAt = (target: { scopeKey: string; folderId?: string }) => {
    if (creatingDoc.current) return;
    creatingDoc.current = true;
    void run(async () => {
      try {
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
    if (!compact) return explorer.sections;
    return explorer.sections.map((section: ExplorerSection) => ({
      ...section,
      nodes: compactTree(section.nodes),
    }));
  }, [explorer, compact]);
  // The option is offered only when the tree has a chain to join.
  const canCompact =
    explorer.state === "ready" &&
    explorer.sections.some((section) => canCompactTree(section.nodes));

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

  return (
    <>
      <DocsExplorerSidebar
        sections={sections}
        selectedDocId={search.doc ?? null}
        {...(explorer.state === "ready"
          ? { headline: { detail: `${teamKey ?? "Workspace"} · ${explorer.docs.length}` } }
          : {})}
        onGoHome={() => void goDocs({})}
        compact={compact}
        canCompact={canCompact}
        onCompactChange={setCompact}
        sort={sort}
        onSortChange={setSort}
        inPanel
        inboxCount={inboxCount}
        agentsCount={agentsCount}
        onOpenInbox={() => void goDocs({ tab: "table" })}
        onOpenAgents={() => void navigate({ to: "/w/$slug/settings/agents", params: { slug } })}
        onExplainScopes={() =>
          void navigate({ to: "/w/$slug/workspace", params: { slug }, hash: "where-things-live" })
        }
        onOpenSearch={() => void registry?.request("open-command-menu", { wait: false })}
        searchKeys={shortcutKeysLabel("commandMenu", "web", currentOs())}
        onOpenTable={() => void goDocs({ tab: "table" })}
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
    </>
  );
}
