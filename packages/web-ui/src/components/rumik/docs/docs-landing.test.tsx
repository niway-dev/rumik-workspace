import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DocRow, ExplorerSection } from "@rumik/domain/docs";
import { DocsLanding, type DocsLandingExplorer, type DocsLandingProps } from "./docs-landing";

const NOW = 1_000_000_000_000;

const doc = (number: number, scopeKey: string, title: string, minutesAgo: number): DocRow => ({
  id: `d${number}`,
  number,
  scopeKey,
  title,
  status: "draft",
  ownerMemberId: "m1",
  tags: [],
  updatedAt: NOW - minutesAgo * 60_000,
});

const node = (number: number) => ({
  kind: "doc" as const,
  id: `d${number}`,
  label: "",
  key: `DOC-${number}`,
  status: "draft",
});

const section = (scopeKey: string, numbers: number[]): ExplorerSection => ({
  kind: scopeKey === "ws" ? "workspace" : "team",
  title: scopeKey,
  scopeKey,
  nodes: numbers.map(node),
});

const ready = (docs: DocRow[], sections: ExplorerSection[]): DocsLandingExplorer => ({
  state: "ready",
  docs,
  sections,
  teams: [{ id: "T", name: "Web" }],
});

const withDocs = ready(
  [
    doc(1, "ws", "Onboarding guide", 180),
    doc(2, "team:T", "", 5),
    doc(3, "user:M", "Private notes", 60 * 48),
  ],
  [section("ws", [1]), section("team:T", [2]), section("user:M", [3])],
);

function landing(props: Partial<DocsLandingProps> = {}) {
  const handlers = {
    onNewDoc: vi.fn(),
    onImport: vi.fn(),
    onSearch: vi.fn(),
    onOpen: vi.fn(),
  };
  render(
    <DocsLanding
      explorer={withDocs}
      offline={false}
      newMenuKeys="N"
      commandMenuKeys="Ctrl K"
      now={NOW}
      {...handlers}
      {...props}
    />,
  );
  return { ...handlers, user: userEvent.setup() };
}

const recentRows = () =>
  within(screen.getByRole("list", { name: "Recently updated" })).getAllByRole("button");

describe("DocsLanding", () => {
  it("shows a quiet placeholder while the explorer is syncing, and nothing to click", () => {
    landing({ explorer: { state: "syncing" } });
    expect(screen.getByRole("status")).toHaveTextContent("Loading docs");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("offers New doc, Import and Search, and lists the latest updated docs", async () => {
    const { user, onNewDoc, onImport, onSearch, onOpen } = landing();
    expect(screen.getByRole("heading", { level: 1, name: "Docs" })).toBeInTheDocument();
    expect(recentRows().map((row) => row.textContent)).toEqual([
      "UntitledDOC-2Web5 min ago",
      "Onboarding guideDOC-1Workspace3 h ago",
      "Private notesDOC-3Private2 d ago",
    ]);
    await user.click(screen.getByRole("button", { name: "New doc" }));
    await user.click(screen.getByRole("button", { name: "Import .md" }));
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    await user.click(recentRows()[1]!);
    expect(onNewDoc).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("d1");
  });

  it("names the shortcuts that exist", () => {
    landing();
    expect(screen.getByText(/opens the New menu/)).toHaveTextContent(
      "N opens the New menu · Ctrl K finds any doc",
    );
  });

  it("lists at most eight docs, and only those the explorer shows", () => {
    const docs = Array.from({ length: 10 }, (_, i) => doc(i + 1, "ws", `Doc ${i + 1}`, i));
    landing({
      explorer: ready(
        [...docs, doc(11, "team:other", "Elsewhere", 0)],
        [
          section(
            "ws",
            docs.map((entry) => entry.number),
          ),
        ],
      ),
    });
    expect(recentRows()).toHaveLength(8);
    expect(screen.queryByText("Elsewhere")).toBeNull();
  });

  it("explains what Docs is for when there is no doc at all", async () => {
    const { user, onNewDoc, onImport } = landing({ explorer: ready([], [section("ws", [])]) });
    expect(screen.getByRole("heading", { name: "Write your first doc" })).toBeInTheDocument();
    expect(screen.getByText(/specs, decisions and notes/i)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Recently updated" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create your first doc" }));
    await user.click(screen.getByRole("button", { name: "Import .md" }));
    expect(onNewDoc).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("does not call a workspace empty when its only doc is shared with the team", () => {
    const shared: ExplorerSection = {
      kind: "shared",
      title: "SHARED WITH WEB",
      scopeKey: "team:T",
      nodes: [
        {
          kind: "shared",
          id: "d9",
          label: "Ops policy",
          key: "DOC-9",
          status: "published",
          number: 9,
          role: "view",
          sourceLabel: "Ops (shared)",
        },
      ],
    };
    landing({ explorer: ready([], [shared]) });
    expect(screen.getByRole("heading", { level: 1, name: "Docs" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Recently updated" })).toBeNull();
  });

  it("disables New doc and Import offline, and says why", async () => {
    const { user, onNewDoc, onSearch } = landing({ offline: true });
    const create = screen.getByRole("button", { name: "New doc" });
    expect(create).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import .md" })).toBeDisabled();
    const reason = screen.getByText(/You are offline/);
    expect(create).toHaveAccessibleDescription(reason.textContent!);
    await user.click(screen.getByRole("button", { name: "Search docs" }));
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onNewDoc).not.toHaveBeenCalled();
  });

  it("disables the first doc's actions offline too", () => {
    landing({ explorer: ready([], [section("ws", [])]), offline: true });
    expect(screen.getByRole("button", { name: "Create your first doc" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import .md" })).toBeDisabled();
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
  });
});
