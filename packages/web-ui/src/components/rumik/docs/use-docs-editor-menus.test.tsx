import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TagDocRow } from "./doc-tags";
import { buildCommandItems, runEditorCommand } from "./editor-commands";
import { createEditor, mockLayout, text, typeText } from "./editor-test-helpers";
import type { SuggestionProvider } from "./editor-suggestions";
import {
  docsInScopes,
  memberDirectoryOf,
  tagFilterDocIds,
  tagFilterLabel,
  useDocsEditorMenus,
  type ReplicaMemberRow,
  type UseDocsEditorMenusOptions,
} from "./use-docs-editor-menus";

beforeAll(mockLayout);
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const member = (id: string, data: Record<string, unknown> = {}): ReplicaMemberRow => ({
  id,
  data: { displayName: id, status: "active", role: "member", ...data },
});

const doc = (id: string, tags: string[], extra: Partial<TagDocRow> = {}): TagDocRow => ({
  id,
  tags,
  ...extra,
});

function setup(initial: Partial<UseDocsEditorMenusOptions> = {}) {
  const onTagFilter = vi.fn();
  const base: UseDocsEditorMenusOptions = {
    docId: "d1",
    members: [],
    docs: [],
    onTagFilter,
    ...initial,
  };
  const view = renderHook((props: UseDocsEditorMenusOptions) => useDocsEditorMenus(props), {
    initialProps: base,
  });
  return { ...view, onTagFilter, base };
}

const items = async (provider: SuggestionProvider, query: string, editor = createEditor()) => {
  const answer = await provider.getItems(query, {
    editor,
    signal: new AbortController().signal,
  });
  return answer.map((item) => provider.toOption(item));
};

const byTrigger = (providers: readonly SuggestionProvider[], trigger: string) =>
  providers.find((provider) => provider.triggers.includes(trigger))!;

describe("memberDirectoryOf", () => {
  it("keeps what the replica carries and invents nothing, not even an email", () => {
    const rows = memberDirectoryOf([
      member("m_ana", {
        displayName: "Ana",
        username: "ana",
        role: "admin",
        email: "ana@example.com",
      }),
      member("m_nameless", { displayName: undefined }),
      member("m_odd", { status: "pending" }),
      member("m_gone", { status: "removed" }),
    ]);
    expect(rows.map((row) => row.memberId)).toEqual(["m_ana", "m_gone"]);
    expect(rows[0]).toEqual({
      memberId: "m_ana",
      displayName: "Ana",
      username: "ana",
      status: "active",
      role: "admin",
    });
    expect(JSON.stringify(rows)).not.toContain("example.com");
  });
});

describe("what a tag click filters", () => {
  const rows = [
    doc("d1", ["Plan"]),
    doc("d2", ["launch"]),
    doc("d3", ["LAUNCH", "other"]),
    doc("d4", ["launch"], { archivedAt: 1 }),
    doc("d5", []),
  ];

  it("matches manual tags of readable docs, any case, never archived ones", () => {
    expect([...tagFilterDocIds(rows, { tag: "Launch", docId: "d5" })].sort()).toEqual([
      "d2",
      "d3",
      "d5",
    ]);
  });

  it("includes the clicked doc, whose text holds the tag, and keeps its manual tags", () => {
    const ids = tagFilterDocIds(rows, { tag: "plan", docId: "d1" });
    expect([...ids]).toEqual(["d1"]);
  });

  it("never reaches a doc the viewer cannot read", () => {
    // `d9` is not among the rows the replica handed over: it cannot match, even by its tag.
    expect(tagFilterDocIds(rows, { tag: "secret", docId: "d9" }).has("d9")).toBe(false);
  });

  it("keeps docs of a scope the screen does not show out of the rows", () => {
    const scoped = docsInScopes(
      [
        { id: "a", tags: [], scopeKey: "ws" },
        { id: "b", tags: [], scopeKey: "team:t2" },
      ],
      [{ scopeKey: "ws" }],
    );
    expect(scoped.map((row) => row.id)).toEqual(["a"]);
  });

  it("labels the filter in the spelling that was clicked", () => {
    expect(tagFilterLabel({ tag: "Launch", docId: "d1" })).toBe("#Launch");
    expect(tagFilterLabel({ tag: "#Launch", docId: "d1" })).toBe("#Launch");
  });
});

describe("useDocsEditorMenus", () => {
  it("returns one stable object while the replica changes under it", () => {
    const { result, rerender, base } = setup();
    const first = result.current;
    rerender({ ...base, members: [member("m_ana")], docs: [doc("d2", ["launch"])] });
    expect(result.current.editorMenus).toBe(first.editorMenus);
    expect(result.current.onTagClick).toBe(first.onTagClick);
    expect(result.current.people).toBe(first.people);
  });

  it("opens `#` and `@`, and serves them with the tag and people providers", () => {
    const { result } = setup();
    const { triggers, providers } = result.current.editorMenus;
    expect(triggers?.map((trigger) => trigger.id).sort()).toEqual(["mention", "tag"]);
    expect(byTrigger(providers ?? [], "tag")).toBeDefined();
    expect(byTrigger(providers ?? [], "mention")).toBe(result.current.people);
  });

  it("offers only active members the replica holds, by name, with no email", async () => {
    const { result, rerender, base } = setup({
      members: [
        member("m_ana", { displayName: "Ana Ruiz", role: "admin" }),
        member("m_sus", { displayName: "Ana Suspended", status: "suspended" }),
        member("m_bob", { displayName: "Bob" }),
      ],
    });
    const options = await items(result.current.people, "ana");
    expect(options.map((option) => option.label)).toEqual(["Ana Ruiz"]);
    expect(options[0]!.id).toBe("member:m_ana");

    // A member removed after the menu was built disappears from the next query.
    rerender({ ...base, members: [member("m_bob", { displayName: "Bob" })] });
    expect(await items(result.current.people, "ana")).toEqual([]);
  });

  it("composes People beside the documents provider on `@`", async () => {
    const { result } = setup({ members: [member("m_ana", { displayName: "Ana Ruiz" })] });
    const documents = {
      triggers: ["mention"],
      label: "Documents",
      getItems: () => [{ id: "doc:d1", label: "Ana's plan" }],
      toOption: (item: { id: string; label: string }) => item,
    } as unknown as SuggestionProvider;
    const composed = result.current.editorMenus.composeMentions?.(documents);
    expect(composed).toBeDefined();
    expect(composed!.triggers).toEqual(["mention"]);
    const options = await items(composed!, "ana");
    expect(options.map((option) => option.label).sort()).toEqual(["Ana Ruiz", "Ana's plan"]);
  });

  it("returns nothing while the replica has not loaded", async () => {
    const { result } = setup({ members: undefined, docs: undefined });
    expect(await items(result.current.people, "")).toEqual([]);
    const tag = byTrigger(result.current.editorMenus.providers ?? [], "tag");
    expect((await items(tag, "launch")).map((option) => option.label)).toEqual([
      "New tag “launch”",
    ]);
  });

  it("suggests the tags of readable docs and drops a revoked doc at the next query", async () => {
    const { result, rerender, base } = setup({
      docs: [
        doc("d2", ["launch"]),
        doc("d3", ["Launch-plan"]),
        doc("d4", ["old"], { archivedAt: 3 }),
      ],
    });
    const tag = byTrigger(result.current.editorMenus.providers ?? [], "tag");
    expect((await items(tag, "lau")).map((option) => option.label)).toEqual([
      "#launch",
      "#Launch-plan",
      "New tag “lau”",
    ]);
    expect((await items(tag, "old")).map((option) => option.label)).toEqual(["New tag “old”"]);

    rerender({ ...base, docs: [doc("d3", ["Launch-plan"])] });
    expect((await items(tag, "lau")).map((option) => option.label)).toEqual([
      "#Launch-plan",
      "New tag “lau”",
    ]);
  });

  it("reads the open doc's tags from its live text, without storing anything", async () => {
    const { result } = setup({ docs: [doc("d1", ["manual"])] });
    const tag = byTrigger(result.current.editorMenus.providers ?? [], "tag");
    const editor = createEditor();
    typeText(editor, "ship #fresh ");
    const options = await items(tag, "fre", editor);
    expect(options[0]!.label).toBe("#fresh");
    expect(text(editor)).toBe("ship #fresh ");
  });

  it("reports a tag click with the doc it happened in", () => {
    const { result, onTagFilter, rerender, base } = setup();
    result.current.onTagClick("Launch", { tag: "Launch", from: 1, to: 8 });
    expect(onTagFilter).toHaveBeenCalledWith({ tag: "Launch", docId: "d1" });
    rerender({ ...base, docId: "d2" });
    result.current.onTagClick("Plan", { tag: "Plan", from: 1, to: 6 });
    expect(onTagFilter).toHaveBeenLastCalledWith({ tag: "Plan", docId: "d2" });
  });

  it("names the external URL action Web link, apart from Link to document", () => {
    const { result } = setup();
    const editor = createEditor();
    typeText(editor, "/");
    const { commandActions, commandLabels } = result.current.editorMenus;
    const listed = buildCommandItems(editor, {
      actions: commandActions,
      labels: commandLabels,
      triggerIds: result.current.editorMenus.triggers?.map((trigger) => trigger.id),
    });
    const web = listed.find((item) => item.id === "link");
    const doclink = listed.find((item) => item.id === "link-document");
    expect(web?.label).toBe("Web link");
    expect(doclink?.label).toBe("Link to document");
    expect(web?.label).not.toBe(doclink?.label);
    // A writer who types "url" or "http" still finds it.
    expect(web?.aliases).toEqual(expect.arrayContaining(["url", "http"]));
  });

  it("runs the existing /link dialog and writes a validated link mark", async () => {
    const editor = createEditor();
    typeText(editor, "/link");
    function Harness() {
      const menus = useDocsEditorMenus({
        docId: "d1",
        members: [],
        docs: [],
        onTagFilter: () => {},
      });
      return (
        <>
          <button
            type="button"
            onClick={() =>
              runEditorCommand(
                editor,
                "link",
                { from: editor.state.selection.from - 5, to: editor.state.selection.from },
                { actions: menus.editorMenus.commandActions },
              )
            }
          >
            open
          </button>
          {menus.dialog}
        </>
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    const address = await screen.findByLabelText("Address");
    await userEvent.type(address, "javascript:alert(1){Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Only http, https and mailto/);
    expect(text(editor)).toBe("/link");
    await userEvent.clear(address);
    await userEvent.type(address, "example.com");
    await userEvent.type(screen.getByLabelText("Text"), "Example{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(text(editor)).toBe("Example");
    expect(JSON.stringify(editor.getJSON())).toContain("https://example.com");
  });
});
