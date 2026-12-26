import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor } from "@tiptap/react";
import { useImperativeHandle, useMemo, useRef, type Ref } from "react";
import { containsAttachment, createComposerExtensions } from "@rumik/markdown";
import { composerCodeBlockView } from "./composer-code-block";
import { CodeBlockHighlight } from "./docs/editor-code-highlight";
import { fileBlockView } from "./file-block-view";
import { readingRootStyle, useReadingAttributes } from "./reading-root";
import {
  attachmentImageView,
  createImageUploadExtension,
  ImageUrlsProvider,
  uploadFiles,
  useDescriptionImages,
  type DescriptionImages,
  type ImageController,
} from "./description-images";
import { useUiCopy } from "../../lib/copy/context";
import { EDITOR_COPY } from "../../lib/copy/editor";

export const COMPOSER_DESCRIPTION_PLACEHOLDER = EDITOR_COPY.composer.placeholder;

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

export type ComposerDescriptionHandle = {
  focus(): void;
  /** Uploads the files as images at the cursor, as a paste would (the attach button's path). */
  attach(files: File[]): void;
};

export type ComposerDescriptionEditorProps = {
  /**
   * The typed document as ProseMirror JSON, or `null` while it is blank. Called on every edit.
   * `hasImage` is true while the document names an uploaded image.
   */
  onChange(content: unknown | null, hasImage: boolean): void;
  /**
   * Image support, for an app that has uploads. Without it a pasted image file is ignored and the
   * editor keeps no image node view.
   */
  images?: DescriptionImages;
  /** Called when the first upload starts and when the last one ends. */
  onUploadingChange?(uploading: boolean): void;
  /** The accessible name of the field. Default `Description`. */
  ariaLabel?: string;
  handleRef?: Ref<ComposerDescriptionHandle>;
  /** A ProseMirror `doc` the editor opens with (read once, at mount); blank when left out. */
  initialContent?: unknown;
};

/**
 * The description field of the new-issue modal: a borderless Markdown editor, controlled only in
 * what it reports (`onChange`). It has no save of its own and no block handles or `/` menu; the
 * dialog sends the document with the create. Cmd/Ctrl+Enter is taken by the dialog in the capture phase and Esc is not
 * taken, so the modal's keys work from inside the editor.
 */
export function ComposerDescriptionEditor({
  onChange,
  images,
  onUploadingChange,
  ariaLabel: hostAriaLabel,
  handleRef,
  initialContent,
}: ComposerDescriptionEditorProps) {
  const words = useUiCopy().editor.composer;
  const ariaLabel = hostAriaLabel ?? words.label;
  const readingAttributes = useReadingAttributes();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const { controller, resolver } = useDescriptionImages(
    images,
    onUploadingChange === undefined ? {} : { onBusyChange: onUploadingChange },
  );
  const controllerRef = useRef<ImageController | null>(null);
  controllerRef.current = images === undefined ? null : controller;
  // One set of extensions per editor: the upload extension reads the controller through a ref.
  const extensions = useMemo(
    () =>
      createComposerExtensions({
        placeholder: words.placeholder,
        codeBlockView: composerCodeBlockView,
        // Always the node view: a remote image in a pasted description is a link, never fetched.
        imageView: attachmentImageView,
        fileBlockView,
        extra: [
          CodeBlockHighlight,
          ...(images === undefined
            ? []
            : [createImageUploadExtension(() => controllerRef.current)]),
        ],
      }),
    // `useEditor` keeps the extensions of its first render, so later changes could not apply.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const editor = useEditor({
    extensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: (initialContent ?? EMPTY_DOC) as typeof EMPTY_DOC,
    editorProps: {
      attributes: { "aria-label": ariaLabel, "aria-multiline": "true", class: "rumik-md" },
    },
    onUpdate: ({ editor: current }) => {
      const content = current.getJSON();
      onChangeRef.current(isBlankDoc(content) ? null : content, containsAttachment(content));
    },
  });
  useImperativeHandle(
    handleRef,
    () => ({
      focus: () => editor?.commands.focus("end"),
      attach: (files) => {
        if (editor === null || controllerRef.current === null) return;
        void uploadFiles(editor, controllerRef.current, files, editor.state.selection.to);
      },
    }),
    [editor],
  );
  return (
    <ImageUrlsProvider value={resolver}>
      <EditorContent editor={editor} {...stylex.props(readingRootStyle)} {...readingAttributes} />
    </ImageUrlsProvider>
  );
}
