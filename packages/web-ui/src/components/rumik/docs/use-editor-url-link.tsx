import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { CommandActionContext } from "./editor-commands";
import { EditorUrlLinkDialog } from "./editor-url-link-dialog";
import {
  applyUrlLink,
  describeUrlLinkFailure,
  openUrlLinkSession,
  openUrlLinkSessionForSelection,
  type UrlLinkMessages,
  type UrlLinkSession,
} from "./editor-url-link";
import { useUiCopy } from "../../../lib/copy/context";
import { urlLinkMessagesFrom } from "./editor-copy";

export type UseEditorUrlLinkOptions = {
  /** Localized copy; any key left out keeps its English default. */
  messages?: Partial<UrlLinkMessages>;
};

export type EditorUrlLinkHost = {
  /**
   * The handler of the `/link` command: `actions={{ ...actions, link: urlLink.action }}` on
   * `createCommandProvider`. Stable between renders.
   */
  action(context: CommandActionContext): void;
  /**
   * Opens the link dialog for the current text selection or enclosing web link (`Mod+K`).
   * Returns `true` when it opened.
   */
  openSelection(editor: Editor): boolean;
  /** Render once, next to the editor. */
  dialog: ReactNode;
};

/**
 * The host side of `/link`: opens a dialog for the address and the text, and replaces the typed
 * `/link` with a linked text in one transaction (one undo restores the `/link`). Cancelling leaves
 * the document as it was. If the trigger text is edited or removed while the dialog is open, or
 * the editor goes read-only, nothing is inserted: the dialog says so and Add stays disabled.
 */
export function useEditorUrlLink(options: UseEditorUrlLinkOptions = {}): EditorUrlLinkHost {
  const copy = useUiCopy().editor;
  const messages: UrlLinkMessages = { ...urlLinkMessagesFrom(copy), ...options.messages };
  const [session, setSession] = useState<UrlLinkSession | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const sessionRef = useRef<UrlLinkSession | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const close = useCallback(() => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
    setSession(null);
    setBlocked(null);
  }, []);

  const action = useCallback(({ editor, range }: CommandActionContext) => {
    sessionRef.current?.dispose();
    const next = openUrlLinkSession(editor, range);
    sessionRef.current = next;
    setSession(next);
    setBlocked(next.isStale() ? describeUrlLinkFailure("stale", messagesRef.current) : null);
  }, []);

  const openSelection = useCallback((editor: Editor) => {
    const next = openUrlLinkSessionForSelection(editor);
    if (next === null) return false;
    sessionRef.current?.dispose();
    sessionRef.current = next;
    setSession(next);
    setBlocked(next.isStale() ? describeUrlLinkFailure("stale", messagesRef.current) : null);
    return true;
  }, []);

  // While the dialog is open, follow the editor: a changed place or a read-only editor blocks Add.
  useEffect(() => {
    if (session === null) return;
    const { editor } = session;
    const check = () => {
      if (editor.isDestroyed) return close();
      if (!editor.isEditable) return setBlocked(messagesRef.current.readOnly);
      setBlocked(session.isStale() ? messagesRef.current.stale : null);
    };
    editor.on("transaction", check);
    editor.on("update", check); // `setEditable` emits only this
    editor.on("destroy", close);
    return () => {
      editor.off("transaction", check);
      editor.off("update", check);
      editor.off("destroy", close);
    };
  }, [session, close]);

  useEffect(() => () => sessionRef.current?.dispose(), []);

  const dialog = (
    <EditorUrlLinkDialog
      open={session !== null}
      blockedMessage={blocked}
      initialUrl={session?.initialUrl}
      initialText={session?.initialText}
      messages={options.messages}
      onCancel={() => {
        const editor = session?.editor;
        close();
        if (editor && !editor.isDestroyed) editor.view.focus();
      }}
      onSubmit={(values) => {
        if (session === null) return null;
        const result = applyUrlLink(session, values);
        if (!result.ok) return describeUrlLinkFailure(result.reason, messagesRef.current);
        close();
        return null;
      }}
    />
  );

  return { action, openSelection, dialog };
}
