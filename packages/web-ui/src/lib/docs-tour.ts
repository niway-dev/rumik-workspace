import { useEffect, useRef, useSyncExternalStore } from "react";
import { DOCS_TOUR_MARKDOWN, DOCS_TOUR_TITLE } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { markdownToProsemirror } from "@rumik/markdown";

/**
 * The "Welcome to Docs" tour on this device: which doc it is (`localStorage`, one per workspace and
 * member) and the one create that makes it. Nothing about it is stored on the server.
 */
export type DocsTourIds = { docId: string; operationId: string; bodyOperationId: string };

export type DocsTourStart = {
  start(): void;
  busy: boolean;
  /** Why the last press made nothing. */
  error: string | null;
};

export type DocsTourHost = {
  workspaceId: string;
  /** Undefined while the replica has not answered: there is no tour to start yet. */
  memberId: string | undefined;
  /** The host's one create path for a doc with its body (the Markdown import's). */
  create(input: {
    ids: DocsTourIds;
    scopeKey: string;
    title: string;
    content: unknown;
  }): Promise<unknown>;
  /** Pulls the replica, so the explorer lists the doc at once. */
  sync(): Promise<unknown>;
  open(docId: string): void;
  message(error: unknown): string;
};

type StartState = { busy: boolean; error: string | null };

const IDLE: StartState = { busy: false, error: null };

const listeners = new Set<() => void>();
// The doc ids storage refused to keep or to forget, by key; "" means forgotten.
const unpersisted = new Map<string, string>();
// Module state, so a press survives the landing view that made it.
const attempts = new Map<string, DocsTourIds>();
const starts = new Map<string, StartState>();

const storageKey = (workspaceId: string, memberId: string): string =>
  `rumik.docs.tour.${workspaceId}.${memberId}`;

function read(key: string): string | null {
  const kept = unpersisted.get(key);
  if (kept !== undefined) return kept || null;
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function write(key: string, docId: string | null): void {
  try {
    if (docId === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, docId);
    unpersisted.delete(key);
  } catch {
    unpersisted.set(key, docId ?? "");
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null) unpersisted.clear();
    else unpersisted.delete(event.key);
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The tour doc of this member on this device, `null` when there is none. */
export function useDocsTourDocId(workspaceId: string, memberId: string | undefined): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (memberId === undefined ? null : read(storageKey(workspaceId, memberId))),
    () => null,
  );
}

/** Hides the tour of that doc for good. The doc itself stays. */
export function dismissDocsTour(workspaceId: string, memberId: string): void {
  write(storageKey(workspaceId, memberId), null);
}

function setStart(key: string, state: StartState): void {
  starts.set(key, state);
  emit();
}

async function startTour(
  host: DocsTourHost,
  memberId: string,
  /** Whether the landing that was pressed is still the one on screen, for the same member. */
  stillThere: () => boolean,
): Promise<void> {
  const key = storageKey(host.workspaceId, memberId);
  if (starts.get(key)?.busy) return;
  // One id bundle until its doc is opened: a later press replays the same write.
  const ids = attempts.get(key) ?? {
    docId: newLogicalId(),
    operationId: newLogicalId(),
    bodyOperationId: newLogicalId(),
  };
  attempts.set(key, ids);
  setStart(key, { busy: true, error: null });
  // Before the write: a lost response can still leave the doc on the server.
  write(key, ids.docId);
  try {
    await host.create({
      ids,
      scopeKey: `user:${memberId}`,
      title: DOCS_TOUR_TITLE,
      content: markdownToProsemirror(DOCS_TOUR_MARKDOWN).content,
    });
    await host.sync().catch(() => undefined);
    // A member who went somewhere else is not pulled back: the doc waits in the explorer.
    if (stillThere()) {
      host.open(ids.docId);
      attempts.delete(key);
    }
    setStart(key, IDLE);
  } catch (error) {
    setStart(key, { busy: false, error: host.message(error) });
  }
}

/** What `Open it` runs: it creates the tour doc in the member's private drafts and opens it. */
export function useDocsTourStart(host: DocsTourHost): DocsTourStart | undefined {
  const { memberId, workspaceId } = host;
  const state = useSyncExternalStore(
    subscribe,
    () => (memberId === undefined ? IDLE : (starts.get(storageKey(workspaceId, memberId)) ?? IDLE)),
    () => IDLE,
  );
  // A new object each time the landing mounts or turns to another workspace or member.
  const visit = useRef<object | null>(null);
  useEffect(() => {
    visit.current = {};
    return () => {
      visit.current = null;
    };
  }, [workspaceId, memberId]);
  if (memberId === undefined) return undefined;
  const start = () => {
    const pressed = visit.current;
    void startTour(host, memberId, () => visit.current === pressed);
  };
  return { ...state, start };
}

/**
 * Forgets a tour whose open doc is gone. Only a complete replica and a server answer may say so:
 * until both do, the doc is merely not here yet.
 */
export function useForgetGoneDocsTour(input: {
  workspaceId: string;
  explorer:
    | { state: "syncing" }
    | { state: "ready"; complete: boolean; memberId: string; docs: readonly { id: string }[] };
  docId: string | undefined;
  /** The server answered that the open doc does not exist, or that it is archived. */
  gone: boolean;
}): void {
  const { workspaceId, explorer, docId, gone } = input;
  const memberId =
    gone &&
    explorer.state === "ready" &&
    explorer.complete &&
    !explorer.docs.some((doc) => doc.id === docId)
      ? explorer.memberId
      : undefined;
  useEffect(() => {
    if (memberId === undefined || docId === undefined) return;
    if (read(storageKey(workspaceId, memberId)) === docId) dismissDocsTour(workspaceId, memberId);
  }, [workspaceId, memberId, docId]);
}

/** Test seam: forget what only this page holds. */
export function resetDocsTour(): void {
  unpersisted.clear();
  attempts.clear();
  starts.clear();
}
