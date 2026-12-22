/**
 * The code block header of the description editor: a compact language selector and a Copy button
 * over every `codeBlock`, so a terminal snippet can be picked, labelled and copied without
 * leaving the page. Used by the Docs page and the issue editor alike.
 *
 *   extensions: [...editorExtensions, CodeBlockSnippet]
 *
 * It is a view of the node, not a change to it: the node stays the `@rumik/markdown` `codeBlock`
 * (`language` is its only attribute), so the saved body and the `.md` mirror are byte-for-byte what
 * they were. The header is `contenteditable="false"` chrome around the editable `<code>`; the
 * language `plain` is a `null` language (a fence with no info string).
 */
import * as stylex from "@stylexjs/stylex";
import { Extension } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import { v5 } from "@rumik/tokens/v5.stylex";
import { HIGHLIGHT_LANGUAGES } from "./editor-code-highlight";

const styles = stylex.create({
  block: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    overflow: "hidden",
    position: "relative",
  },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    height: "34px",
    justifyContent: "space-between",
    paddingInlineEnd: "6px",
    paddingInlineStart: "14px",
    userSelect: "none",
  },
  language: {
    backgroundColor: "transparent",
    borderRadius: "4px",
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    height: "24px",
    paddingInline: "0",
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

/** The languages offered, terminal shells first. `plain` is a fence with no language. */
export const CODE_LANGUAGES = HIGHLIGHT_LANGUAGES;

export type CodeBlockLabels = {
  language: string;
  copy: string;
  copied: string;
  copyFailed: string;
};

const DEFAULT_LABELS: CodeBlockLabels = {
  language: "Code language",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "Copy failed",
};

export type CodeBlockSnippetOptions = { labels?: Partial<CodeBlockLabels> };

/** How long "Copied" stays on the button. */
const COPIED_MS = 1600;

const languageOf = (node: ProseNode): string => {
  const language = node.attrs.language;
  return typeof language === "string" && language !== "" ? language : "plain";
};

export function createCodeBlockView(
  initial: ProseNode,
  view: EditorView,
  getPos: () => number | undefined,
  labels: CodeBlockLabels,
): NodeView {
  let node = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const dom = document.createElement("div");
  dom.className = stylex.props(styles.block).className ?? "";
  dom.setAttribute("data-code-block", "");

  const header = document.createElement("div");
  header.className = stylex.props(styles.header).className ?? "";
  header.contentEditable = "false";

  const select = document.createElement("select");
  select.className = stylex.props(styles.language).className ?? "";
  select.setAttribute("aria-label", labels.language);
  const syncOptions = () => {
    const current = languageOf(node);
    // A language the list does not know (`python`, written elsewhere) stays selectable, so
    // opening the block never rewrites it.
    const values = (CODE_LANGUAGES as readonly string[]).includes(current)
      ? [...CODE_LANGUAGES]
      : [...CODE_LANGUAGES, current];
    select.replaceChildren(
      ...values.map((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        return option;
      }),
    );
    select.value = current;
  };

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = stylex.props(styles.copy).className ?? "";
  const showCopy = (label: string) => {
    copy.textContent = label;
    copy.setAttribute("aria-label", label === labels.copy ? `${labels.copy} code` : label);
  };
  showCopy(labels.copy);

  // The Copy button shows on hover or focus; the language stays readable all the time. Opacity is
  // set from here because StyleX cannot style a child from its parent's hover.
  let hovered = false;
  let focused = false;
  const reveal = () => {
    copy.style.opacity = hovered || focused ? "1" : "0";
  };
  reveal();
  dom.addEventListener("mouseenter", () => {
    hovered = true;
    reveal();
  });
  dom.addEventListener("mouseleave", () => {
    hovered = false;
    reveal();
  });
  dom.addEventListener("focusin", () => {
    focused = true;
    reveal();
  });
  dom.addEventListener("focusout", (event) => {
    // Focus moving between the select and the button stays inside the block.
    if (event.relatedTarget instanceof Node && dom.contains(event.relatedTarget)) return;
    focused = false;
    reveal();
  });

  select.addEventListener("change", () => {
    const pos = getPos();
    if (pos === undefined || !view.editable) {
      select.value = languageOf(node);
      return;
    }
    const language = select.value === "plain" ? null : select.value;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language }));
  });

  copy.addEventListener("click", () => {
    clearTimeout(timer);
    const done = (label: string) => {
      showCopy(label);
      timer = setTimeout(() => showCopy(labels.copy), COPIED_MS);
    };
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) return done(labels.copyFailed);
    clipboard.writeText(node.textContent).then(
      () => done(labels.copied),
      () => done(labels.copyFailed),
    );
  });

  header.append(select, copy);

  const pre = document.createElement("pre");
  const code = document.createElement("code");
  pre.append(code);
  const syncLanguage = () => {
    const language = node.attrs.language;
    code.className = typeof language === "string" && language !== "" ? `language-${language}` : "";
    syncOptions();
    select.disabled = !view.editable;
  };
  syncLanguage();
  dom.append(header, pre);

  return {
    dom,
    contentDOM: code,
    update(updated) {
      if (updated.type !== node.type) return false;
      node = updated;
      syncLanguage();
      return true;
    },
    // Clicks and keys in the header belong to the header, not to the editor.
    stopEvent: (event) => header.contains(event.target as Node),
    ignoreMutation: (mutation) => !code.contains(mutation.target),
    destroy() {
      clearTimeout(timer);
    },
  };
}

export const CodeBlockSnippet = Extension.create<CodeBlockSnippetOptions>({
  name: "codeBlockSnippet",

  addProseMirrorPlugins() {
    const labels = { ...DEFAULT_LABELS, ...this.options.labels };
    return [
      new Plugin({
        props: {
          nodeViews: {
            codeBlock: (node, view, getPos) => createCodeBlockView(node, view, getPos, labels),
          },
        },
      }),
    ];
  },
});
