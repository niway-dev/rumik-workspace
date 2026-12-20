import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  renderInSync,
  row,
  seedWarmTeam,
} from "../../issues/__tests__/replicaFixtures";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ buildLocation: () => ({ href: "/w/acme/team/CORE/issues" }) }),
  Link: ({ children }: { children?: ReactNode }) => <a href="/x">{children}</a>,
}));

import { PrivateDraftEntry } from "../private-draft-entry";

const USER_SCOPE = "user:m1";
const live = [{ teamId: TEAM_ID, key: "CORE" }];

async function seed(extra: ReturnType<typeof row>[]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], USER_SCOPE);
  await store.applyBatch({ upserts: extra, deletes: [] });
  return store;
}

const changeset = row("changesets", "c1", USER_SCOPE, {
  status: "open",
  name: "Draft 2026-12-11",
  opCount: 0,
  updatedAt: 10,
});
const op = (id: string, seq: number) =>
  row("changesetOps", id, USER_SCOPE, {
    changesetId: "c1",
    seq,
    opType: "create",
    targetKind: "issue",
    targetId: `d${seq}`,
    targetScopeKey: TEAM_SCOPE,
    patch: { title: `Idea ${seq}` },
  });

describe("the open private draft in the panel foot (AC16 of the scoped data model)", () => {
  it("lists the open draft from the replica, counted by its ops, linking to its team's issues", async () => {
    renderInSync(
      <PrivateDraftEntry slug="acme" liveTeams={live} />,
      await seed([changeset, op("o1", 1), op("o2", 2)]),
    );

    expect(await screen.findByText("Private drafts")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Draft 2026-12-11/ });
    expect(link).toHaveAttribute("href", "/w/acme/team/CORE/issues");
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("finds the draft's team in the replica while listTeams has not answered", async () => {
    renderInSync(
      <PrivateDraftEntry slug="acme" liveTeams={undefined} />,
      await seed([
        row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
        changeset,
        op("o1", 1),
      ]),
    );

    expect(await screen.findByText("Private drafts")).toBeInTheDocument();
  });

  it("shows nothing for a draft with no ops", async () => {
    const { container } = renderInSync(
      <PrivateDraftEntry slug="acme" liveTeams={live} />,
      await seed([changeset]),
    );

    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText("Private drafts")).not.toBeInTheDocument();
  });
});
