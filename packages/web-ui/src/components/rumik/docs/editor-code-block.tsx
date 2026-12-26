/**
 * The code block view of the docs editor, the issue composer and the read-only block view: one
 * header with the language by name, a searchable selector and an icon Copy button.
 *
 *   extensions: [...createEditorExtensions({ codeBlockView: codeBlockNodeView })]
 *
 * It is a view of the node, not a change to it: the node stays the `@rumik/markdown` `codeBlock`
 * (`language` is its only attribute), so the saved body and the `.md` mirror are byte-for-byte what
 * they were. The header is `contenteditable="false"` chrome around the editable `<code>`; the
 * language `plain` is a `null` language (a fence with no info string). See
 * `docs/features/docs-bank.md` ("A code block's header is editor chrome, not content").
 */
import * as stylex from "@stylexjs/stylex";
import { closeHistory } from "@tiptap/pm/history";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ChipPicker, type ChipOption } from "../chip-picker";
import { useUiCopy } from "../../../lib/copy/context";
import { codeBlockStyles as styles } from "./code-block-styles";
import { CODE_LANGUAGE_CATALOG, HIGHLIGHT_LANGUAGES } from "./editor-code-highlight";

/** Every language id in the catalog; `plain` is a fence with no language. */
export const CODE_LANGUAGES = HIGHLIGHT_LANGUAGES;

/** How long "Copied" (or "Copy failed") stays on the button. */
const COPIED_MS = 2000;

const LANGUAGE_COLLATOR = new Intl.Collator("en", { sensitivity: "base" });

function languageId(language: string | null | undefined): string {
  return typeof language === "string" && language !== "" ? language : "plain";
}

function languageLabel(language: string | null | undefined, plainLabel: string): string {
  const id = languageId(language);
  if (id === "plain") return plainLabel;
  return CODE_LANGUAGE_CATALOG.find((entry) => entry.id === id)?.label ?? id;
}

function languageOptions(current: string, plainLabel: string): ChipOption[] {
  const options: ChipOption[] = CODE_LANGUAGE_CATALOG.filter((entry) => entry.id !== "plain").map(
    (entry) => ({ value: entry.id, label: entry.label }),
  );
  if (current !== "plain" && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: current });
  }
  options.sort((left, right) => LANGUAGE_COLLATOR.compare(left.label, right.label));
  options.push({ value: "plain", label: plainLabel });
  return options;
}

export type CodeBlockHeaderProps = {
  language: string | null;
  code: string;
  onLanguageChange?: (language: string | null) => void;
  disabled?: boolean;
  onReturnToCode?: () => void;
};

export function CodeBlockHeader({
  language,
  code,
  onLanguageChange,
  disabled = false,
  onReturnToCode,
}: CodeBlockHeaderProps) {
  const copy = useUiCopy().editor.codeBlock;
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, []);
  const current = languageId(language);

  const finishCopy = (next: "copied" | "failed") => {
    if (!alive.current) return;
    setStatus(next);
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (alive.current) setStatus("idle");
    }, COPIED_MS);
  };

  const copyCode = () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      finishCopy("failed");
      return;
    }
    void clipboard.writeText(code).then(
      () => finishCopy("copied"),
      () => finishCopy("failed"),
    );
  };

  const statusText = status === "idle" ? "" : status === "copied" ? copy.copied : copy.copyFailed;

  return (
    <div contentEditable={false} data-code-block-header="" {...stylex.props(styles.header)}>
      {onLanguageChange === undefined ? (
        <span {...stylex.props(styles.languageName)}>{languageLabel(language, copy.plain)}</span>
      ) : (
        <ChipPicker
          label={copy.language}
          variant="code"
          value={current}
          options={languageOptions(current, copy.plain)}
          searchPlaceholder={copy.search}
          disabled={disabled}
          onChange={(next) => onLanguageChange(next === "plain" ? null : next)}
          onOpenChange={(open, reason) => {
            if (
              !open &&
              (reason === "escape-key" || reason === "item-press" || reason === "list-navigation")
            ) {
              onReturnToCode?.();
            }
          }}
        />
      )}
      <span {...stylex.props(styles.copyArea)}>
        <button
          type="button"
          aria-label={
            status === "idle" ? copy.copyAria : status === "copied" ? copy.copied : copy.copyFailed
          }
          onClick={copyCode}
          {...stylex.props(
            styles.copy,
            status === "copied" && styles.copyDone,
            status === "failed" && styles.copyFailed,
          )}
        >
          {status === "copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
          {status === "idle" ? null : <span>{statusText}</span>}
        </button>
        <span role="status" aria-live="polite" {...stylex.props(styles.srOnly)}>
          {statusText}
        </span>
      </span>
    </div>
  );
}

export function CodeBlockNodeView({ node, editor, getPos }: NodeViewProps) {
  const editable = useEditorState({
    editor,
    selector: ({ editor: current }) => current.isEditable,
  });
  const stored =
    typeof node.attrs.language === "string" && node.attrs.language !== ""
      ? (node.attrs.language as string)
      : null;

  const changeLanguage = (next: string | null) => {
    if (!editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const current = editor.state.doc.nodeAt(pos);
    if (current === null || current.type.name !== "codeBlock") return;
    if (languageId(current.attrs.language) === languageId(next)) return;
    const tr = closeHistory(editor.state.tr);
    tr.setNodeMarkup(pos, undefined, { ...current.attrs, language: next });
    editor.view.dispatch(tr);
  };

  const returnToCode = () => {
    if (!editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const current = editor.state.doc.nodeAt(pos);
    if (current === null || current.type.name !== "codeBlock") return;
    const end = pos + current.nodeSize - 1;
    const { selection } = editor.state;
    if (selection.from >= pos + 1 && selection.to <= end) {
      editor.commands.focus();
      return;
    }
    editor.chain().focus().setTextSelection(end).run();
  };

  return (
    <NodeViewWrapper data-code-block="" className={stylex.props(styles.block).className}>
      <CodeBlockHeader
        language={stored}
        code={node.textContent}
        disabled={!editable}
        onLanguageChange={changeLanguage}
        onReturnToCode={returnToCode}
      />
      <pre>
        <NodeViewContent<"code">
          as="code"
          className={stored === null ? undefined : `language-${stored}`}
        />
      </pre>
    </NodeViewWrapper>
  );
}

const CODE_BLOCK_NODE_VIEW_OPTIONS = {
  stopEvent: ({ event }: { event: Event }) => {
    const target = event.target;
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    return element !== null && element.closest("[data-code-block-header]") !== null;
  },
};

export const codeBlockNodeView = ReactNodeViewRenderer(
  CodeBlockNodeView,
  CODE_BLOCK_NODE_VIEW_OPTIONS,
);
