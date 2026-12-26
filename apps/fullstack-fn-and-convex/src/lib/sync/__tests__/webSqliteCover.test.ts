// @vitest-environment node
import { TransportError, type LocalRow } from "@rumik/domain/repositories";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerTransport, World, settle, warmSqlite, type Tab } from "./webSqliteWorld";

const issueRow = (id: string, title = `Issue ${id}`): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title, scopeKey: "team:A", rev: 1, updatedAt: 1 },
});

const write = (tab: Tab, id: string) =>
  tab.engine.write({
    fn: "issues:createIssue",
    args: { id },
    scopeKey: "team:A",
    optimistic: issueRow(id),
    operationId: `op-${id}`,
  });

class TabClient extends ServerTransport {
  able = true;
  constructor() {
    super();
    const answer = this.pull;
    this.pull = (args) =>
      this.able ? answer(args) : Promise.reject(new TransportError("UNAUTHENTICATED", "no token"));
  }
}

type ClientTab = Tab & { transport: TabClient; show(visible: boolean): void };

// A tab loaded before a deploy runs the old code for as long as it stays open. It never hands the
// lead over, so the tab the member is looking at must be able to sync without it.
describe("syncing through a leader that cannot sync and does not let go", () => {
  let world: World;

  beforeEach(async () => {
    await warmSqlite();
    vi.useFakeTimers();
    world = new World();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A leader of a build from before the handover: it has no `canSync` and lost its identity. */
  async function openOldLeader(rows: LocalRow[] = []): Promise<ClientTab> {
    const transport = new TabClient();
    transport.rows = rows.map((row) => row.data);
    const tab = (await world.tab("old", { transport })) as ClientTab;
    transport.able = false;
    void tab.engine.syncOnce();
    await settle();
    return tab;
  }

  async function openTab(name: string, visible = true): Promise<ClientTab> {
    const transport = new TabClient();
    let shown = visible;
    const tab = (await world.tab(name, {
      transport,
      canSync: () => transport.able,
      isVisible: () => shown,
    })) as ClientTab;
    tab.show = (next) => {
      shown = next;
    };
    return tab;
  }

  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
  };

  it("sends what was waiting before the member opened the tab", async () => {
    const old = await openOldLeader();
    await write(old, "1");
    await settle();
    const b = await openTab("B");
    await pass(10_000);

    expect(old.coordinator.role).toBe("leader");
    expect(b.transport.pushed).toEqual(["op-1"]);
    expect(await world.disk().listOutbox()).toEqual([]);
    expect(b.engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect(world.opens).toBe(1);
  });

  it("sends later writes at once and applies what the server changes", async () => {
    await openOldLeader([issueRow("s1")]);
    const b = await openTab("B");
    b.transport.rows = [issueRow("s1").data];
    await pass(10_000);
    await write(b, "1");
    await pass(100);
    expect(b.transport.pushed).toEqual(["op-1"]);

    b.transport.update("s1", "Changed by a teammate");
    b.transport.fireHeads();
    await pass(100);
    const row = await world.disk().getRow("issues", "s1");
    expect(row?.data.title).toBe("Changed by a teammate");
  });

  it("leaves it to the visible tab, and takes over when the member comes to another", async () => {
    const old = await openOldLeader();
    await write(old, "1");
    const b = await openTab("B", false);
    await pass(30_000);
    expect(b.transport.pushed).toEqual([]);

    b.show(true);
    void b.engine.syncOnce();
    await pass(100);
    expect(b.transport.pushed).toEqual(["op-1"]);

    // Once everything is sent, a tab out of sight stops watching the server.
    b.show(false);
    await pass(5_000);
    expect(b.transport.active).toBe(0);
  });

  it("goes back to following when the leader can sync again", async () => {
    const old = await openOldLeader();
    const b = await openTab("B");
    await pass(10_000);
    expect(b.transport.active).toBe(1);

    old.transport.able = true;
    old.engine.stop();
    old.engine.start();
    void old.engine.syncOnce();
    await pass(5_000);
    expect(b.transport.active).toBe(0);
    await write(b, "1");
    await pass(100);
    expect(old.transport.pushed).toEqual(["op-1"]);
    expect(b.transport.pushed).toEqual([]);
  });

  it("does not try when this tab cannot sync either", async () => {
    await openOldLeader();
    const b = await openTab("B");
    b.transport.able = false;
    await write(b, "1");
    await pass(60_000);
    expect(b.transport.active).toBe(0);
    expect(b.engine.getStatus()).toMatchObject({ state: "error", errorCode: "UNAUTHENTICATED" });
  });

  it("leads as usual when the old tab closes while it was covering for it", async () => {
    const old = await openOldLeader();
    const b = await openTab("B");
    await pass(10_000);
    await old.coordinator.close();
    await pass(1_000);
    expect(b.coordinator.role).toBe("leader");
    expect(b.transport.active).toBe(1);
    await write(b, "1");
    await pass(100);
    expect(b.transport.pushed).toEqual(["op-1"]);
    expect(b.degraded).toEqual([]);
  });
});
