import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BODY_LIMIT_BYTES, bodyBytesOf, bodySize } from "@rumik/domain/docs";
import { createEditorExtensions } from "@rumik/markdown";
import { editorSchema } from "@rumik/markdown/schema";
import { Editor } from "@tiptap/core";
import { history, undo } from "@tiptap/pm/history";
import { Node } from "@tiptap/pm/model";
import { EditorState, PluginKey } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyConversion } from "./block-convert";
import { DocsPageEditor } from "./docs-page-editor";
import { createDocSizeGuardPlugin, DocSizeGuard } from "./editor-size-guard";
import { editTable } from "./table-edits";

/** Matches `prosemirror-collab`'s `new PluginKey("collab")` (`"collab$"`). */
const collabKey = new PluginKey("collab");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function docOfExactBytes(targetBytes: number): {
  type: "doc";
  content: Array<{ type: "paragraph"; content: Array<{ type: "text"; text: string }> }>;
} {
  const empty = {
    type: "doc" as const,
    content: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: "" }] }],
  };
  const overhead = bodyBytesOf(empty);
  const textLen = Math.max(1, targetBytes - overhead);
  const json = {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text: "a".repeat(textLen) }],
      },
    ],
  };
  expect(bodyBytesOf(json)).toBe(targetBytes);
  return json;
}

describe("bodySize", () => {
  it("flags 89% as below warning, 90% as near limit, and >100% as over limit", () => {
    const at89 = bodySize(docOfExactBytes(Math.floor(BODY_LIMIT_BYTES * 0.89)));
    expect(at89.nearLimit).toBe(false);
    expect(at89.overLimit).toBe(false);

    const at90 = bodySize(docOfExactBytes(Math.ceil(BODY_LIMIT_BYTES * 0.9)));
    expect(at90.nearLimit).toBe(true);
    expect(at90.overLimit).toBe(false);

    const at100 = bodySize(docOfExactBytes(BODY_LIMIT_BYTES));
    expect(at100.nearLimit).toBe(true);
    expect(at100.overLimit).toBe(false);

    const over = bodySize(docOfExactBytes(BODY_LIMIT_BYTES + 1));
    expect(over.nearLimit).toBe(true);
    expect(over.overLimit).toBe(true);
  });
});

describe("createDocSizeGuardPlugin (growth guard behavior)", () => {
  const createState = (
    json: unknown,
    callbacks: { onGrowthRefused?: () => void; limitBytes?: number } = {},
  ) =>
    EditorState.create({
      doc: Node.fromJSON(editorSchema, json),
      plugins: [
        history(),
        createDocSizeGuardPlugin({
          limitBytes: callbacks.limitBytes ?? BODY_LIMIT_BYTES,
          onGrowthRefused: callbacks.onGrowthRefused,
        }),
      ],
    });

  it("allows growth at 89% and 90%", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(Math.floor(BODY_LIMIT_BYTES * 0.89)), {
      onGrowthRefused: onRefused,
    });
    const before89 = state.doc;
    state = state.apply(state.tr.insertText("hello", 1));
    expect(state.doc.eq(before89)).toBe(false);
    expect(onRefused).not.toHaveBeenCalled();

    state = createState(docOfExactBytes(Math.ceil(BODY_LIMIT_BYTES * 0.9)), {
      onGrowthRefused: onRefused,
    });
    const before90 = state.doc;
    state = state.apply(state.tr.insertText("world", 1));
    expect(state.doc.eq(before90)).toBe(false);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("refuses local growth at 100% and allows deleting or shrinking at 100% and above 100%", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(BODY_LIMIT_BYTES), { onGrowthRefused: onRefused });
    const atCap = state.doc;

    state = state.apply(state.tr.insertText("x", 1));
    expect(state.doc.eq(atCap)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);

    state = state.apply(state.tr.delete(1, 11));
    expect(state.doc.content.size).toBe(atCap.content.size - 10);

    const beforeShrink = state.doc;
    state = state.apply(state.tr.insertText("12345", 1, 21));
    expect(state.doc.content.size).toBe(beforeShrink.content.size - 15);

    let overState = createState(docOfExactBytes(BODY_LIMIT_BYTES + 5_000), {
      onGrowthRefused: onRefused,
    });
    const overDoc = overState.doc;
    overState = overState.apply(overState.tr.insertText("z", 1));
    expect(overState.doc.eq(overDoc)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(2);

    overState = overState.apply(overState.tr.delete(1, 101));
    expect(overState.doc.content.size).toBe(overDoc.content.size - 100);
  });

  it("refuses delete-then-insert on an over-cap document instead of trusting stale pre-deletion bytes", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(BODY_LIMIT_BYTES + 5_000), {
      onGrowthRefused: onRefused,
    });

    state = state.apply(state.tr.delete(1, 101));
    const afterDelete = state.doc;
    expect(bodyBytesOf(afterDelete.toJSON())).toBe(BODY_LIMIT_BYTES + 4_900);

    state = state.apply(state.tr.insertText("z".repeat(50), 1));
    expect(state.doc.eq(afterDelete)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("refuses RemoveMarkStep at 100% when splitting a bold run grows JSON past the cap", () => {
    const onRefused = vi.fn();
    const emptyBold = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", marks: [{ type: "bold" }], text: "" }],
        },
      ],
    };
    const overhead = bodyBytesOf(emptyBold);
    const boldDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              marks: [{ type: "bold" }],
              text: "a".repeat(BODY_LIMIT_BYTES - overhead),
            },
          ],
        },
      ],
    };
    expect(bodyBytesOf(boldDoc)).toBe(BODY_LIMIT_BYTES);

    let state = createState(boldDoc, { onGrowthRefused: onRefused });
    const before = state.doc;
    state = state.apply(state.tr.removeMark(10, 20, editorSchema.marks.bold!));
    expect(state.doc.eq(before)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("refuses AddMarkStep below 90% when duplicating a long link mark across many runs crosses 100%", () => {
    const onRefused = vi.fn();
    const limit = 32_768;
    const runs: Array<{ type: "text"; text: string; marks?: Array<{ type: "bold" }> }> = [];
    for (let i = 0; i < 320; i += 1) {
      runs.push(
        i % 2 === 0
          ? { type: "text", text: "a", marks: [{ type: "bold" }] }
          : { type: "text", text: "b" },
      );
    }
    const multiRunDoc = { type: "doc", content: [{ type: "paragraph", content: runs }] };
    expect(bodyBytesOf(multiRunDoc)).toBeLessThan(limit * 0.9);

    let state = createState(multiRunDoc, { limitBytes: limit, onGrowthRefused: onRefused });
    const before = state.doc;
    const linkMark = editorSchema.marks.link!.create({
      href: "https://example.com/" + "x".repeat(120),
    });
    state = state.apply(state.tr.addMark(1, state.doc.content.size - 1, linkMark));
    expect(state.doc.eq(before)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("refuses a large paste from 50% that would cross 100%, leaving the document whole", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(Math.floor(BODY_LIMIT_BYTES * 0.5)), {
      onGrowthRefused: onRefused,
    });
    const at50 = state.doc;

    const largePaste = "p".repeat(300 * 1024);
    state = state.apply(state.tr.insertText(largePaste, 1));
    expect(state.doc.eq(at50)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("never refuses a remote collab change at 100%", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(BODY_LIMIT_BYTES), { onGrowthRefused: onRefused });

    const remoteTr = state.tr
      .insertText("remote-added-text", 1)
      .setMeta(collabKey, { version: 2, unconfirmed: [] })
      .setMeta("addToHistory", false);
    state = state.apply(remoteTr);
    expect(bodyBytesOf(state.doc.toJSON())).toBeGreaterThan(BODY_LIMIT_BYTES);
    expect(onRefused).not.toHaveBeenCalled();

    const remoteOnlyCollab = state.tr
      .insertText("more-remote", 1)
      .setMeta(collabKey, { version: 3, unconfirmed: [] });
    state = state.apply(remoteOnlyCollab);
    expect(bodyBytesOf(state.doc.toJSON())).toBeGreaterThan(BODY_LIMIT_BYTES + 20);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("never refuses adopting an oversized snapshot (addToHistory: false)", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(1024), { onGrowthRefused: onRefused });
    const oversizedNode = Node.fromJSON(editorSchema, docOfExactBytes(BODY_LIMIT_BYTES + 10_000));

    const adoptTr = state.tr
      .replaceWith(0, state.doc.content.size, oversizedNode.content)
      .setMeta("addToHistory", false);
    state = state.apply(adoptTr);
    expect(bodyBytesOf(state.doc.toJSON())).toBe(BODY_LIMIT_BYTES + 10_000);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("never refuses undo, even when undo grows the document past 100%", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(BODY_LIMIT_BYTES), { onGrowthRefused: onRefused });
    state = state.apply(state.tr.delete(1, 101));
    const remoteTr = state.tr
      .insertText("r".repeat(500), 1)
      .setMeta(collabKey, { version: 2, unconfirmed: [] })
      .setMeta("addToHistory", false);
    state = state.apply(remoteTr);
    const beforeUndoBytes = bodyBytesOf(state.doc.toJSON());
    expect(beforeUndoBytes).toBeGreaterThan(BODY_LIMIT_BYTES);

    const ran = undo(state, (tr) => {
      state = state.apply(tr);
    });
    expect(ran).toBe(true);
    expect(bodyBytesOf(state.doc.toJSON())).toBeGreaterThan(beforeUndoBytes);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("treats table edits and block conversions as normal local transactions at 100%", () => {
    const onRefused = vi.fn();
    const limit = 2_048;
    const tableDoc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
                },
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "B" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "1" }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "2" }] }],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "pad" }],
        },
      ],
    };
    const baseBytes = bodyBytesOf(tableDoc);
    const padLen = limit - baseBytes + 3;
    tableDoc.content[1] = {
      type: "paragraph",
      content: [{ type: "text", text: "x".repeat(padLen) }],
    };
    expect(bodyBytesOf(tableDoc)).toBe(limit);

    const editor = new Editor({
      extensions: [
        ...createEditorExtensions(),
        DocSizeGuard.configure({ limitBytes: limit, onGrowthRefused: onRefused }),
      ],
      content: tableDoc,
    });
    try {
      const before = editor.state.doc;

      editTable(editor, 0, { kind: "resizeRows", delta: 1 });
      expect(editor.state.doc.eq(before)).toBe(true);
      expect(onRefused).toHaveBeenCalledTimes(1);

      const convertTr = editor.state.tr;
      const converted = applyConversion(convertTr, 1, "callout");
      expect(converted.ok).toBe(true);
      editor.view.dispatch(convertTr);
      expect(editor.state.doc.eq(before)).toBe(true);
      expect(onRefused).toHaveBeenCalledTimes(2);
    } finally {
      editor.destroy();
    }
  });
});

describe("DocsPageEditor size warnings, refusal and oversized alerts", () => {
  const noop = async () => ({ status: "saved" as const, rev: 1 });
  const baseMenus = { editorMenus: {}, onTagClick: vi.fn() };

  it("shows no warning at 89%, shows percentage warning at 92%, and shows oversized alert when serverOversized", () => {
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(Math.floor(BODY_LIMIT_BYTES * 0.89)) }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(screen.queryByText(/of its size limit/i)).toBeNull();

    cleanup();
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(Math.ceil(BODY_LIMIT_BYTES * 0.92)) }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(
      screen.getByText(
        "This document is at 92% of its size limit. Consider splitting it into smaller documents.",
      ),
    ).toBeInTheDocument();

    cleanup();
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(1024) }}
        serverOversized
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(
      screen.getByText(
        "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the refusal banner when local growth is refused at 100% and clears it on shrink or dismiss", () => {
    let port: import("../description-editor-view").DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(BODY_LIMIT_BYTES) }}
        onCollabPort={(next) => {
          port = next;
        }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(port).not.toBeNull();

    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.insertText("x", 1));
    });
    expect(
      screen.getByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      screen.queryByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeNull();

    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.insertText("x", 1));
    });
    expect(
      screen.getByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeInTheDocument();
    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.delete(1, 200));
    });
    expect(
      screen.queryByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeNull();
  });

  it("measures off the typing path after 500 ms and adopts an oversized snapshot without refusal", () => {
    vi.useFakeTimers();
    let port: import("../description-editor-view").DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(Math.ceil(BODY_LIMIT_BYTES * 0.9) - 5) }}
        onCollabPort={(next) => {
          port = next;
        }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(screen.queryByText(/of its size limit/i)).toBeNull();

    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.insertText("hello world", 1));
    });
    expect(screen.queryByText(/of its size limit/i)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(
      screen.getByText(
        "This document is at 90% of its size limit. Consider splitting it into smaller documents.",
      ),
    ).toBeInTheDocument();

    act(() => {
      const state = port!.getState();
      const oversized = Node.fromJSON(state.schema, docOfExactBytes(BODY_LIMIT_BYTES + 200));
      port!.dispatch(
        state.tr
          .replaceWith(0, state.doc.content.size, oversized.content)
          .setMeta("addToHistory", false),
      );
    });
    expect(
      screen.getByText(
        "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
      ),
    ).toBeInTheDocument();
  });

  it("clears the 92% warning after deleting down to 60%", () => {
    vi.useFakeTimers();
    let port: import("../description-editor-view").DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(Math.ceil(BODY_LIMIT_BYTES * 0.92)) }}
        onCollabPort={(next) => {
          port = next;
        }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
      />,
    );
    expect(
      screen.getByText(
        "This document is at 92% of its size limit. Consider splitting it into smaller documents.",
      ),
    ).toBeInTheDocument();

    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.delete(1, 1 + Math.floor(BODY_LIMIT_BYTES * 0.32)));
    });
    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(screen.queryByText(/of its size limit/i)).toBeNull();
  });

  it("runs the recovery path when activateGhost is refused because the doc is full", async () => {
    const createdDoc = {
      docId: "doc40",
      key: "DOC-1234567890",
      title: "A",
      scopeKey: "team:core",
    };
    const linked = vi.fn();
    const recoverCreated = vi.fn();
    const emptyGhostDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "wikiLink", attrs: { key: "A", label: null, kind: "ghost" } },
            { type: "text", text: "" },
          ],
        },
      ],
    };
    const overhead = bodyBytesOf(emptyGhostDoc);
    const fullGhostDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "wikiLink", attrs: { key: "A", label: null, kind: "ghost" } },
            { type: "text", text: "x".repeat(BODY_LIMIT_BYTES - overhead) },
          ],
        },
      ],
    };
    expect(bodyBytesOf(fullGhostDoc)).toBe(BODY_LIMIT_BYTES);

    const documentLinks = {
      sourceDocId: "d1",
      canInsert: () => true,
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
      recoverCreated,
    };

    render(
      <DocsPageEditor
        body={{ rev: 1, content: fullGhostDoc }}
        onSave={noop}
        onReload={async () => null}
        onNotify={() => {}}
        menus={baseMenus}
        members={[]}
        onResolveGhostLink={async () => createdDoc.key}
        documentLinks={documentLinks as never}
        documentCreation={{
          request: async () => null,
          takeCreated: () => createdDoc,
          linked,
        }}
      />,
    );

    const ghost = document.querySelector('[data-wiki-link="A"][data-kind="ghost"]') as HTMLElement;
    expect(ghost).not.toBeNull();
    await act(async () => {
      fireEvent.click(ghost);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(linked).not.toHaveBeenCalled();
    expect(recoverCreated).toHaveBeenCalledWith(createdDoc, "this doc is full");
  });
});
