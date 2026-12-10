import { useRef, useState } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  editorExtensions,
  markdownToProsemirror,
  prosemirrorToMarkdown,
  UnsupportedMarkdownError,
} from "@rumik/markdown";

/**
 * Dev screen for the Markdown <-> editor round trip. It needs no account, so it sits outside
 * `_authenticated`, and it is a 404 in a production build.
 */
export const Route = createFileRoute("/dev/markdown")({
  beforeLoad: () => {
    if (import.meta.env.PROD) throw notFound();
  },
  component: MarkdownRoundTrip,
});

const SAMPLE = `# Round trip

A paragraph with **bold**, *italic* and a [[RUM-1]] link.

- [x] a task
- [ ] another task

> [!NOTE]
> A callout.
`;

const SAMPLE_CONTENT = markdownToProsemirror(SAMPLE).content;

type Failure = { line: number; construct: string; message: string };

function MarkdownRoundTrip() {
  const [markdown, setMarkdown] = useState(SAMPLE);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The frontmatter is not editor content; it rides along so the editor side keeps it.
  const frontmatter = useRef<string | null>(null);

  const editor = useEditor({
    extensions: editorExtensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: SAMPLE_CONTENT,
    onUpdate: ({ editor: current }) => {
      setMarkdown(
        prosemirrorToMarkdown({ frontmatter: frontmatter.current, content: current.getJSON() }),
      );
      setFailure(null);
    },
  });

  function onMarkdownChange(next: string) {
    setMarkdown(next);
    try {
      const parsed = markdownToProsemirror(next);
      frontmatter.current = parsed.frontmatter;
      // `emitUpdate: false` keeps the editor from writing its own serialization back over the textarea.
      editor?.commands.setContent(parsed.content, { emitUpdate: false });
      setFailure(null);
    } catch (error) {
      if (!(error instanceof UnsupportedMarkdownError)) throw error;
      // The editor keeps its last good state.
      setFailure({ line: error.line, construct: error.construct, message: error.message });
    }
  }

  return (
    <main style={{ padding: 16, fontFamily: "sans-serif" }}>
      <h1>Markdown round trip</h1>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <section aria-label="Editor">
          <h2>Editor</h2>
          <div style={{ border: "1px solid #888", padding: 8, minHeight: 320 }}>
            <EditorContent editor={editor} />
          </div>
        </section>
        <section aria-label="Markdown">
          <h2>Markdown</h2>
          <textarea
            aria-label="Markdown source"
            value={markdown}
            onChange={(event) => onMarkdownChange(event.target.value)}
            spellCheck={false}
            style={{
              width: "100%",
              minHeight: 320,
              fontFamily: "monospace",
              boxSizing: "border-box",
            }}
          />
          {failure ? (
            <p role="alert" style={{ color: "#b00020" }}>
              Unsupported Markdown, the editor keeps its last good state. line:{" "}
              <strong data-testid="failure-line">{failure.line}</strong> construct:{" "}
              <strong data-testid="failure-construct">{failure.construct}</strong>
            </p>
          ) : null}
        </section>
      </div>
    </main>
  );
}
