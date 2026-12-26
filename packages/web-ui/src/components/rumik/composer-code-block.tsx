import * as stylex from "@stylexjs/stylex";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { codeBlockStyles } from "./docs/code-block-styles";
import { CODE_LANGUAGE_CATALOG, HIGHLIGHT_LANGUAGES } from "./docs/editor-code-highlight";
import { useUiCopy } from "../../lib/copy/context";

const withClass = (name: string, style: stylex.StyleXStyles): string => {
  const className = stylex.props(style).className;
  return className === undefined ? name : `${name} ${className}`;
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
  const copy = useUiCopy().editor.codeBlock;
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
    <NodeViewWrapper className={withClass("rumik-md-code", codeBlockStyles.block)}>
      <div
        className={withClass("rumik-md-code__bar", codeBlockStyles.header)}
        contentEditable={false}
      >
        <select
          aria-label={copy.language}
          className={withClass("rumik-md-code__language", codeBlockStyles.language)}
          value={language}
          disabled={!editor.isEditable}
          onChange={(event) =>
            updateAttributes({ language: event.target.value === "" ? null : event.target.value })
          }
        >
          <option value="">{copy.plain}</option>
          {CODE_LANGUAGE_CATALOG.filter((entry) => entry.id !== "plain").map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
          {language === "" || known ? null : <option value={language}>{language}</option>}
        </select>
        <button
          type="button"
          className={withClass("rumik-md-code__copy", codeBlockStyles.copy)}
          aria-label={copied ? copy.copied : copy.copyAria}
          onClick={() => {
            void copyText(node.textContent).then((ok) => {
              if (!ok) return;
              setCopied(true);
              if (timer.current !== null) clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? copy.copied : copy.copy}
        </button>
      </div>
      <pre>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

export const composerCodeBlockView = ReactNodeViewRenderer(ComposerCodeBlock);
