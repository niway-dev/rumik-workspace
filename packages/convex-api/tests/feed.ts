import { newLogicalId } from "@rumik/domain/scope";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

export const code = (c: string) => ({ data: { code: c } });

type Caller = ReturnType<ReturnType<typeof newTest>["withIdentity"]>;

/** A seeded workspace with the feed's callers: `pull`, `heads`, `bootstrap`, `fetch` and `issue`. */
export async function feedSetup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) => t.withIdentity(p.identity);
  const olivia = as(s.olivia);

  const heads = (who: Caller) => who.query(api.sync.syncHeads, w);
  const pull = (who: Caller, clientAccessVersion: number, cursors: Record<string, number>) =>
    who.query(api.sync.syncPull, { ...w, clientAccessVersion, cursors });
  const bootstrap = (
    who: Caller,
    scopeKey: string,
    page?: { tableIndex: number; cursor: string | null },
  ) => who.query(api.sync.bootstrapScope, { ...w, scopeKey, page });
  const fetchRoot = (who: Caller, rootKind: string, rootId: string) =>
    who.query(api.sync.fetchRoot, { ...w, rootKind, rootId });
  const issue = async (who: Caller, teamId: string, extra: Record<string, unknown> = {}) => {
    const issueId = newLogicalId();
    await who.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title: "An issue",
      ...extra,
    });
    return issueId;
  };
  const operations = () => t.run((ctx) => ctx.db.query("operations").collect());
  /** Every row of one scope through `bootstrapScope`, following `next` to the end. */
  const bootstrapAll = async (who: Caller, scopeKey: string) => {
    const rows: { table: string; row: Record<string, unknown> }[] = [];
    let page: { tableIndex: number; cursor: string | null } | undefined;
    let startSeq: number | undefined;
    do {
      const result = await bootstrap(who, scopeKey, page);
      startSeq ??= result.startSeq;
      rows.push(...result.rows);
      page = result.next ?? undefined;
    } while (page !== undefined);
    return { startSeq: startSeq!, rows };
  };

  return {
    t,
    s,
    w,
    as,
    olivia,
    heads,
    pull,
    bootstrap,
    bootstrapAll,
    fetchRoot,
    issue,
    operations,
  };
}
