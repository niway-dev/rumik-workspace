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

/** Builds a valid ProseMirror doc JSON whose serialized UTF-8 byte size is exactly `targetBytes`. */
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

    // Local growth at 100% is refused
    state = state.apply(state.tr.insertText("x", 1));
    expect(state.doc.eq(atCap)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);

    // Deleting at 100% succeeds
    state = state.apply(state.tr.delete(1, 11));
    expect(state.doc.content.size).toBe(atCap.content.size - 10);

    // Replacing 20 bytes with 5 bytes (net shrink) succeeds
    const beforeShrink = state.doc;
    state = state.apply(state.tr.insertText("12345", 1, 21));
    expect(state.doc.content.size).toBe(beforeShrink.content.size - 15);

    // Above 100% (e.g. oversized doc): growth is refused, deleting still works
    let overState = createState(docOfExactBytes(BODY_LIMIT_BYTES + 5_000), {
      onGrowthRefused: onRefused,
    });
    const overDoc = overState.doc;
    overState = overState.apply(overState.tr.insertText("z", 1));
    expect(overState.doc.eq(overDoc)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(2);

    // Delete 100 chars while still above 100%: must succeed!
    overState = overState.apply(overState.tr.delete(1, 101));
    expect(overState.doc.content.size).toBe(overDoc.content.size - 100);
  });

  it("refuses a large paste from 50% that would cross 100%, leaving the document whole", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(Math.floor(BODY_LIMIT_BYTES * 0.5)), {
      onGrowthRefused: onRefused,
    });
    const at50 = state.doc;

    // Paste 300 KiB from 50% -> crosses 512 KiB -> refused whole
    const largePaste = "p".repeat(300 * 1024);
    state = state.apply(state.tr.insertText(largePaste, 1));
    expect(state.doc.eq(at50)).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("never refuses a remote collab change at 100%", () => {
    const onRefused = vi.fn();
    let state = createState(docOfExactBytes(BODY_LIMIT_BYTES), { onGrowthRefused: onRefused });

    // Simulate `prosemirror-collab` `receiveTransaction` (`collab$` + `addToHistory: false`).
    const remoteTr = state.tr
      .insertText("remote-added-text", 1)
      .setMeta(collabKey, { version: 2, unconfirmed: [] })
      .setMeta("addToHistory", false);
    state = state.apply(remoteTr);
    expect(bodyBytesOf(state.doc.toJSON())).toBeGreaterThan(BODY_LIMIT_BYTES);
    expect(onRefused).not.toHaveBeenCalled();

    // Even a collab transaction without `addToHistory: false` is skipped by `collab$`.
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
    // User deletes 100 chars (now under cap).
    state = state.apply(state.tr.delete(1, 101));
    // Remote peer adds 500 chars (now over cap!).
    const remoteTr = state.tr
      .insertText("r".repeat(500), 1)
      .setMeta(collabKey, { version: 2, unconfirmed: [] })
      .setMeta("addToHistory", false);
    state = state.apply(remoteTr);
    const beforeUndoBytes = bodyBytesOf(state.doc.toJSON());
    expect(beforeUndoBytes).toBeGreaterThan(BODY_LIMIT_BYTES);

    // Undo restores the 100 deleted chars -> grows even further above 100% -> MUST succeed!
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

      // Table edge control (append row) grows past limit -> refused!
      editTable(editor, 0, { kind: "resizeRows", delta: 1 });
      expect(editor.state.doc.eq(before)).toBe(true);
      expect(onRefused).toHaveBeenCalledTimes(1);

      // Block conversion that grows (paragraph -> callout) -> refused!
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

  it("shows no warning at 89%, shows percentage warning from 90%, shows refusal at 100%, and shows oversized alert", () => {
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
    const limit = 1_024;
    let port: import("../description-editor-view").DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(limit) }}
        sizeLimitBytes={limit}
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

    // Growing at 100% is refused and shows the exact full-document message.
    act(() => {
      const state = port!.getState();
      port!.dispatch(state.tr.insertText("x", 1));
    });
    expect(
      screen.getByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeInTheDocument();

    // Dismissing hides the refusal and reveals the warning again.
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      screen.queryByText(
        "This document is full. Delete something or move part of it to another document.",
      ),
    ).toBeNull();

    // Refusing again, then deleting clears the refusal automatically.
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
    const limit = 100_000;
    let port: import("../description-editor-view").DescriptionEditorPort | null = null;
    render(
      <DocsPageEditor
        body={{ rev: 1, content: docOfExactBytes(89_995) }}
        sizeLimitBytes={limit}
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

    // Type a few characters to cross 90% (90,000 bytes), well under 16 KB: measured off-path after 500 ms.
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

    // Adopt an oversized snapshot (`addToHistory: false`): never refused, shows oversized alert immediately.
    act(() => {
      const state = port!.getState();
      const oversized = Node.fromJSON(state.schema, docOfExactBytes(limit + 200));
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
});
