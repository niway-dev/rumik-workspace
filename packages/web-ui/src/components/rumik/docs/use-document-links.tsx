import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DocumentChoiceDialog, type DocumentChoiceRequest } from "./document-choice-dialog";
import {
  createDocumentLinksPort,
  DocumentPositionMemory,
  type DocumentCreateRequest,
  type DocumentCreateResult,
  type DocumentLinkInput,
  type DocumentLinksPort,
  type DocumentLinksProp,
} from "./editor-document-links";

/**
 * Where Back finds the caret of a doc the writer left through a link. Module-level on purpose: the
 * editor of a doc is remounted when another doc opens, and the position must outlive it.
 */
const sharedPositions = new DocumentPositionMemory();

export type UseDocumentLinksOptions = {
  input: DocumentLinkInput;
  /** The replica has downloaded the docs of every scope. */
  ready: boolean;
  /** Online, writer access and an editable body. */
  canWrite: boolean;
  /** The source's scope is one the viewer can probably write to; the server still decides. */
  sourceScopeWritable: boolean;
  draftScopeKey?: string;
  newId(): string;
  /** `useDocsActions().createLinkedDoc`: one write per intent, retryable. */
  createLinkedDoc(request: DocumentCreateRequest): Promise<DocumentCreateResult>;
  createdForIntent(intentId: string): DocumentCreateResult | undefined;
  openDoc(docId: string): void;
  /** A toast or message, with an optional action (the recovery link). */
  notify(message: string, action?: { label: string; run(): void }): void;
  /** The member-facing copy of a thrown error. */
  errorMessage(error: unknown): string;
};

export type DocumentLinksHost = {
  port: DocumentLinksPort;
  /** Spread onto the editor view: `{...links.viewProps}` (`documentLinks` is the port). */
  viewProps: DocumentLinksProp;
  /**
   * The editor view's `onResolveGhostLink`: finds the doc a `[[Title]]` ghost means, asks the
   * writer to choose when several match, and creates one only after the writer confirms.
   */
  resolveGhostLink(title: string): Promise<string | null>;
  /** Render once, next to the editor: the choice and creation dialog. */
  dialog: ReactNode;
};

type Pending = { request: DocumentChoiceRequest; settle(key: string | null): void };

/**
 * The shared host side of document references for a Docs screen. It builds the port from the
 * screen's replica data, owns the position memory and the writer's choice dialog, and turns the
 * ghost-click flow into: find, ask when ambiguous, confirm before creating.
 */
export function useDocumentLinks(options: UseDocumentLinksOptions): DocumentLinksHost {
  const latest = useRef(options);
  latest.current = options;
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const closeDialog = useCallback((key: string | null) => {
    pendingRef.current?.settle(key);
    setPending(null);
  }, []);

  // The writer's access ended, or the source doc changed under an open dialog: close it unanswered.
  const sourceDocId = options.input.source.docId;
  useEffect(() => {
    if (!options.canWrite) closeDialog(null);
  }, [options.canWrite, closeDialog]);
  useEffect(() => () => pendingRef.current?.settle(null), [sourceDocId]);

  const port = useMemo(
    () =>
      createDocumentLinksPort({
        input: options.input,
        ready: options.ready,
        canWrite: options.canWrite,
        sourceScopeWritable: options.sourceScopeWritable,
        ...(options.draftScopeKey === undefined ? {} : { draftScopeKey: options.draftScopeKey }),
        newId: options.newId,
        createLinkedDoc: options.createLinkedDoc,
        createdForIntent: options.createdForIntent,
        openDoc: options.openDoc,
        positions: sharedPositions,
        notifyRecovery: (result, reason) =>
          latest.current.notify(
            `Created ${result.key} “${result.title}”, but the link could not be added${
              reason === undefined ? "." : `: ${reason}`
            }`,
            { label: "Open", run: () => latest.current.openDoc(result.docId) },
          ),
      }),
    // The callbacks are read through `latest` or are stable by contract of the host.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [
      options.input,
      options.ready,
      options.canWrite,
      options.sourceScopeWritable,
      options.draftScopeKey,
    ],
  );

  const ask = useCallback(
    (request: DocumentChoiceRequest) =>
      new Promise<string | null>((resolve) => {
        pendingRef.current?.settle(null);
        setPending({ request, settle: resolve });
      }),
    [],
  );

  const resolveGhostLink = useCallback(
    async (title: string): Promise<string | null> => {
      const resolution = port.resolveTitle(title);
      switch (resolution.status) {
        case "unique":
          return resolution.entry.key;
        case "ambiguous":
          return await ask({ kind: "choose", title, candidates: resolution.candidates });
        case "missing": {
          const plan = port.planCreation(title);
          if (plan === null) {
            latest.current.notify(`You cannot create “${title}” from here.`);
            return null;
          }
          return await ask({ kind: "create", intentId: port.newIntentId(), plan });
        }
        case "unavailable":
          latest.current.notify("Your docs are still loading. Try again in a moment.");
          return null;
        case "invalid":
          return null;
      }
    },
    [port, ask],
  );

  const dialog = (
    <DocumentChoiceDialog
      request={pending?.request ?? null}
      onCancel={() => closeDialog(null)}
      onChoose={(entry) => closeDialog(entry.key)}
      onCreate={async (request) => {
        try {
          const created = await port.create(request);
          closeDialog(created.key);
        } catch (error) {
          // The dialog shows this and the retry carries the same intent id.
          throw new Error(latest.current.errorMessage(error));
        }
      }}
    />
  );

  return { port, viewProps: { documentLinks: port }, resolveGhostLink, dialog };
}
