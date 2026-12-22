import * as stylex from "@stylexjs/stylex";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { CODE_LANGUAGE_CATALOG, HIGHLIGHT_LANGUAGES } from "./docs/editor-code-highlight";

const styles = stylex.create({
  block: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    overflow: "hidden",
  },
  bar: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    fontSize: "13px",
    height: "34px",
    justifyContent: "space-between",
    paddingBlock: 0,
    paddingInlineEnd: "6px",
    paddingInlineStart: "14px",
  },
  language: {
    backgroundColor: "transparent",
    borderRadius: "4px",
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    paddingBlock: "2px",
    paddingInline: "6px",
  },
  copy: {
    backgroundColor: {
      default: "transparent",
      ":focus-visible": v5.hov,
      ":hover": v5.hov,
    },
    borderRadius: "4px",
    borderWidth: 0,
    color: {
      default: v5.ink2,
      ":focus-visible": v5.ink,
      ":hover": v5.ink,
    },
    cursor: "pointer",
    fontFamily: v5.fontUi,
    fontSize: "12px",
    height: "24px",
    paddingInline: "8px",
    transitionDuration: "120ms",
    transitionProperty: "opacity",
  },
});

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
    <NodeViewWrapper className={withClass("rumik-md-code", styles.block)}>
      <div className={withClass("rumik-md-code__bar", styles.bar)} contentEditable={false}>
        <select
          aria-label="Code language"
          className={withClass("rumik-md-code__language", styles.language)}
          value={language}
          disabled={!editor.isEditable}
          onChange={(event) =>
            updateAttributes({ language: event.target.value === "" ? null : event.target.value })
          }
        >
          <option value="">Plain text</option>
          {CODE_LANGUAGE_CATALOG.filter((entry) => entry.id !== "plain").map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
          {language === "" || known ? null : <option value={language}>{language}</option>}
        </select>
        <button
          type="button"
          className={withClass("rumik-md-code__copy", styles.copy)}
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
