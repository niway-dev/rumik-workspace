import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { RECORDING_BLOCK_NAME } from "@rumik/markdown";

const key = new PluginKey("afterRecordingPlaceholder");

/**
 * A hint on the empty last paragraph of a note that holds a recording block ("Keep writing…"), so
 * the member sees where typing continues after the transcript. It is a decoration: the text is
 * drawn from `data-placeholder` by CSS (`.rumik-after-recording` in `styles.css`) and never enters
 * the document, so the stored body and its Markdown stay as they are. `text` is read on every
 * paint, because the editor keeps the extensions of its first render while the language can change;
 * an empty text draws nothing.
 */
export const AfterRecordingPlaceholder = Extension.create<{ text: () => string }>({
  name: "afterRecordingPlaceholder",
  addOptions() {
    return { text: () => "" };
  },
  addProseMirrorPlugins() {
    const { text } = this.options;
    return [
      new Plugin({
        key,
        props: {
          decorations: ({ doc }) => {
            const hint = text();
            const last = doc.lastChild;
            if (
              hint === "" ||
              last === null ||
              last.type.name !== "paragraph" ||
              last.content.size > 0
            ) {
              return null;
            }
            let hasRecording = false;
            doc.forEach((child) => {
              if (child.type.name === RECORDING_BLOCK_NAME) hasRecording = true;
            });
            if (!hasRecording) return null;
            const from = doc.content.size - last.nodeSize;
            return DecorationSet.create(doc, [
              Decoration.node(from, doc.content.size, {
                class: "rumik-after-recording",
                "data-placeholder": hint,
              }),
            ]);
          },
        },
      }),
    ];
  },
});
