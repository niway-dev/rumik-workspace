/**
 * Document references through the real page editor: the view, its menus, the host hook and the
 * creation dialog together, over a real port. Only the server write is stubbed.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NodeSelection } from "@tiptap/pm/state";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DescriptionEditorView,
  type DescriptionEditorMenus,
  type DescriptionEditorPort,
} from "../description-editor-view";
import {
  DocumentCreationLedger,
  type DocumentCreateRequest,
  type DocumentCreateResult,
  type DocumentLinkInput,
} from "./editor-document-links";
import { defineSuggestionProvider } from "./editor-suggestions";
import { useDocumentLinks, type DocumentLinksHost } from "./use-document-links";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
afterEach(async () => {
  cleanup();
  // ProseMirror's focus handler schedules a 20 ms selection sync; let it fire
  // before the test file ends so it cannot run after the jsdom teardown.
  await new Promise((resolve) => setTimeout(resolve, 40));
});

const labels: Record<string, string> = {
  ws: "Workspace",
  "team:core": "Core",
  "team:web": "Web",
  "user:me": "My draft",
};

function inputFor(overrides: Partial<DocumentLinkInput> = {}): DocumentLinkInput {
  return {
    source: { docId: "src", scopeKey: "team:core", folderId: "f1" },
    docs: [
      { id: "src", number: 1, scopeKey: "team:core", title: "Source" },
      { id: "a", number: 2, scopeKey: "team:core", folderId: "f1", title: "Runbook" },
      { id: "b", number: 3, scopeKey: "team:web", title: "Runbook" },
      { id: "c", number: 4, scopeKey: "ws", title: "Release plan" },
    ],
    grants: [],
    folders: [{ id: "f1", scopeKey: "team:core", name: "Ops" }],
    teamIds: ["core", "web"],
    teamNames: { core: "Core", web: "Web" },
    scopeLabel: (scopeKey) => labels[scopeKey] ?? "Team",
    ...overrides,
  };
}

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (...content: unknown[]) =>
  content.length === 0 ? { type: "paragraph" } : { type: "paragraph", content };
const body = (...content: unknown[]) => ({ type: "doc", content });
const link = (key: string, extra: Record<string, unknown> = {}) => ({
  type: "wikiLink",
  attrs: { key, kind: null, label: null, ...extra },
});
const ghost = (title: string) => link(title, { kind: "ghost" });

type SetupOptions = {
  input?: DocumentLinkInput;
  canWrite?: boolean;
  readOnly?: boolean;
  content?: unknown;
  /** Failures the server answers before it succeeds (a lost response). */
  failures?: number;
  /** Holds the server write open until it is released: a creation whose answer is slow. */
  gate?: Promise<void>;
  menus?: DescriptionEditorMenus;
};

function setup(options: SetupOptions = {}) {
  let next = 0;
  const newId = () => `id${++next}`;
  const ledger = new DocumentCreationLedger(newId);
  const sent: DocumentCreateRequest[] = [];
  let failures = options.failures ?? 0;
  let created = 0;
  const notify = vi.fn();
  const onNotify = vi.fn();
  const openDoc = vi.fn();
  const host: { current: DocumentLinksHost | null } = { current: null };
  const port: { current: DescriptionEditorPort | null } = { current: null };
  const state = { input: options.input ?? inputFor(), canWrite: options.canWrite ?? true };
  let setTick: (value: number) => void = () => {};

  function Harness() {
    const [, setCount] = useState(0);
    setTick = setCount;
    const links = useDocumentLinks({
      input: state.input,
      ready: true,
      canWrite: state.canWrite,
      sourceScopeWritable: true,
      draftScopeKey: "user:me",
      newId,
      createLinkedDoc: (request) =>
        ledger.run(request, async (ids, req): Promise<DocumentCreateResult> => {
          sent.push(req);
          await options.gate;
          if (failures-- > 0) throw new Error("network");
          created += 1;
          return { docId: ids.docId, key: "DOC-40", title: req.title, scopeKey: req.scopeKey };
        }),
      createdForIntent: (intentId) => ledger.created(intentId),
      openDoc,
      notify,
      errorMessage: (error) => (error instanceof Error ? error.message : "failed"),
    });
    host.current = links;
    return (
      <>
        <DescriptionEditorView
          heading={null}
          presentation="page"
          ariaLabel="Doc body"
          noun="doc"
          body={{ rev: 1, content: options.content ?? body(paragraph()) }}
          readOnly={options.readOnly ?? !state.canWrite}
          onSave={async () => ({ status: "saved", rev: 2 })}
          onReload={async () => undefined}
          onNotify={onNotify}
          onCollabPort={(next) => {
            port.current = next;
          }}
          editorMenus={options.menus}
          onResolveGhostLink={state.canWrite ? links.resolveGhostLink : undefined}
          {...links.viewProps}
        />
        {links.dialog}
      </>
    );
  }
  render(<Harness />);
  const user = userEvent.setup();
  return {
    user,
    sent,
    notify,
    onNotify,
    openDoc,
    host,
    created: () => created,
    /** Change what the replica holds or what the writer may do, as a host does. */
    update(next: Partial<typeof state>) {
      Object.assign(state, next);
      act(() => setTick(Math.random()));
    },
    /** The stored body, read from the editor's port. */
    json: () => port.current!.getState().doc.toJSON() as { content: Array<Record<string, any>> },
    edit(run: (tr: ReturnType<DescriptionEditorPort["getState"]>["tr"]) => unknown) {
      const tr = port.current!.getState().tr;
      run(tr);
      act(() => port.current!.dispatch(tr));
    },
    port,
  };
}

async function editor() {
  const node = await screen.findByRole("textbox", { name: "Doc body" });
  // `aria-busy` sits on the wrapper around the textbox, not on the textbox itself.
  await waitFor(() => expect(node.closest("[aria-busy]")).toHaveAttribute("aria-busy", "false"));
  await waitFor(() => expect(node.getAttribute("contenteditable")).not.toBeNull());
  return node;
}

async function typeInto(user: ReturnType<typeof userEvent.setup>, keys: string) {
  const root = await editor();
  await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
  await user.click(root);
  await user.keyboard(keys);
  return root;
}

const keysOf = (json: { content: Array<Record<string, any>> }): string[] =>
  json.content.flatMap((block) =>
    (block.content ?? [])
      .filter((node: { type: string }) => node.type === "wikiLink")
      .map((node: { attrs: { key: string } }) => node.attrs.key),
  );

const wikiLinks = (json: { content: Array<Record<string, any>> }) =>
  json.content.flatMap((block) =>
    (block.content ?? []).filter((node: { type: string }) => node.type === "wikiLink"),
  );

const roleOption = (name: RegExp) => screen.findByRole("option", { name });
const runbookOptions = () => screen.findAllByRole("option", { name: /^Runbook/ });

describe("@ and [[ pickers", () => {
  it("tells same-title docs of two teams apart and links the exact one, storing only its key", async () => {
    const { user, json } = setup();
    await typeInto(user, "@Runbook");
    const options = await runbookOptions();
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent("Core · Ops");
    expect(options[1]).toHaveTextContent("Web");
    expect(options[1]).toHaveTextContent("DOC-3");

    await user.click(options[1]!);
    await waitFor(() => expect(keysOf(json())).toEqual(["DOC-3"]));
    expect(wikiLinks(json())[0]!.attrs).toEqual({ key: "DOC-3", kind: null, label: null });
    expect(JSON.stringify(json())).not.toContain("Runbook");
    // The reader still sees the title, resolved for them.
    expect(document.querySelector('[data-wiki-link="DOC-3"]')).toHaveTextContent("Runbook");
  });

  it("links with the keyboard from [[ and keeps an alias the writer typed", async () => {
    const { user, json } = setup();
    await typeInto(user, "[[[[Release|the plan");
    await roleOption(/^Release plan/);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(keysOf(json())).toEqual(["DOC-4"]));
    expect(wikiLinks(json())[0]!.attrs.label).toBe("the plan");
    expect(document.querySelector('[data-wiki-link="DOC-4"]')).toHaveTextContent("the plan");
  });

  it("keeps the typed text when the menu is cancelled", async () => {
    const { user, json } = setup();
    const root = await typeInto(user, "@Runb");
    await runbookOptions();
    await user.keyboard("{Escape}");
    expect(root).toHaveTextContent("@Runb");
    expect(keysOf(json())).toEqual([]);
  });

  it("refuses a row that went stale: a doc revoked while the menu was open is not linked", async () => {
    const { user, json, update, onNotify } = setup();
    await typeInto(user, "@Runbook");
    const stale = (await runbookOptions())[1]!;
    update({ input: inputFor({ docs: inputFor().docs.filter((doc) => doc.id !== "b") }) });
    await user.click(stale);
    expect(keysOf(json())).toEqual([]);
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining("no longer available"), "info");
  });

  it("composes people beside documents under @ without touching [[", async () => {
    const people = defineSuggestionProvider<{ id: string; name: string }>({
      triggers: ["mention"],
      label: "People",
      groupLabels: { people: "People" },
      getItems: (query) =>
        "ana".startsWith(query.toLowerCase()) ? [{ id: "m1", name: "Ana" }] : [],
      toOption: (item) => ({ id: item.id, label: item.name, group: "people" }),
      onSelect: () => {},
    });
    const menus: DescriptionEditorMenus = {
      composeMentions: (documents) =>
        defineSuggestionProvider<{ source: number; item: unknown }>({
          triggers: ["mention"],
          label: "Mentions",
          groupLabels: { documents: "Documents", people: "People" },
          getItems: async (query, context) => [
            ...((await documents.getItems(query, context)) as unknown[]).map((item) => ({
              source: 0,
              item,
            })),
            ...((await people.getItems(query, context)) as unknown[]).map((item) => ({
              source: 1,
              item,
            })),
          ],
          toOption: ({ source, item }) => {
            const option = [documents, people][source]!.toOption(item);
            return { ...option, id: `${source}:${option.id}` };
          },
          onSelect: ({ source, item }, context) =>
            [documents, people][source]!.onSelect(item, context),
        }),
    };
    const { user } = setup({ menus });
    await typeInto(user, "@a");
    await roleOption(/^Ana/);
    expect(screen.getByRole("option", { name: /^Release plan/ })).toBeInTheDocument();
    await user.keyboard("{Escape}{Backspace}{Backspace}");
    await user.keyboard("[[[[Rel");
    await roleOption(/^Release plan/);
    expect(screen.queryByRole("option", { name: /^Ana/ })).toBeNull();
  });
});

describe("creating a doc from a reference", () => {
  const createRow = () => screen.findByRole("option", { name: /Create “Brand new”/ });

  it("asks first, creates once on a double submit, then links the returned key", async () => {
    const { user, sent, json, created, update } = setup();
    await typeInto(user, "@Brand new");
    await user.click(await createRow());
    // Nothing is written and the typed text stays while the preview is open.
    await screen.findByText("Create a new doc");
    expect(sent).toHaveLength(0);
    expect(screen.getByLabelText("Title")).toHaveValue("Brand new");
    expect(screen.getByRole("radio", { name: /Core · Ops/ })).toBeChecked();

    await user.dblClick(screen.getByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(keysOf(json())).toEqual(["DOC-40"]));
    expect(created()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(json())).not.toContain("Brand new");
    const shown = () => document.querySelector('[data-wiki-link="DOC-40"]');
    const row = { ...inputFor().docs[0]!, id: "new-doc", number: 40, title: "Brand new" };
    update({ input: inputFor({ docs: [...inputFor().docs, row] }) });
    await waitFor(() => expect(shown()).toHaveTextContent("Brand new"));
    update({ input: inputFor() });
    await waitFor(() => expect(shown()).toHaveTextContent("Unavailable doc"));
    expect(shown()).not.toHaveAttribute("title");
  });

  it("keeps the typed text when the preview is cancelled and creates nothing", async () => {
    const { user, sent, json } = setup();
    const root = await typeInto(user, "[[[[Brand new");
    await user.click(await createRow());
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Create a new doc")).toBeNull());
    expect(sent).toHaveLength(0);
    expect(root).toHaveTextContent("[[Brand new");
    expect(keysOf(json())).toEqual([]);
  });

  it("retries a lost response with the same ids, links once, and undo restores the typed text", async () => {
    const { user, sent, json, created } = setup({ failures: 1 });
    const root = await typeInto(user, "@Brand new");
    await user.click(await createRow());
    await user.click(await screen.findByRole("button", { name: "Create and link" }));
    expect((await screen.findByRole("alert")).textContent).toBe("network");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(keysOf(json())).toEqual(["DOC-40"]));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(created()).toBe(1);

    root.focus();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(keysOf(json())).toEqual([]));
    expect(root).toHaveTextContent("@Brand new");
    expect(created()).toBe(1);
  });

  it("hands the created doc to recovery when the typed text is gone, and links no copy of it", async () => {
    const { user, json, notify, openDoc, edit, port } = setup();
    await typeInto(user, "@Brand new");
    await user.click(await createRow());
    await screen.findByText("Create a new doc");
    // While the preview is open another edit adds an identical phrase and removes the original.
    edit((tr) => {
      const paragraph = port.current!.getState().schema.nodes.paragraph!;
      const text = port.current!.getState().schema.text("@Brand new");
      tr.insert(tr.doc.content.size, paragraph.create(null, text));
      tr.delete(1, 1 + "@Brand new".length);
    });
    await user.click(screen.getByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(keysOf(json())).toEqual([]);
    const [message, action] = notify.mock.calls[0]!;
    expect(message).toContain("DOC-40");
    action.run();
    expect(openDoc).toHaveBeenCalledWith(expect.any(String));
  });

  it("recovers the created doc when access ended while the write was in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { user, json, notify, update, sent } = setup({ gate });
    await typeInto(user, "@Brand new");
    await user.click(await createRow());
    await user.click(await screen.findByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    update({ canWrite: false });
    release();
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify.mock.calls[0]![0]).toContain("DOC-40");
    expect(keysOf(json())).toEqual([]);
    await waitFor(() => expect(screen.queryByText("Create a new doc")).toBeNull());
  });

  it("closes the preview without creating when access ends before the writer confirms", async () => {
    const { user, sent, update } = setup();
    await typeInto(user, "@Brand new");
    await user.click(await createRow());
    await screen.findByText("Create a new doc");
    update({ canWrite: false });
    await waitFor(() => expect(screen.queryByText("Create a new doc")).toBeNull());
    expect(sent).toHaveLength(0);
  });

  it("offers /new with an empty preview, removes the typed command when cancelled, then links", async () => {
    const { user, sent, json } = setup();
    const root = await typeInto(user, "/new");
    await roleOption(/^New document/);
    await user.keyboard("{Enter}");
    expect(await screen.findByLabelText("Title")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Create and link" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Create a new doc")).toBeNull());
    expect(sent).toHaveLength(0);
    await waitFor(() => expect(root).not.toHaveTextContent("/new"));

    root.focus();
    await user.keyboard("/new");
    await roleOption(/^New document/);
    await user.keyboard("{Enter}");
    await user.type(await screen.findByLabelText("Title"), "Fresh doc");
    await user.click(screen.getByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(keysOf(json())).toEqual(["DOC-40"]));
    expect(sent[0]).toMatchObject({ title: "Fresh doc" });
  });

  it("reopens the document picker from /link", async () => {
    const { user } = setup();
    const root = await typeInto(user, "/link");
    await roleOption(/^Link to document/);
    await user.keyboard("{Enter}");
    await roleOption(/^Release plan/);
    expect(root).toHaveTextContent("[[");
  });
});

describe("ghost links", () => {
  const ghostDoc = body(paragraph(ghost("Brand new"), text(" and "), ghost("Brand new")));
  const ghosts = () =>
    Array.from(document.querySelectorAll('[data-kind="ghost"]')) as HTMLElement[];

  it("replaces the ghost that was clicked, not a nearby one with the same title", async () => {
    const { user, json } = setup({ content: ghostDoc });
    await editor();
    await waitFor(() => expect(ghosts()).toHaveLength(2));
    await user.click(ghosts()[1]!);
    await user.click(await screen.findByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(keysOf(json())).toEqual(["Brand new", "DOC-40"]));
    expect(wikiLinks(json()).map((node) => node.attrs.kind)).toEqual(["ghost", null]);
  });

  it("does not link a nearby ghost when the clicked one was removed meanwhile, and recovers the doc", async () => {
    const { user, json, notify, edit } = setup({ content: ghostDoc });
    await editor();
    await waitFor(() => expect(ghosts()).toHaveLength(2));
    await user.click(ghosts()[1]!);
    await screen.findByText("Create a new doc");
    edit((tr) => {
      let at = -1;
      tr.doc.descendants((node, pos) => {
        if (node.type.name === "wikiLink") at = pos;
      });
      tr.delete(at, at + 1);
    });
    await user.click(screen.getByRole("button", { name: "Create and link" }));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    // The other ghost with the same title was not touched: it is not the one that was clicked.
    expect(keysOf(json())).toEqual(["Brand new"]);
    expect(wikiLinks(json())[0]!.attrs.kind).toBe("ghost");
    expect(notify.mock.calls[0]![0]).toContain("DOC-40");
  });
});

describe("opening links", () => {
  const withLink = body(paragraph(text("See "), link("DOC-2"), text(" now")));

  it("opens a keyed link by click, shows the title the reader may read, and remembers where they were", async () => {
    const { user, openDoc, host } = setup({ content: withLink });
    await editor();
    const element = await waitFor(() => {
      const found = document.querySelector('[data-wiki-link="DOC-2"]') as HTMLElement;
      expect(found).toHaveTextContent("Runbook");
      return found;
    });
    expect(element).toHaveAttribute("role", "link");
    await user.click(element);
    expect(openDoc).toHaveBeenCalledWith("a");
    expect(host.current!.port.takePosition()).toMatchObject({ scrollTop: 0 });
  });

  it("opens the selected link with Enter, and the link beside the caret with Mod+Enter", async () => {
    const { user, openDoc, edit, port } = setup({ content: withLink });
    const root = await editor();
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "true"));
    await waitFor(() => expect(document.querySelector('[data-wiki-link="DOC-2"]')).not.toBeNull());
    root.focus();
    edit((tr) => {
      tr.setSelection(NodeSelection.create(tr.doc, 5));
    });
    await user.keyboard("{Enter}");
    expect(openDoc).toHaveBeenCalledTimes(1);
    // The document was not split by that Enter.
    expect(port.current!.getState().doc.childCount).toBe(1);
    // A caret just after the link, Mod+Enter.
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(openDoc).toHaveBeenCalledTimes(2);
  });

  it("takes links by Tab and Enter on a read-only page", async () => {
    const { user, openDoc } = setup({ content: withLink, canWrite: false });
    const root = await screen.findByRole("textbox", { name: "Doc body" });
    await waitFor(() => expect(root).toHaveAttribute("contenteditable", "false"));
    const element = await waitFor(() => {
      const found = document.querySelector('[data-wiki-link="DOC-2"]') as HTMLElement;
      expect(found).toHaveAttribute("tabindex", "0");
      return found;
    });
    element.focus();
    await user.keyboard("{Enter}");
    expect(openDoc).toHaveBeenCalledWith("a");
  });

  it("reads a link per viewer: renamed, then revoked, never naming a title it may not show", async () => {
    const { update } = setup({ content: withLink });
    await editor();
    const shown = () => document.querySelector('[data-wiki-link="DOC-2"]') as HTMLElement;
    await waitFor(() => expect(shown()).toHaveTextContent("Runbook"));
    update({
      input: inputFor({
        docs: inputFor().docs.map((doc) => (doc.id === "a" ? { ...doc, title: "Playbook" } : doc)),
      }),
    });
    await waitFor(() => expect(shown()).toHaveTextContent("Playbook"));
    update({ input: inputFor({ docs: inputFor().docs.filter((doc) => doc.id !== "a") }) });
    await waitFor(() => expect(shown()).toHaveTextContent("Unavailable doc"));
    expect(shown()).toHaveAttribute("data-wiki-link", "DOC-2");
    expect(shown().textContent).not.toContain("Playbook");
  });

  it("says so when a link cannot be opened, and opens nothing", async () => {
    const { user, openDoc, onNotify } = setup({
      content: withLink,
      input: inputFor({ docs: inputFor().docs.filter((doc) => doc.id !== "a") }),
    });
    await editor();
    const element = await waitFor(() => {
      const found = document.querySelector('[data-wiki-link="DOC-2"]') as HTMLElement;
      expect(found).toHaveTextContent("Unavailable doc");
      return found;
    });
    await user.click(element);
    expect(openDoc).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining("not available"), "info");
  });

  it("keeps an alias as written", async () => {
    setup({ content: body(paragraph(link("DOC-2", { label: "my notes" }))) });
    await editor();
    await waitFor(() =>
      expect(document.querySelector('[data-wiki-link="DOC-2"]')).toHaveTextContent("my notes"),
    );
  });

  it("restores the caret where the writer left, once", async () => {
    const first = setup({ content: body(paragraph(text("Hello world"))) });
    await editor();
    first.host.current!.port.open("DOC-2", { selectionFrom: 4, selectionTo: 7, scrollTop: 0 });
    cleanup();
    const second = setup({ content: body(paragraph(text("Hello world"))) });
    await editor();
    await waitFor(() => expect(second.port.current).not.toBeNull());
    await waitFor(() => {
      const { from, to } = second.port.current!.getState().selection;
      expect([from, to]).toEqual([4, 7]);
    });
    expect(second.host.current!.port.takePosition()).toBeNull();
  });
});

describe("a ghost click against the port as it is when the answer arrives", () => {
  const ghostDoc = body(paragraph(ghost("Brand new")));
  type Stub = ReturnType<typeof stubPort>;

  function stubPort(sourceDocId = "src") {
    return {
      sourceDocId,
      allow: true,
      recover: vi.fn(),
      canInsert() {
        return this.allow;
      },
      ready: () => true,
      search: () => [],
      planCreation: () => null,
      newIntentId: () => "i",
      create: vi.fn(),
      created: () => undefined,
      describe: () => ({ state: "unavailable" as const }),
      open: () => false,
      takePosition: () => null,
      resolveTitle: () => ({ status: "missing" as const }),
      recoverCreated(result: DocumentCreateResult, reason?: string) {
        this.recover(result, reason);
      },
    };
  }

  const createdDoc: DocumentCreateResult = {
    docId: "doc40",
    key: "DOC-40",
    title: "Brand new",
    scopeKey: "team:core",
  };

  async function click(port: Stub, extra: { resolve: () => Promise<string | null> }) {
    const linked = vi.fn();
    const props = {
      heading: null,
      presentation: "page" as const,
      ariaLabel: "Doc body",
      body: { rev: 1, content: ghostDoc },
      onSave: async () => ({ status: "saved" as const, rev: 2 }),
      onReload: async () => undefined,
      onNotify: vi.fn(),
      onResolveGhostLink: extra.resolve,
      documentCreation: {
        request: async () => null,
        takeCreated: () => createdDoc,
        linked,
      },
    };
    const view = render(<DescriptionEditorView {...props} documentLinks={port as never} />);
    const ghostElement = await waitFor(() => {
      const found = document.querySelector('[data-kind="ghost"]') as HTMLElement;
      expect(found).not.toBeNull();
      return found;
    });
    await userEvent.setup().click(ghostElement);
    return {
      ...view,
      props,
      linked,
      rerenderWith: (next: Stub) =>
        view.rerender(<DescriptionEditorView {...props} documentLinks={next as never} />),
    };
  }

  it("places the key when permission, source and anchor all still hold", async () => {
    const port = stubPort();
    const { linked } = await click(port, { resolve: async () => "DOC-40" });
    await waitFor(() => expect(document.querySelector('[data-wiki-link="DOC-40"]')).not.toBeNull());
    expect(linked).toHaveBeenCalledWith(createdDoc);
    expect(port.recover).not.toHaveBeenCalled();
  });

  it("leaves the ghost and recovers the created doc when write access ended meanwhile", async () => {
    const port = stubPort();
    let answer: (key: string) => void = () => {};
    await click(port, { resolve: () => new Promise((resolve) => (answer = resolve)) });
    port.allow = false;
    answer("DOC-40");
    await waitFor(() => expect(port.recover).toHaveBeenCalledWith(createdDoc, expect.any(String)));
    expect(document.querySelector('[data-kind="ghost"]')).not.toBeNull();
  });

  it("leaves the ghost and recovers the created doc when another doc is open by then", async () => {
    const port = stubPort();
    const other = stubPort("another");
    let answer: (key: string) => void = () => {};
    const view = await click(port, { resolve: () => new Promise((resolve) => (answer = resolve)) });
    view.rerenderWith(other);
    answer("DOC-40");
    await waitFor(() =>
      expect(other.recover).toHaveBeenCalledWith(createdDoc, "another doc is open"),
    );
    expect(document.querySelector('[data-kind="ghost"]')).not.toBeNull();
  });
});
