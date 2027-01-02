import { createEditorExtensions } from "@rumik/markdown";
import { Editor } from "@tiptap/react";
import * as collab from "prosemirror-collab";
import { EditorState, type Plugin, type Transaction } from "@tiptap/pm/state";
import { Step } from "@tiptap/pm/transform";
import type { DecorationSet } from "@tiptap/pm/view";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodeBlockHighlight } from "./editor-code-highlight";

let editor: Editor;
let highlight: Plugin<DecorationSet>;

beforeAll(() => {
  editor = new Editor({ extensions: [...createEditorExtensions(), CodeBlockHighlight] });
  highlight = editor.state.plugins.find((plugin) =>
    (plugin as unknown as { key: string }).key.startsWith("rumikCodeBlockHighlight"),
  ) as Plugin<DecorationSet>;
});

afterAll(() => editor.destroy());

const code = (language: string, text: string) =>
  editor.schema.nodes.codeBlock!.create({ language }, editor.schema.text(text));
const paragraph = (text: string) =>
  editor.schema.nodes.paragraph!.create(null, editor.schema.text(text));
const docOf = (...content: ReturnType<typeof code>[]) => editor.schema.node("doc", null, content);

function colours(state: EditorState): string[] {
  return (highlight.getState(state) as DecorationSet)
    .find()
    .map((decoration) => {
      const { type } = decoration as unknown as { type: { attrs: { class: string } } };
      return `${decoration.from}-${decoration.to} ${type.attrs.class}`;
    })
    .sort();
}

const repainted = (state: EditorState): string[] =>
  colours(EditorState.create({ doc: state.doc, plugins: [highlight] }));

const client = (doc: EditorState["doc"], version: number, clientID: string) =>
  EditorState.create({ doc, plugins: [highlight, collab.collab({ version, clientID })] });

const receive = (state: EditorState, steps: readonly Step[], clientID: string) =>
  state.apply(
    collab.receiveTransaction(
      state,
      steps,
      steps.map(() => clientID),
    ),
  );

describe("code highlighting against a full repaint", () => {
  const remoteEdits: [string, (tr: Transaction) => Transaction][] = [
    ["deletes the end of the block", (tr) => tr.delete(13, 15)],
    ["types over the end of the block", (tr) => tr.insertText(";", 13, 15)],
  ];

  it.each(remoteEdits)("keeps a later block coloured when a remote user %s", (_name, edit) => {
    const doc = docOf(code("ts", "const a = 1;"), editor.schema.nodes.horizontalRule!.create());
    let local = client(doc, 0, "a");
    local = local.apply(local.tr.insert(local.doc.content.size, code("ts", "const b = 2;")));
    const remote = edit(EditorState.create({ doc }).tr);

    local = receive(local, remote.steps, "b");

    expect(colours(local)).toEqual(repainted(local));
  });

  it("keeps the colours when a paragraph is rewrapped above code blocks", () => {
    const { schema } = editor;
    const doc = docOf(
      schema.nodes.horizontalRule!.create(),
      schema.nodes.blockquote!.create(null, [
        paragraph("notes co = 3;"),
        code("ts", "const e = 5;"),
        code("ts", "const f = 6;"),
      ]),
    );
    const state = EditorState.create({ doc, plugins: [highlight] });
    const quoted = { type: "paragraph", content: [{ type: "text", text: "noteso = 3;" }] };
    const tr = state.tr;
    for (const step of [
      { stepType: "replace", from: 8, to: 10, structure: true },
      {
        stepType: "replace",
        from: 1,
        to: 15,
        slice: { content: [{ type: "blockquote" }], openEnd: 1 },
      },
      {
        stepType: "replace",
        from: 2,
        to: 2,
        slice: { content: [{ type: "blockquote", content: [quoted] }] },
      },
    ]) {
      tr.step(Step.fromJSON(schema, step));
    }

    const next = state.apply(tr);

    expect(colours(next)).toEqual(repainted(next));
  });

  it.each([7, 3])(
    "matches a full repaint across random edits, seed %i",
    (initial) => {
      let seed = initial;
      const random = (limit: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % limit;
      };
      const { schema } = editor;
      const edit = (tr: Transaction): void => {
        const size = tr.doc.content.size;
        const from = random(size + 1);
        const to = Math.min(size, from + random(18));
        const operation = random(11);
        if (operation === 0) tr.insertText("const 7 ", from);
        else if (operation === 1) tr.delete(from, to);
        else if (operation === 2) tr.split(from);
        else if (operation === 3) tr.join(from);
        else if (operation === 4) tr.setBlockType(from, to, schema.nodes.paragraph!);
        else if (operation === 5) {
          tr.setBlockType(from, to, schema.nodes.codeBlock!, { language: random(2) ? "ts" : "js" });
        } else if (operation === 6) {
          const range = tr.doc.resolve(from).blockRange(tr.doc.resolve(to));
          if (range) tr.wrap(range, [{ type: schema.nodes.blockquote! }]);
        } else if (operation === 7) {
          const range = tr.doc.resolve(from).blockRange();
          if (range && range.depth > 0) tr.lift(range, range.depth - 1);
        } else if (operation === 8) tr.replace(from, to, tr.doc.slice(from, to));
        else if (operation === 9) tr.insert(from, code("ts", "const e = 5;"));
        else tr.insert(size, code("js", "let f = 'y';"));
      };
      const randomEdit = (state: EditorState): Transaction | null => {
        const tr = state.tr;
        try {
          for (let part = random(2); part >= 0; part -= 1) edit(tr);
          tr.doc.check();
        } catch {
          return null;
        }
        return tr.docChanged ? tr : null;
      };
      const start = docOf(
        code("ts", "const a = 1;\nconst b = 2;"),
        editor.schema.nodes.horizontalRule!.create(),
        paragraph("notes const 3"),
        code("js", "const c = 3;"),
        code("ts", "let d = 'x';"),
      );
      let rebases = 0;
      for (let run = 0; run < 250; run += 1) {
        let confirmed = start;
        let version = 0;
        let local = client(confirmed, version, "a");
        const check = (where: string) =>
          expect(colours(local), `run ${run} ${where}`).toEqual(repainted(local));
        for (let round = 0; round < 6 && local.doc.content.size < 500; round += 1) {
          for (let count = random(3); count > 0; count -= 1) {
            const tr = randomEdit(local);
            if (tr) local = local.apply(tr);
            check(`local edit in round ${round}`);
          }
          const remote = randomEdit(EditorState.create({ doc: confirmed }));
          if (remote) {
            if (collab.sendableSteps(local)) rebases += 1;
            confirmed = remote.doc;
            version += remote.steps.length;
            local = receive(local, remote.steps, "b");
            check(`remote edit in round ${round}`);
          }
          const sendable = collab.sendableSteps(local);
          if (sendable && random(2)) {
            for (const step of sendable.steps) confirmed = step.apply(confirmed).doc!;
            version += sendable.steps.length;
            local = receive(local, sendable.steps, "a");
            check(`confirmation in round ${round}`);
          }
        }
      }
      expect(rebases).toBeGreaterThan(300);
    },
    30_000,
  );
});
