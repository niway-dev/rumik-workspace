import { EditorContent, useEditor } from "@tiptap/react";
import { useImperativeHandle, useRef, type Ref } from "react";
import { createComposerExtensions } from "@rumik/markdown";
import { composerCodeBlockView } from "./composer-code-block";

export const COMPOSER_DESCRIPTION_PLACEHOLDER = "Add description… (Markdown supported)";

const extensions = createComposerExtensions({
  placeholder: COMPOSER_DESCRIPTION_PLACEHOLDER,
  codeBlockView: composerCodeBlockView,
});

const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

type DocNode = { type?: string; text?: string; content?: DocNode[] };

/** True when the document holds nothing a reader would see: empty paragraphs or only spaces. */
export function isBlankDoc(doc: unknown): boolean {
  const nodes = (doc as DocNode | null)?.content ?? [];
  return nodes.every(
    (node) =>
      node.type === "paragraph" &&
      (node.content ?? []).every(
        (child) => child.type === "text" && (child.text ?? "").trim() === "",
      ),
  );
}

export type ComposerDescriptionHandle = { focus(): void };

export type ComposerDescriptionEditorProps = {
  /** The typed document as ProseMirror JSON, or `null` while it is blank. Called on every edit. */
  onChange(content: unknown | null): void;
  /** The accessible name of the field. Default `Description`. */
  ariaLabel?: string;
  handleRef?: Ref<ComposerDescriptionHandle>;
};

/**
 * The description field of the new-issue modal: a borderless Markdown editor, controlled only in
 * what it reports (`onChange`). It has no save of its own and no block handles or `/` menu; the
 * dialog sends the document with the create. Cmd/Ctrl+Enter is left to the dialog and Esc is not
 * taken, so the modal's keys work from inside the editor.
 */
export function ComposerDescriptionEditor({
  onChange,
  ariaLabel = "Description",
  handleRef,
}: ComposerDescriptionEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const editor = useEditor({
    extensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: EMPTY_DOC,
    editorProps: {
      attributes: { "aria-label": ariaLabel, "aria-multiline": "true", class: "rumik-md" },
    },
    onUpdate: ({ editor: current }) => {
      const content = current.getJSON();
      onChangeRef.current(isBlankDoc(content) ? null : content);
    },
  });
  useImperativeHandle(handleRef, () => ({ focus: () => editor?.commands.focus("end") }), [editor]);
  return <EditorContent editor={editor} />;
}
