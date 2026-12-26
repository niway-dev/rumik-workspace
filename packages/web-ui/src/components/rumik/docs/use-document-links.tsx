import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DocumentChoiceDialog, type DocumentChoiceRequest } from "./document-choice-dialog";
import {
  createDocumentLinksPort,
  DocumentPositionMemory,
  type DocumentCreateRequest,
  type DocumentCreateResult,
  type DocumentLinkEntry,
  type DocumentLinkInput,
  type DocumentLinksPort,
  type DocumentLinksProp,
} from "./editor-document-links";
import { useUiCopy } from "../../../lib/copy/context";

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

/**
 * What the editor view needs besides the port to create docs for links: the preview, the doc a
 * ghost click created, and the "link placed" notice. The host's dialog and toast stay here.
 */
export type DocumentCreationFlow = {
  /**
   * Opens the creation preview for a typed title (empty for `/new`) and resolves with the doc once
   * the writer confirmed and it was created, or `null` when they cancelled.
   */
  request(title: string): Promise<DocumentCreateResult | null>;
  /** The doc a confirmed creation made under `key`, once: a ghost whose link must still be placed. */
  takeCreated(key: string): DocumentCreateResult | undefined;
  /** The link to a doc this flow created is in the text: say so and offer to open it. */
  linked(result: DocumentCreateResult): void;
};

export type DocumentLinksViewProps = DocumentLinksProp & { documentCreation: DocumentCreationFlow };

export type DocumentLinksHost = {
  port: DocumentLinksPort;
  /** Spread onto the editor view: `{...links.viewProps}` (`documentLinks` is the port). */
  viewProps: DocumentLinksViewProps;
  /**
   * The editor view's `onResolveGhostLink`: finds the doc a `[[Title]]` ghost means, asks the
   * writer to choose when several match, and creates one only after the writer confirms.
   */
  resolveGhostLink(title: string): Promise<string | null>;
  /** Render once, next to the editor: the choice and creation dialog. */
  dialog: ReactNode;
};

type Settled = {
  key: string;
  created?: DocumentCreateResult;
  chosen?: DocumentLinkEntry;
} | null;
type Pending = { request: DocumentChoiceRequest; settle(answer: Settled): void };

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

  const closeDialog = useCallback((answer: Settled) => {
    pendingRef.current?.settle(answer);
    setPending(null);
  }, []);

  // A confirmed creation whose answer has not arrived: it may already be written, so its dialog
  // outlives a lost access or a source switch until the answer says which doc exists. The view
  // then finds it can no longer link and hands the doc to recovery instead of losing it.
  const creatingRef = useRef(false);
  // The writer's access ended, or the source doc changed under an open dialog: close it unanswered.
  const sourceDocId = options.input.source.docId;
  useEffect(() => {
    if (!options.canWrite && !creatingRef.current) closeDialog(null);
  }, [options.canWrite, closeDialog]);
  useEffect(
    () => () => {
      if (!creatingRef.current) pendingRef.current?.settle(null);
    },
    [sourceDocId],
  );

  const copy = useUiCopy().docs.links;
  const port = useMemo(
    () =>
      createDocumentLinksPort({
        words: copy,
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
            reason === undefined
              ? copy.linkFailed({ key: result.key, title: result.title })
              : copy.linkFailedWhy({ key: result.key, title: result.title, reason }),
            { label: copy.open, run: () => latest.current.openDoc(result.docId) },
          ),
      }),
    // The callbacks are read through `latest` or are stable by contract of the host.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [
      copy,
      options.input,
      options.ready,
      options.canWrite,
      options.sourceScopeWritable,
      options.draftScopeKey,
    ],
  );

  const ask = useCallback(
    (request: DocumentChoiceRequest) =>
      new Promise<Settled>((resolve) => {
        pendingRef.current?.settle(null);
        setPending({ request, settle: resolve });
      }),
    [],
  );

  // The doc each ghost click created, until the view places its link or gives up.
  const createdForGhost = useRef(new Map<string, DocumentCreateResult>());
  const portRef = useRef(port);
  portRef.current = port;
  const resolveGhostLink = useCallback(
    async (title: string): Promise<string | null> => {
      const resolution = portRef.current.resolveTitle(title);
      switch (resolution.status) {
        case "unique":
          return resolution.entry.key;
        case "ambiguous":
          return (
            (await ask({ kind: "choose", title, candidates: resolution.candidates }))?.key ?? null
          );
        case "missing": {
          const plan = portRef.current.planCreation(title);
          if (plan === null) {
            latest.current.notify(copy.cannotCreateNamed({ title }));
            return null;
          }
          const answer = await ask({
            kind: "create",
            intentId: portRef.current.newIntentId(),
            plan,
          });
          if (answer?.created !== undefined)
            createdForGhost.current.set(answer.key, answer.created);
          return answer?.key ?? null;
        }
        case "unavailable":
          latest.current.notify(copy.stillLoading);
          return null;
        case "invalid":
          return null;
      }
    },
    [ask, copy],
  );

  const documentCreation = useMemo<DocumentCreationFlow>(
    () => ({
      request: async (title) => {
        const current = portRef.current;
        const plan = current.planCreation(title.trim() === "" ? copy.untitled : title);
        if (plan === null) {
          latest.current.notify(copy.cannotCreate);
          return null;
        }
        // `/new` starts from an empty title the writer fills in; the preview still shows the place.
        const preview = title.trim() === "" ? { ...plan, title: "", existing: [] } : plan;
        const answer = await ask({
          kind: "create",
          intentId: current.newIntentId(),
          plan: preview,
        });
        if (answer?.created !== undefined) return answer.created;
        if (answer?.chosen !== undefined) {
          return {
            docId: answer.chosen.id,
            key: answer.chosen.key,
            title: answer.chosen.title,
            scopeKey: answer.chosen.scopeKey,
          };
        }
        return null;
      },
      takeCreated: (key) => {
        const created = createdForGhost.current.get(key);
        createdForGhost.current.delete(key);
        return created;
      },
      linked: (result) =>
        latest.current.notify(copy.linked({ key: result.key, title: result.title }), {
          label: copy.open,
          run: () => latest.current.openDoc(result.docId),
        }),
    }),
    [ask, copy],
  );

  const dialog = (
    <DocumentChoiceDialog
      request={pending?.request ?? null}
      // Escape and an overlay click also reach here, while only the Cancel button is disabled
      // during a creation. A confirmed creation may already be written: dismissing now would
      // leave a doc nothing points to, so the dialog waits for the answer.
      onCancel={() => {
        if (!creatingRef.current) closeDialog(null);
      }}
      onChoose={(entry) => closeDialog({ key: entry.key, chosen: entry })}
      findExisting={(title) => portRef.current.planCreation(title)?.existing ?? []}
      onCreate={async (request) => {
        creatingRef.current = true;
        try {
          // The newest port: a writer who lost access while the preview was open cannot create.
          const created = await portRef.current.create(request);
          creatingRef.current = false;
          closeDialog({ key: created.key, created });
        } catch (error) {
          creatingRef.current = false;
          // Access ended while the attempt ran and it failed: nothing to retry.
          if (!latest.current.canWrite) closeDialog(null);
          // The dialog shows this and the retry carries the same intent id.
          throw new Error(latest.current.errorMessage(error));
        }
      }}
    />
  );

  const viewProps = useMemo(
    () => ({ documentLinks: port, documentCreation }),
    [port, documentCreation],
  );

  return { port, viewProps, resolveGhostLink, dialog };
}
