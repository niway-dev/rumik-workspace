import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { HIGHLIGHT_LANGUAGES } from "./docs/editor-code-highlight";

const LANGUAGE_LABELS: Record<string, string> = {
  bash: "Bash",
  sh: "Shell",
  ts: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  sql: "SQL",
  md: "Markdown",
  python: "Python",
  rust: "Rust",
  go: "Go",
  css: "CSS",
  html: "HTML",
  yaml: "YAML",
  diff: "Diff",
  graphql: "GraphQL",
  plain: "Plain text",
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A code block of the issue composer: a compact header with the language and a Copy button (shown
 * on hover and keyboard focus), over the editable code. The stored node is the plain `codeBlock`
 * with its `language` attribute, so the body converts to Markdown exactly as before.
 */
function ComposerCodeBlock({ node, updateAttributes, editor }: NodeViewProps) {
  const stored = (node.attrs.language as string | null) ?? "";
  const language = stored === "plain" ? "" : stored;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const known = HIGHLIGHT_LANGUAGES.some((entry) => (entry === "plain" ? "" : entry) === language);

  return (
    <NodeViewWrapper className="rumik-md-code">
      <div className="rumik-md-code__bar" contentEditable={false}>
        <select
          aria-label="Code language"
          className="rumik-md-code__language"
          value={language}
          disabled={!editor.isEditable}
          onChange={(event) =>
            updateAttributes({ language: event.target.value === "" ? null : event.target.value })
          }
        >
          <option value="">Plain text</option>
          {HIGHLIGHT_LANGUAGES.filter((entry) => entry !== "plain").map((entry) => (
            <option key={entry} value={entry}>
              {LANGUAGE_LABELS[entry] ?? entry}
            </option>
          ))}
          {language === "" || known ? null : <option value={language}>{language}</option>}
        </select>
        <button
          type="button"
          className="rumik-md-code__copy"
          aria-label={copied ? "Copied" : "Copy code"}
          onClick={() => {
            void copyText(node.textContent).then((ok) => {
              if (!ok) return;
              setCopied(true);
              if (timer.current !== null) clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export const composerCodeBlockView = ReactNodeViewRenderer(ComposerCodeBlock);
