/**
 * The `/link` command of the Docs editor: turn typed text and an address into a link mark, in
 * place of the `/link` the writer typed.
 *
 *   const session = openUrlLinkSession(editor, range);   // when the command is chosen
 *   session.isStale()                                     // the place changed while a dialog was open
 *   applyUrlLink(session, { url, text });                 // one transaction, one undo
 *
 * `parseExternalUrl` is the only gate an address passes. It accepts `http`, `https` and `mailto`
 * and refuses everything else (`javascript:`, `data:`, `file:`, relative paths, addresses with
 * credentials or hidden whitespace), so a link a writer can create is a link the editor can open.
 */
import { isMentionHref } from "@rumik/markdown/mentions";
import type { Editor } from "@tiptap/react";
import type { DocRange } from "./editor-commands";

export type UrlLinkIssue = "empty" | "unsupported" | "invalid" | "credentials";

export type ParsedUrl = { ok: true; href: string } | { ok: false; issue: UrlLinkIssue };

const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const MAX_URL_LENGTH = 2048;
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** `localhost:3000/x` and `example.com:8080` start like a scheme but are a host and a port. */
const HOST_AND_PORT = /^[^:/?#@\s]+:\d+(?:[/?#]|$)/;
const FORBIDDEN = /[\s\p{Cc}<>"\\`]/u;
const BARE_HOST = /^(?:localhost|(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,})(?::\d+)?(?:[/?#]|$)/iu;
const BARE_EMAIL = /^[^\s@/:?#]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,}$/u;

/**
 * Validates an address a writer typed. A bare `example.com` becomes `https://example.com` and a
 * bare `me@example.com` becomes `mailto:me@example.com`. Whatever else the writer typed is kept as
 * typed (only the scheme is lower-cased), so the link reads back as written.
 */
export function parseExternalUrl(input: string): ParsedUrl {
  const raw = input.trim();
  if (raw === "") return { ok: false, issue: "empty" };
  if (raw.startsWith("//")) return { ok: false, issue: "invalid" };

  const scheme = HOST_AND_PORT.test(raw) ? null : SCHEME.exec(raw);
  const lowered = scheme ? `${scheme[1]!.toLowerCase()}:` : null;
  if (lowered !== null && !ALLOWED_SCHEMES.has(lowered)) return { ok: false, issue: "unsupported" };
  if (raw.length > MAX_URL_LENGTH || FORBIDDEN.test(raw)) return { ok: false, issue: "invalid" };

  let candidate: string;
  if (scheme && lowered !== null) {
    candidate = lowered + raw.slice(scheme[0].length);
  } else if (BARE_EMAIL.test(raw)) {
    candidate = `mailto:${raw}`;
  } else if (BARE_HOST.test(raw)) {
    candidate = `https://${raw}`;
  } else {
    return { ok: false, issue: "invalid" };
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, issue: "invalid" };
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) return { ok: false, issue: "unsupported" };
  if (url.protocol === "mailto:") {
    const address = decodeMailbox(url.pathname);
    return address === null ? { ok: false, issue: "invalid" } : { ok: true, href: candidate };
  }
  if (url.username !== "" || url.password !== "") return { ok: false, issue: "credentials" };
  if (url.hostname === "") return { ok: false, issue: "invalid" };
  // The reserved mention host is how a member mention is stored: a typed address must never forge one.
  if (isMentionHref(candidate)) return { ok: false, issue: "unsupported" };
  return { ok: true, href: candidate };
}

/** The first mailbox of a `mailto:` path, when it looks like `name@host`. */
function decodeMailbox(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  const first = decoded.split(",")[0]!;
  return /^[^@\s]+@[^@\s]+$/.test(first) ? first : null;
}

/** What the writer typed in the dialog. `text` is optional: the address stands in for it. */
export type UrlLinkValues = { url: string; text: string };

export type UrlLinkApplyResult =
  | { ok: true }
  | { ok: false; reason: "read-only" | "stale" | "no-link-here" | UrlLinkIssue };

/**
 * The place a `/link` was chosen in. It follows the trigger text through every change to the
 * document while a dialog is open, and says when that place is no longer what the writer chose.
 */
export type UrlLinkSession = {
  readonly editor: Editor;
  /** Pre-populated values when editing selected text or an existing web link. */
  readonly initialUrl: string;
  readonly initialText: string;
  /** The trigger or selection text now, or null when it was edited, removed or read-only. */
  currentRange(): DocRange | null;
  isStale(): boolean;
  /** Stops following the document. Idempotent. */
  dispose(): void;
};

export function openUrlLinkSession(
  editor: Editor,
  range: DocRange,
  initial: Partial<UrlLinkValues> = {},
): UrlLinkSession {
  let from = range.from;
  let to = range.to;
  const size = editor.state.doc.content.size;
  let broken = !editor.isEditable || range.from < 0 || range.to > size || range.from >= range.to;
  const expected = broken ? "" : editor.state.doc.textBetween(range.from, range.to, "\n", "\n");

  const onTransaction = ({
    transaction,
  }: {
    transaction: { docChanged: boolean; mapping: { map(pos: number, assoc?: number): number } };
  }) => {
    if (broken || !transaction.docChanged) return;
    // Edits at either edge belong to the text around the trigger, not to the trigger itself.
    from = transaction.mapping.map(from, 1);
    to = transaction.mapping.map(to, -1);
  };
  editor.on("transaction", onTransaction);

  const textNow = (): string | null => {
    const doc = editor.state.doc;
    if (from < 0 || to > doc.content.size || from >= to) return null;
    return doc.textBetween(from, to, "\n", "\n");
  };

  const session: UrlLinkSession = {
    editor,
    initialUrl: initial.url ?? "",
    initialText: initial.text ?? "",
    currentRange() {
      if (broken || editor.isDestroyed || !editor.isEditable) return null;
      return textNow() === expected ? { from, to } : null;
    },
    isStale() {
      return session.currentRange() === null;
    },
    dispose() {
      broken = true;
      editor.off("transaction", onTransaction);
    },
  };
  return session;
}

/** True when every node between `from` and `to` is text without a mention link or inline code. */
function isPlainTextRange(doc: Editor["state"]["doc"], from: number, to: number): boolean {
  let plain = true;
  doc.nodesBetween(from, to, (node) => {
    if (!plain || !node.isInline) return plain;
    if (
      !node.isText ||
      node.marks.some(
        (mark) =>
          mark.type.name === "code" ||
          (mark.type.name === "link" &&
            typeof mark.attrs.href === "string" &&
            isMentionHref(mark.attrs.href)),
      )
    ) {
      plain = false;
    }
    return plain;
  });
  return plain;
}

/**
 * Opens a web-link session for the current text selection or the enclosing web link at the caret
 * (for `Mod+K`). Returns `null` when there is neither selected text nor an editable web link, or
 * when the caret sits inside a member mention or code.
 */
export function openUrlLinkSessionForSelection(editor: Editor): UrlLinkSession | null {
  if (editor.isDestroyed || !editor.isEditable) return null;
  const { state } = editor;
  const linkType = state.schema.marks.link;
  if (!linkType) return null;
  const { selection, doc } = state;
  const { $from } = selection;
  if (!$from.parent.inlineContent || !$from.parent.type.allowsMarkType(linkType)) return null;
  if ($from.marks().some((mark) => mark.type === state.schema.marks.code)) return null;

  // Find an existing non-mention link mark covering the caret or selection start.
  const activeLink = $from
    .marks()
    .find(
      (mark) =>
        mark.type === linkType &&
        typeof mark.attrs.href === "string" &&
        !isMentionHref(mark.attrs.href),
    );
  const existingHref = typeof activeLink?.attrs.href === "string" ? activeLink.attrs.href : "";

  if (!selection.empty) {
    // One textblock of plain text only: a range across blocks, or holding an image, a mention or
    // code, would be flattened into a single text node by the replacement.
    if (!selection.$to.sameParent($from) || !isPlainTextRange(doc, selection.from, selection.to)) {
      return null;
    }
    const selectedText = doc.textBetween(selection.from, selection.to, " ", " ");
    return openUrlLinkSession(
      editor,
      { from: selection.from, to: selection.to },
      { url: existingHref, text: selectedText },
    );
  }

  if (activeLink === undefined) return null;
  // Expand to the full extent of the enclosing web link in the current textblock.
  const blockStart = $from.start();
  let from = $from.pos;
  let to = $from.pos;
  let found = false;
  $from.parent.forEach((child, offset) => {
    if (!child.isText) return;
    const childFrom = blockStart + offset;
    const childTo = childFrom + child.nodeSize;
    const sameLink = child.marks.some(
      (mark) => mark.type === linkType && mark.attrs.href === existingHref,
    );
    if (!sameLink) return;
    if (childFrom <= $from.pos && $from.pos <= childTo) {
      from = childFrom;
      to = childTo;
      found = true;
    } else if (found && childFrom === to) {
      to = childTo;
    }
  });
  if (!found || from >= to) return null;
  return openUrlLinkSession(
    editor,
    { from, to },
    { url: existingHref, text: doc.textBetween(from, to, " ", " ") },
  );
}

/**
 * Replaces the trigger text with the link text carrying a link mark, in one transaction: one undo
 * brings back the `/link` the writer typed. Marks already at the caret (bold, italic) are kept;
 * the caret lands after the link and typing continues outside it. Returns why it did nothing, and
 * leaves the document untouched, when the place is stale, the editor is read-only or the address is
 * refused.
 */
export function applyUrlLink(session: UrlLinkSession, values: UrlLinkValues): UrlLinkApplyResult {
  const { editor } = session;
  if (editor.isDestroyed || !editor.isEditable) return { ok: false, reason: "read-only" };
  const parsed = parseExternalUrl(values.url);
  if (!parsed.ok) return { ok: false, reason: parsed.issue };
  const range = session.currentRange();
  if (range === null) return { ok: false, reason: "stale" };

  const { state } = editor;
  const linkType = state.schema.marks.link;
  if (!linkType) return { ok: false, reason: "no-link-here" };
  const $from = state.doc.resolve(range.from);
  if (!$from.parent.inlineContent || !$from.parent.type.allowsMarkType(linkType)) {
    return { ok: false, reason: "no-link-here" };
  }

  const label = values.text.replace(/\s+/g, " ").trim() || parsed.href.replace(/^mailto:/, "");
  const around = $from.marks();
  const marks = linkType.create({ href: parsed.href }).addToSet(around);
  // Inline code excludes every other mark: a link there would silently not be one.
  if (!marks.some((mark) => mark.type === linkType)) return { ok: false, reason: "no-link-here" };

  // prosemirror-history's `closeHistory` key (a PluginKey named "closeHistory"): it ends the typing
  // event before this step, so one undo undoes the link only. The undo test fails if it goes inert.
  const tr = state.tr
    .setMeta("closeHistory$", true)
    .replaceWith(range.from, range.to, state.schema.text(label, marks));
  // The caret, mapped through the replacement, already sits after the new text.
  tr.setStoredMarks(around.filter((mark) => mark.type !== linkType));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return { ok: true };
}

export type UrlLinkMessages = {
  title: string;
  description: string;
  urlLabel: string;
  urlPlaceholder: string;
  textLabel: string;
  textHint: string;
  cancel: string;
  submit: string;
  empty: string;
  unsupported: string;
  invalid: string;
  credentials: string;
  stale: string;
  readOnly: string;
  noLinkHere: string;
};

export const DEFAULT_URL_LINK_MESSAGES: UrlLinkMessages = {
  title: "Add a link",
  description: "Link text to a web page or an email address.",
  urlLabel: "Address",
  urlPlaceholder: "https://example.com",
  textLabel: "Text",
  textHint: "Optional. The address is shown when this is empty.",
  cancel: "Cancel",
  submit: "Add link",
  empty: "Enter an address.",
  unsupported: "Only http, https and mailto addresses can be linked.",
  invalid: "This is not a valid web or email address.",
  credentials: "Remove the user name and password from the address.",
  stale: "The text where this link goes has changed. Cancel and run /link again.",
  readOnly: "This document is read-only.",
  noLinkHere: "A link cannot be added at this position.",
};

/** The member-facing sentence for a refusal. */
export function describeUrlLinkFailure(
  reason: Exclude<UrlLinkApplyResult, { ok: true }>["reason"],
  messages: UrlLinkMessages = DEFAULT_URL_LINK_MESSAGES,
): string {
  switch (reason) {
    case "read-only":
      return messages.readOnly;
    case "stale":
      return messages.stale;
    case "no-link-here":
      return messages.noLinkHere;
    default:
      return messages[reason];
  }
}
