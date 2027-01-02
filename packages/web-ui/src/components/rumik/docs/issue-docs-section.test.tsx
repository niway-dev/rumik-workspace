import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SpecDocCandidate } from "@rumik/domain/docs";
import { IssueDocsSection, type IssueDocsSectionProps } from "./issue-docs-section";

const candidate = (
  id: string,
  title: string,
  extra: Partial<SpecDocCandidate> = {},
): SpecDocCandidate => ({
  id,
  key: `DOC-${id.replace(/\D/g, "") || "1"}`,
  title,
  source: "team",
  teamId: "t1",
  folderPath: ["Specs"],
  tags: [],
  ...extra,
});

const candidates: SpecDocCandidate[] = [
  candidate("d1", "Tiered sync", { folderPath: ["Specs"] }),
  candidate("d2", "Why we left CRDTs", { folderPath: ["ADRs"] }),
  candidate("d3", "Conflict policy", { folderPath: ["Specs"] }),
  candidate("d4", "Sync states and messages", {
    source: "shared",
    teamId: "t2",
    folderPath: [],
  }),
  candidate("d5", "Handbook", {
    source: "workspace",
    teamId: undefined,
    folderPath: ["Handbook"],
  }),
  candidate("d6", "Nested", { folderPath: ["Specs", "Sync"] }),
  candidate("d7", "No folder", { folderPath: [] }),
  candidate("d8", "Workspace root", {
    source: "workspace",
    teamId: undefined,
    folderPath: [],
  }),
];

const teamNames = { t1: "Dev", t2: "Design" };

const renderSection = (props: Partial<IssueDocsSectionProps> = {}) =>
  render(
    <IssueDocsSection
      specDocId={null}
      docIds={[]}
      candidates={candidates}
      teamNames={teamNames}
      {...props}
    />,
  );

describe("IssueDocsSection", () => {
  it("shows the empty line and no box with zero documents", () => {
    renderSection();
    expect(screen.getByRole("heading", { name: "Documents" })).toBeInTheDocument();
    expect(
      screen.getByText("Nothing attached yet. Add a spec so people and agents know what to build."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
  });

  it("shows one document as the same row that opens, never a selector", () => {
    const onOpenDoc = vi.fn();
    renderSection({
      specDocId: "d1",
      docIds: [],
      onOpenDoc,
      docHref: (id) => `/docs/${id}`,
    });
    expect(screen.getByRole("heading", { name: "Documents" })).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    const row = screen.getByRole("link", { name: /^Tiered sync/ });
    expect(row).toHaveAttribute("href", "/docs/d1");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("orders the spec first and the rest in the order added, with their locations", () => {
    renderSection({
      specDocId: "d2",
      docIds: ["d1", "d4", "d5", "d6"],
      docHref: (id) => `/docs/${id}`,
    });
    const links = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("target") === null);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/docs/d2",
      "/docs/d1",
      "/docs/d4",
      "/docs/d5",
      "/docs/d6",
    ]);
    expect(screen.getByText("Dev / ADRs")).toBeInTheDocument();
    expect(screen.getByText("Dev / Specs")).toBeInTheDocument();
    expect(screen.getByText("from Design")).toBeInTheDocument();
    expect(screen.getByText("Workspace / Handbook")).toBeInTheDocument();
    expect(screen.getByText("Dev / Specs / Sync")).toBeInTheDocument();
  });

  it("shows only the team or Workspace for a document without a folder", () => {
    renderSection({
      specDocId: "d7",
      docIds: ["d8"],
      docHref: (id) => `/docs/${id}`,
    });
    expect(screen.getByText("Dev")).toBeInTheDocument();
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  it("shows all five, and from six shows four with Show N more", async () => {
    const five = ["d1", "d2", "d3", "d4", "d5"];
    const { rerender } = renderSection({
      specDocId: "d1",
      docIds: five.slice(1),
      docHref: (id) => `/docs/${id}`,
    });
    const mainLinks = () =>
      screen.getAllByRole("link").filter((link) => link.getAttribute("target") === null);
    expect(mainLinks()).toHaveLength(5);
    expect(mainLinks().some((link) => link.textContent?.includes("Handbook"))).toBe(true);
    expect(screen.queryByRole("button", { name: /Show .* more/ })).toBeNull();

    const six = [...five, "d6"];
    rerender(
      <IssueDocsSection
        specDocId="d1"
        docIds={six.slice(1)}
        candidates={candidates}
        teamNames={teamNames}
        docHref={(id) => `/docs/${id}`}
      />,
    );
    expect(screen.queryByText("Nested")).toBeNull();
    expect(
      within(screen.getByRole("list")).getByRole("button", { name: "Show 2 more" }),
    ).toBeInTheDocument();
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(
      within(items[items.length - 1]!).getByRole("button", { name: "Show 2 more" }),
    ).toBeInTheDocument();

    const seven = [...six, "d7"];
    rerender(
      <IssueDocsSection
        specDocId="d1"
        docIds={seven.slice(1)}
        candidates={candidates}
        teamNames={teamNames}
        docHref={(id) => `/docs/${id}`}
      />,
    );
    expect(screen.queryByText("No folder")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(screen.getByText("No folder")).toBeInTheDocument();
    expect(mainLinks()).toHaveLength(7);
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.queryByRole("button", { name: /Show .* more/ })).toBeNull();
  });

  it("still opens a linked document that is not among the candidates", () => {
    const onOpenDoc = vi.fn();
    renderSection({
      specDocId: "gone",
      docIds: ["d1"],
      onOpenDoc,
      docHref: (id) => `/docs/${id}`,
    });
    const link = screen.getByRole("link", { name: /^A document you cannot read here/ });
    expect(link).toHaveAttribute("href", "/docs/gone");
    fireEvent.click(link);
    expect(onOpenDoc).toHaveBeenCalledWith("gone", { newTab: false });
  });

  it("renders links on the web: plain click navigates in the app, modified and middle are the browser's", () => {
    const onOpenDoc = vi.fn();
    renderSection({
      specDocId: "d1",
      docIds: ["d2"],
      onOpenDoc,
      docHref: (id) => `/docs/${id}`,
    });
    const link = screen.getByRole("link", { name: /^Tiered sync/ });
    const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: false });

    const command = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    link.dispatchEvent(command);
    expect(command.defaultPrevented).toBe(false);
    expect(onOpenDoc).toHaveBeenCalledTimes(1);

    const middle = new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(false);
    expect(onOpenDoc).toHaveBeenCalledTimes(1);
  });

  it("renders buttons on the desktop and reports newTab for click, Cmd-click, middle click and arrow", () => {
    const onOpenDoc = vi.fn();
    renderSection({ specDocId: "d1", docIds: ["d2"], onOpenDoc });
    const row = screen.getByRole("button", { name: /^Tiered sync/ });
    fireEvent.click(row);
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: false });

    fireEvent.click(row, { metaKey: true });
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: true });

    const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    row.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: true });

    fireEvent.click(screen.getByRole("button", { name: "Open Tiered sync in a new tab" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: true });
  });

  it("keeps the arrow a target=_blank link on the web", () => {
    const onOpenDoc = vi.fn();
    renderSection({
      specDocId: "d1",
      docIds: [],
      onOpenDoc,
      docHref: (id) => `/docs/${id}`,
    });
    const arrow = screen.getByRole("link", { name: "Open Tiered sync in a new tab" });
    expect(arrow).toHaveAttribute("href", "/docs/d1");
    expect(arrow).toHaveAttribute("target", "_blank");
    expect(arrow).toHaveAttribute("rel", "noopener noreferrer");
    expect(onOpenDoc).not.toHaveBeenCalled();
  });

  it("opens the row menu with Use as spec or Stop using as spec, open and remove", async () => {
    const user = userEvent.setup();
    const onOpenDoc = vi.fn();
    const onSave = vi.fn();
    renderSection({
      specDocId: "d1",
      docIds: ["d2", "d3"],
      onOpenDoc,
      onSave,
      docHref: (id) => `/docs/${id}`,
    });
    const attachment = screen.getByRole("link", { name: /^Why we left CRDTs/ });
    expect(attachment).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Actions for Why we left CRDTs" }));
    expect(await screen.findByRole("menuitem", { name: "Use as spec" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open in a new tab" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Use as spec" }));
    expect(onSave).toHaveBeenLastCalledWith({ specDocId: "d2", docIds: ["d1", "d3"] });

    await user.click(screen.getByRole("button", { name: "Actions for Tiered sync" }));
    expect(await screen.findByRole("menuitem", { name: "Stop using as spec" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Stop using as spec" }));
    expect(onSave).toHaveBeenLastCalledWith({
      specDocId: null,
      docIds: ["d1", "d2", "d3"],
    });

    await user.click(screen.getByRole("button", { name: "Actions for Conflict policy" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from issue" }));
    expect(onSave).toHaveBeenLastCalledWith({ docIds: ["d2"] });

    await user.click(screen.getByRole("button", { name: "Actions for Why we left CRDTs" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith("d2", { newTab: false });

    await user.click(screen.getByRole("button", { name: "Actions for Why we left CRDTs" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open in a new tab" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith("d2", { newTab: true });
  });

  it("disables Stop using as spec when keeping the spec attached would exceed docIds", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const twenty = Array.from({ length: 20 }, (_, index) => `x${index + 1}`);
    renderSection({ specDocId: "d1", docIds: twenty, onSave });
    await user.click(screen.getByRole("button", { name: "Actions for Tiered sync" }));
    const stop = await screen.findByRole("menuitem", { name: "Stop using as spec" });
    expect(stop).toHaveAttribute("aria-disabled", "true");
    await user.click(stop);
    expect(onSave).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Actions for Tiered sync" }));
    await user.keyboard("{Escape}");
  });

  it("offers Stop using as spec when one slot is left for the spec", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const nineteen = Array.from({ length: 19 }, (_, index) => `x${index + 1}`);
    renderSection({ specDocId: "d1", docIds: nineteen, onSave });
    await user.click(screen.getByRole("button", { name: "Actions for Tiered sync" }));
    const stop = await screen.findByRole("menuitem", { name: "Stop using as spec" });
    expect(stop).not.toHaveAttribute("aria-disabled", "true");
    await user.click(stop);
    expect(onSave).toHaveBeenCalledWith({ specDocId: null, docIds: ["d1", ...nineteen] });
  });

  it("adds a document through the dialog", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderSection({ specDocId: "d1", docIds: [], onSave });
    await user.click(screen.getByRole("button", { name: "Add document" }));
    await user.click(await screen.findByRole("option", { name: /Why we left CRDTs/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    expect(onSave).toHaveBeenCalledWith({ docIds: ["d2"] });
  });

  it("makes the first ticked document the spec when the issue has none", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    renderSection({ specDocId: null, docIds: [], onSave });
    await user.click(screen.getByRole("button", { name: "Add document" }));
    await user.click(await screen.findByRole("option", { name: /Tiered sync/ }));
    await user.click(screen.getByRole("option", { name: /Why we left CRDTs/ }));
    await user.click(screen.getByRole("button", { name: "Add 2 documents" }));
    expect(onSave).toHaveBeenCalledWith({ specDocId: "d1", docIds: ["d2"] });
  });

  it("keeps documents open when read-only and turns changing off", async () => {
    const user = userEvent.setup();
    const onOpenDoc = vi.fn();
    const onSave = vi.fn();
    renderSection({
      specDocId: "d1",
      docIds: ["d2"],
      readOnly: true,
      onOpenDoc,
      onSave,
      docHref: (id) => `/docs/${id}`,
    });
    expect(screen.getByRole("button", { name: "Add document" })).toBeDisabled();
    fireEvent.click(screen.getByRole("link", { name: /^Tiered sync/ }));
    expect(onOpenDoc).toHaveBeenCalledWith("d1", { newTab: false });

    await user.click(screen.getByRole("button", { name: "Actions for Why we left CRDTs" }));
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Use as spec" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith("d2", { newTab: false });
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows loading rows without the unknown label and disables editing until ready", async () => {
    const user = userEvent.setup();
    const onOpenDoc = vi.fn();
    const onSave = vi.fn();
    const { rerender } = renderSection({
      specDocId: "d1",
      docIds: ["d2"],
      candidates: [],
      loading: true,
      onOpenDoc,
      onSave,
      docHref: (id) => `/docs/${id}`,
    });
    const section = screen.getByRole("region", { name: "Documents" });
    expect(section).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("A document you cannot read here")).toBeNull();
    expect(within(section).getAllByText("Loading…")).toHaveLength(2);
    expect(within(section).getByRole("button", { name: "Add document" })).toBeDisabled();

    await user.click(within(section).getAllByRole("button", { name: "Actions for Loading…" })[0]!);
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Stop using as spec" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith("d1", { newTab: false });
    expect(onSave).not.toHaveBeenCalled();

    rerender(
      <IssueDocsSection
        specDocId="d1"
        docIds={["d2"]}
        candidates={candidates}
        teamNames={teamNames}
        loading={false}
        onOpenDoc={onOpenDoc}
        onSave={onSave}
        docHref={(id) => `/docs/${id}`}
      />,
    );
    expect(section).toHaveAttribute("aria-busy", "false");
    expect(within(section).queryByText("Loading…")).toBeNull();
    expect(within(section).getByRole("button", { name: "Add document" })).toBeEnabled();
  });

  it("closes the add dialog while the documents are loading", async () => {
    const user = userEvent.setup();
    const props = { specDocId: "d1", docIds: [], candidates, teamNames, onSave: vi.fn() };
    const { rerender } = renderSection(props);
    await user.click(screen.getByRole("button", { name: "Add document" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.type(screen.getByRole("combobox"), "conflict");
    await user.click(screen.getByRole("option", { name: /Conflict policy/ }));

    rerender(<IssueDocsSection {...props} candidates={[]} loading />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Add document" })).toBeDisabled();

    rerender(<IssueDocsSection {...props} loading={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add document" }));
    expect(await screen.findByRole("combobox")).toHaveValue("");
    expect(screen.getByRole("option", { name: /Conflict policy/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("has no axe violations", async () => {
    const { expectNoAxeViolations } = await import("../../../testing");
    renderSection({
      specDocId: "d1",
      docIds: ["d2"],
      docHref: (id) => `/docs/${id}`,
      onOpenDoc: vi.fn(),
      onSave: vi.fn(),
    });
    await expectNoAxeViolations(document.body);
  });
});

describe("IssueDocsSection placement helpers", () => {
  it("uses the team fallback when a team name is unknown", () => {
    renderSection({
      specDocId: "d1",
      docIds: [],
      candidates: [candidate("d1", "Mystery", { teamId: "unknown" })],
      docHref: (id) => `/docs/${id}`,
    });
    expect(screen.getByText("Team / Specs")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Documents" })).getByText("1"),
    ).toBeInTheDocument();
  });
});
