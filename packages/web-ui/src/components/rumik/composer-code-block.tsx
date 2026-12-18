import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { CODE_LANGUAGES } from "@rumik/markdown";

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
  const language = (node.attrs.language as string | null) ?? "";
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const known = CODE_LANGUAGES.some((entry) => entry.value === language);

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
          {CODE_LANGUAGES.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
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
