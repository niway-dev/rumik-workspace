// The private draft of the open doc in publish mode, for both apps. Every change of the editor goes
// to the device's draft store first; `copyDocDraft` then takes it to the member's server draft,
// which only that member reads. Nothing here ever publishes: that is `withServerDraft` plus the
// draft actions, on a click.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyDocDraft, createCopySchedule, sameBlocks } from "@rumik/application/docs";
import type { CopySchedule, ServerDraftRef } from "@rumik/application/docs";
import type { OfflineDocDraft } from "@rumik/domain/repositories";
import { docDraftDeps, type DocMergeClient } from "./doc-merge-deps";
import {
  CHANGED_DURING_DISCARD,
  allDocProposalsOf,
  discardedChangesetsOf,
  finishChangesetDoc,
  handledMixedDocsOf,
  useAllDocProposalsState,
  type DocProposalView,
} from "./doc-proposals";
import { useSyncEngine } from "./hooks";
import { serializeOfflineDrafts, useOfflineDraft, useOfflineDraftActions } from "./offline-drafts";
import { metaKey, readMeta, writeMeta } from "./private-draft-mark";
import { serializeOnStore } from "./replica-draft";
import type { SyncContextValue } from "./sync-context";

/** Typed text reaches the device's store this long after the keystroke. */
const DEVICE_WRITE_MS = 300;

export const DRAFT_FORKED_NOTICE =
  "Your draft was changed somewhere else. This text is kept as a second draft, so neither is lost.";
export const DRAFT_NOT_COPIED_NOTICE =
  "Your draft could not be saved to the server yet. It stays on this device.";

export type DocPrivateDraftDoc = {
  id: string;
  scopeKey: string;
  access: "write" | "edit" | "view";
  archivedAt?: number;
  editMode?: "live" | "publish";
};

/** What the editor holds after a change, and the published text its first change started from. */
export type TypedDraft = { content: unknown; rev: number; publishedBase: unknown };

export type UseDocPrivateDraftOptions = {
  client: DocMergeClient;
  workspaceId: string;
  doc: DocPrivateDraftDoc | null | undefined;
  online: boolean;
  /** The revision of the published body. */
  publishedRev?: number;
  /** The mounted editor: its typed text is flushed before a publish or a mode change. */
  editor: { current: { flush(): Promise<unknown> } | null };
  onNotify(message: string): void;
};

export type DocPrivateDraft = {
  /** The doc only changes by publishing. */
  publishMode: boolean;
  /** The editor's saves go to the private draft: publish mode, or leaving it. */
  active: boolean;
  /** The device copy was typed here while online: a live merge must not publish it. */
  holdsDevice: boolean;
  /** The device copy and the server drafts have been read, so a body can be chosen. */
  ready: boolean;
  device: OfflineDocDraft | null | undefined;
  /** The member's newest server draft of the doc. */
  serverDraft: DocProposalView | null;
  /** Changes when the editor must load its body again. */
  epoch: number;
  publishing: boolean;
  status: "saving" | "saved" | null;
  error: string | undefined;
  typed(input: TypedDraft): void;
  /** The editor's own save (a blur). False when the text could not be kept. */
  save(input: TypedDraft): Promise<boolean>;
  flushDevice(): Promise<void>;
  /** Copies to the server now: blur and leaving. */
  flush(): Promise<void>;
  /** Flushes and copies, then runs `action` with the server draft. The editor is read-only meanwhile. */
  withServerDraft(action: (draft: DocProposalView) => Promise<unknown>): Promise<void>;
  discard(): Promise<void>;
};

async function appDraftsOf(
  store: SyncContextValue["store"],
  docId: string,
): Promise<DocProposalView[]> {
  const [changesets, ops, rejected] = await Promise.all([
    store.listRows("changesets"),
    store.listRows("changesetOps"),
    store.listRejected(),
  ]);
  return allDocProposalsOf(
    changesets,
    ops,
    new Set(rejected.map((item) => item.operationId)),
    handledMixedDocsOf(store),
    discardedChangesetsOf(store),
  ).filter((entry) => entry.docId === docId && entry.source === "app");
}

const refOf = (draft: DocProposalView): ServerDraftRef => ({
  changesetId: draft.changesetId,
  savedAt: draft.savedAt,
});

type Env = {
  workspaceId: string;
  sync: SyncContextValue;
  client: DocMergeClient;
  online(): boolean;
  notify(message: string): void;
  saveDevice: ReturnType<typeof useOfflineDraftActions>["save"];
  changed(): void;
};

/** The draft of one doc for as long as it is open. */
function createController(env: { current: Env }, docId: string, scopeKey: string) {
  const state = {
    seeded: false,
    base: null as { rev: number; content: unknown } | null,
    link: null as ServerDraftRef | null,
    /** The replica has shown the linked draft, so its absence means it is gone. */
    linkSeen: false,
    latest: null as TypedDraft | null,
    /** The text the server draft holds, as far as this editor knows. */
    copied: undefined as unknown,
    /** Bumped by a discard: a write queued before it must not bring the text back. */
    token: 0,
    writing: Promise.resolve(true),
    pending: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    forked: false,
    warned: false,
    isPrivate: false,
    closed: false,
  };
  const key = () => metaKey(env.current.sync.replicaOwner, env.current.workspaceId, docId);
  const readDevice = () => {
    const { store } = env.current.sync;
    return serializeOfflineDrafts(store, () => store.getOfflineDraft(docId));
  };
  const isCopied = (content: unknown) =>
    state.copied !== undefined && sameBlocks(state.copied, content);

  const seed = (device: OfflineDocDraft | null, draft: DocProposalView | null) => {
    if (state.seeded) return;
    state.seeded = true;
    if (device !== null) {
      state.base = { rev: device.baseBodyRev, content: device.baseContent };
      state.link = readMeta(key())?.ref ?? null;
      state.linkSeen = false;
    } else if (draft !== null) {
      state.base = { rev: draft.baseRev ?? 0, content: draft.baseContent };
      state.link = refOf(draft);
      state.linkSeen = true;
      state.copied = draft.content;
    }
  };

  const reseed = () => {
    state.seeded = false;
    state.base = null;
    state.link = null;
    state.linkSeen = false;
    state.latest = null;
    state.copied = undefined;
  };

  const writeDevice = (): Promise<boolean> => {
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.timer = undefined;
    const input = state.latest;
    if (input === null) return state.writing;
    const base = state.base ?? { rev: input.rev, content: input.publishedBase };
    if (base.content === undefined) {
      env.current.notify("Reload this doc while online before editing it.");
      return Promise.resolve(false);
    }
    state.base = base;
    const token = state.token;
    state.pending += 1;
    state.writing = env.current
      .saveDevice(
        {
          docId,
          scopeKey,
          baseBodyRev: base.rev,
          baseContent: base.content,
          draftContent: input.content,
        },
        { shouldWrite: () => token === state.token },
      )
      .then(
        (wrote) => {
          if (wrote) {
            const held = (readMeta(key())?.held ?? false) || env.current.online();
            writeMeta(key(), { held, ref: state.link });
          }
          return wrote;
        },
        (error: unknown) => {
          env.current.notify(
            error instanceof Error ? error.message : "Could not keep your draft on this device.",
          );
          return false;
        },
      )
      .finally(() => {
        state.pending -= 1;
        env.current.changed();
      });
    env.current.changed();
    return state.writing;
  };

  const dropDevice = async (content: unknown) => {
    const { store, reader } = env.current.sync;
    await serializeOfflineDrafts(store, async () => {
      const current = await store.getOfflineDraft(docId);
      if (current === null || !sameBlocks(current.draftContent, content)) return;
      await store.deleteOfflineDraft(docId);
      writeMeta(key(), null);
      reader.touch(["$offlineDrafts"]);
    });
  };

  /** Runs under the store's queue, so it never races a publish or a discard of the same draft. */
  const copyNow = async () => {
    if (!env.current.online()) return;
    const { store, engine } = env.current.sync;
    const device = await readDevice();
    const content = state.latest?.content ?? device?.draftContent;
    if (content === undefined) return;
    seed(device, null);

    if (!isCopied(content)) {
      const same = (await appDraftsOf(store, docId)).find(
        (draft) =>
          sameBlocks(draft.content, content) &&
          (state.link === null || draft.changesetId === state.link.changesetId),
      );
      if (same !== undefined) {
        state.link = refOf(same);
      } else {
        const base =
          state.base ??
          (device === null ? null : { rev: device.baseBodyRev, content: device.baseContent });
        if (base === null) return;
        // Typed over and back to the published text: there is no draft to make.
        if (state.link === null && sameBlocks(base.content, content)) {
          await dropDevice(content);
          return;
        }
        const { ref, forked } = await copyDocDraft(
          docDraftDeps(env.current.client, env.current.workspaceId),
          {
            docId,
            baseRev: base.rev,
            baseContent: base.content,
            content,
            from: state.link,
          },
        );
        state.link = ref;
        state.linkSeen = false;
        if (forked) {
          state.forked = true;
          env.current.notify(DRAFT_FORKED_NOTICE);
        }
      }
      state.copied = content;
      state.warned = false;
      const meta = readMeta(key());
      if (meta !== null) writeMeta(key(), { ...meta, ref: state.link });
    }
    if ((await readDevice()) === null) return;
    // The device copy goes only once this device can show the server draft in its place.
    await engine.syncOnce().catch(() => {});
    const link = state.link;
    const arrived = (await appDraftsOf(store, docId)).some(
      (draft) => draft.changesetId === link?.changesetId && draft.savedAt >= link.savedAt,
    );
    if (arrived) await dropDevice(content);
  };

  const copy = () => serializeOnStore(env.current.sync.store, copyNow);

  // Once the screen is gone the account may change; opening the doc again copies the text.
  const retryLater = () => {
    if (!state.closed) schedule.typed();
  };
  const schedule: CopySchedule = createCopySchedule({
    run: () =>
      copy().catch(() => {
        if (!state.warned) env.current.notify(DRAFT_NOT_COPIED_NOTICE);
        state.warned = true;
        retryLater();
      }),
  });

  const flushDevice = async () => {
    if (state.timer !== undefined) await writeDevice();
    else await state.writing;
  };

  return {
    state,
    docId,
    seed,
    reseed,
    copy,
    flushDevice,
    dropDevice,
    schedule,
    retryLater,
    readDevice,
    meta: () => readMeta(key()),
    saving: () => state.timer !== undefined || state.pending > 0,
    /** No typed text is waiting to reach the server draft. */
    clean: () => state.latest === null || isCopied(state.latest.content),
    typed(input: TypedDraft) {
      state.latest = input;
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.timer = setTimeout(() => void writeDevice(), DEVICE_WRITE_MS);
      schedule.typed();
      env.current.changed();
    },
    async save(input: TypedDraft) {
      state.latest = input;
      // A blur after the copy: the server already has this text.
      if (isCopied(input.content) && (await readDevice()) === null) return true;
      const wrote = await writeDevice();
      if (wrote && !isCopied(input.content)) schedule.typed();
      return wrote;
    },
    async flush() {
      await flushDevice();
      await schedule.flush();
    },
    async discard() {
      state.token += 1;
      schedule.cancel();
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.timer = undefined;
      const { store, reader, engine } = env.current.sync;
      const server = docDraftDeps(env.current.client, env.current.workspaceId);
      await serializeOnStore(store, async () => {
        const [drafts, device] = await Promise.all([appDraftsOf(store, docId), readDevice()]);
        // What is on screen: the linked draft, else the device copy, else the newest server draft.
        const link = state.link;
        const target =
          link !== null
            ? drafts.find((draft) => draft.changesetId === link.changesetId)
            : device === null
              ? drafts[0]
              : undefined;
        const unseen = target === undefined && link !== null && !state.linkSeen;
        if (target !== undefined || unseen) {
          if (!env.current.online()) {
            throw new Error("You're offline. Discarding needs a connection.");
          }
          if (target === undefined) {
            await server.discardChangeset(link!.changesetId, link!.savedAt);
          } else {
            const result = await finishChangesetDoc({
              store,
              reader,
              engine,
              changesetId: target.changesetId,
              docId,
              opId: target.opId,
              savedAt: target.savedAt,
              discardChangeset: server.discardChangeset,
            });
            if (result.stale === true) throw new Error(CHANGED_DURING_DISCARD);
          }
        }
        await serializeOfflineDrafts(store, async () => {
          await store.deleteOfflineDraft(docId);
          writeMeta(key(), null);
          reader.touch(["$offlineDrafts"]);
        });
      });
      reseed();
    },
  };
}

type Controller = ReturnType<typeof createController>;

const drawnFrom = (controller: Controller | null): string =>
  `${controller?.docId}|${controller?.saving()}|${controller?.meta()?.held}`;

export function useDocPrivateDraft(options: UseDocPrivateDraftOptions): DocPrivateDraft {
  const { doc, online, workspaceId, client } = options;
  const sync = useSyncEngine();
  const actions = useOfflineDraftActions();
  const docId = doc?.id ?? "";
  const publishMode = doc?.editMode === "publish";
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [, setTick] = useState(0);
  const [epoch, setEpoch] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [failure, setFailure] = useState<{ docId: string; message: string } | null>(null);
  const env = useRef<Env>(null as unknown as Env);
  const drawn = useRef<{ controller: Controller | null; from: string }>({
    controller: null,
    from: "",
  });
  env.current = {
    workspaceId,
    sync,
    client,
    online: () => optionsRef.current.online,
    notify: (message) => optionsRef.current.onNotify(message),
    saveDevice: actions.save,
    changed: () => {
      const { controller: onScreen, from } = drawn.current;
      if (drawnFrom(onScreen) !== from) setTick((tick) => tick + 1);
    },
  };

  const controllers = useRef(new Map<string, Controller>());
  const controllerOf = useCallback((id: string, scopeKey: string) => {
    let found = controllers.current.get(id);
    if (found === undefined) {
      found = createController(env, id, scopeKey);
      controllers.current.set(id, found);
    }
    return found;
  }, []);
  const controller = doc ? controllerOf(doc.id, doc.scopeKey) : null;
  drawn.current = { controller, from: drawnFrom(controller) };

  const device = useOfflineDraft(docId);
  const { proposals, loaded } = useAllDocProposalsState();
  const drafts = useMemo(
    () => proposals.filter((entry) => entry.docId === docId && entry.source === "app"),
    [proposals, docId],
  );
  const serverDraft = drafts[0] ?? null;

  // Leaving publish mode (or finding text typed privately) keeps saves private until handed over.
  const [wasPrivate, setWasPrivate] = useState<string | null>(null);
  if (publishMode && wasPrivate !== docId) setWasPrivate(docId);
  // Not yet read (`undefined`) counts as held, so a live merge never starts before the answer.
  const holdsDevice = doc != null && device !== null && (controller?.meta()?.held ?? false);
  const leaving = doc != null && !publishMode && (wasPrivate === docId || holdsDevice);
  const active = publishMode || leaving;
  if (controller !== null) controller.state.isPrivate = active;
  const ready = !active || (device !== undefined && loaded);

  useEffect(() => {
    if (controller !== null && active && device !== undefined && loaded) {
      controller.seed(device, serverDraft);
    }
  }, [controller, active, device, loaded, serverDraft, epoch]);

  // Another device changed, published or discarded the draft on screen while nothing waits here.
  useEffect(() => {
    if (controller === null || !publishMode || device !== null || !loaded) return;
    const { state } = controller;
    if (!state.seeded || !controller.clean() || controller.saving()) return;
    const link = state.link;
    const shown =
      link === null
        ? serverDraft
        : (drafts.find((draft) => draft.changesetId === link.changesetId) ?? null);
    let stale = false;
    if (link === null) stale = shown !== null && state.latest === null;
    else if (shown === null) stale = state.linkSeen;
    else {
      state.linkSeen = true;
      stale = shown.savedAt > link.savedAt;
    }
    if (!stale) return;
    controller.reseed();
    setEpoch((value) => value + 1);
  }, [controller, publishMode, device, loaded, serverDraft, drafts]);

  // With nothing private on screen, a publish by somebody else is shown at once.
  const seenRev = useRef<{ docId: string; rev: number } | null>(null);
  const { publishedRev } = options;
  useEffect(() => {
    if (controller === null || publishedRev === undefined) return;
    const seen = seenRev.current;
    seenRev.current = { docId, rev: publishedRev };
    if (!publishMode || seen === null || seen.docId !== docId || seen.rev === publishedRev) return;
    if (device !== null || serverDraft !== null || controller.state.latest !== null) return;
    controller.reseed();
    setEpoch((value) => value + 1);
  }, [controller, docId, publishMode, publishedRev, device, serverDraft]);

  // Opening the doc, or reconnecting, takes a device copy to the server.
  useEffect(() => {
    if (controller === null || !publishMode || !online || !loaded) return;
    void controller.readDevice().then((stored) => {
      if (stored === null) return;
      controller.seed(stored, null);
      return controller.copy().catch(controller.retryLater);
    });
  }, [controller, publishMode, online, loaded]);

  useEffect(() => {
    if (controller === null || !leaving || !online || device === undefined || !loaded) return;
    let cancelled = false;
    void (async () => {
      await optionsRef.current.editor.current?.flush();
      await controller.flushDevice();
      controller.schedule.cancel();
      if (controller.meta()?.held === true) {
        await controller.copy();
        // The copy did not finish: the text stays private and a later change tries again.
        if ((await controller.readDevice()) !== null) return;
      }
      if (cancelled) return;
      controller.reseed();
      setWasPrivate(null);
      setEpoch((value) => value + 1);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [controller, leaving, online, device, loaded]);

  useEffect(() => {
    if (controller === null) return;
    const flush = () => {
      if (controller.state.isPrivate) void controller.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      // Leaving the doc.
      flush();
    };
  }, [controller]);

  useEffect(() => {
    const opened = controllers.current;
    for (const entry of opened.values()) entry.state.closed = false;
    return () => {
      for (const entry of opened.values()) {
        entry.state.closed = true;
        const last = entry.state.isPrivate ? entry.flush() : Promise.resolve();
        void last.catch(() => {}).finally(() => entry.schedule.cancel());
      }
    };
  }, []);

  const typed = useCallback((input: TypedDraft) => controller?.typed(input), [controller]);
  const save = useCallback(
    async (input: TypedDraft) => (controller === null ? false : controller.save(input)),
    [controller],
  );
  const flushDevice = useCallback(async () => controller?.flushDevice(), [controller]);
  const flush = useCallback(async () => controller?.flush(), [controller]);

  const failed = useCallback(
    (error: unknown, fallback: string) =>
      setFailure({ docId, message: error instanceof Error ? error.message : fallback }),
    [docId],
  );

  const withServerDraft = useCallback(
    async (action: (draft: DocProposalView) => Promise<unknown>) => {
      if (controller === null) return;
      setFailure(null);
      await optionsRef.current.editor.current?.flush();
      await controller.flushDevice();
      controller.schedule.cancel();
      setPublishing(true);
      try {
        controller.state.forked = false;
        await controller.copy();
        controller.schedule.cancel();
        // The person has to see that there are two drafts before one of them is published.
        if (controller.state.forked) return;
        if (!optionsRef.current.online) {
          throw new Error("You're offline. Publishing needs a connection.");
        }
        const found = await appDraftsOf(env.current.sync.store, controller.docId);
        const link = controller.state.link;
        const draft =
          link === null ? found[0] : found.find((entry) => entry.changesetId === link.changesetId);
        if (draft === undefined || (link !== null && draft.savedAt < link.savedAt)) {
          throw new Error("Your draft is still syncing. Try again in a moment.");
        }
        controller.state.linkSeen = true;
        await action(draft);
      } catch (error) {
        failed(error, "Could not publish the draft.");
        throw error;
      } finally {
        setPublishing(false);
      }
    },
    [controller, failed],
  );

  const discard = useCallback(async () => {
    if (controller === null) return;
    setFailure(null);
    try {
      await controller.discard();
    } catch (error) {
      failed(error, "Could not discard your draft.");
      throw error;
    }
    setEpoch((value) => value + 1);
  }, [controller, failed]);

  const status = !active
    ? null
    : controller?.saving() === true
      ? "saving"
      : device != null || serverDraft !== null
        ? "saved"
        : null;

  return {
    publishMode,
    active,
    holdsDevice,
    ready,
    device,
    serverDraft,
    epoch,
    publishing,
    status,
    error: failure !== null && failure.docId === docId ? failure.message : undefined,
    typed,
    save,
    flushDevice,
    flush,
    withServerDraft,
    discard,
  };
}

/**
 * The body the editor loads: the device's copy, else (while private) the server draft, else the
 * published one. `undefined` while one of them is still being read.
 */
export function editorBodyOf(
  device: OfflineDocDraft | null | undefined,
  draft: DocPrivateDraft,
  published: { rev: number; content: unknown } | null | undefined,
): { rev: number; content: unknown } | null | undefined {
  if (device === undefined || !draft.ready) return undefined;
  if (device !== null) return { rev: device.baseBodyRev, content: device.draftContent };
  if (!draft.active || draft.serverDraft === null) return published;
  return {
    rev: draft.serverDraft.baseRev ?? published?.rev ?? 0,
    content: draft.serverDraft.content,
  };
}

/** The part of the editor's port that reports what is typed. */
export type TypingPort = {
  onUpdate(listener: () => void): () => void;
  getLoaded(): { rev: number } | null;
};

/** Sends what the editor holds to the private draft while the draft is active. */
export function usePrivateDraftEditor(input: {
  draft: DocPrivateDraft;
  port: TypingPort | null;
  editor: { current: { getContent(): unknown; flush(): Promise<unknown> } | null };
  /** The published text of a revision the editor loaded. */
  publishedAt(rev: number): unknown;
}) {
  const { draft, port, editor } = input;
  const { active, typed, save, flush } = draft;
  const publishedRef = useRef(input.publishedAt);
  publishedRef.current = input.publishedAt;

  useEffect(() => {
    if (port === null || !active) return;
    return port.onUpdate(() => {
      const loaded = port.getLoaded();
      if (loaded === null || editor.current === null) return;
      typed({
        content: editor.current.getContent(),
        rev: loaded.rev,
        publishedBase: publishedRef.current(loaded.rev),
      });
    });
  }, [port, active, typed, editor]);

  // Publish mode switched on under this editor: text not saved yet goes to the draft now.
  useEffect(() => {
    if (active) void editor.current?.flush();
  }, [active, editor]);

  /** The answer of the editor's own save: the text stays private and is copied to the server. */
  const keep = useCallback(
    async (content: unknown, baseRev: number) => {
      const kept = await save({
        content,
        rev: baseRev,
        publishedBase: publishedRef.current(baseRev),
      });
      if (!kept) return { status: "failed" as const };
      void flush();
      return { status: "saved" as const, rev: baseRev };
    },
    [save, flush],
  );
  return keep;
}

/** The reasons `editModeRefusal` gives, in English; a screen translates them. */
export const EDIT_MODE_REFUSALS = {
  archived: "This doc is archived.",
  access: "Only people with full access to this doc can change this.",
  offline: "Changing this needs a connection.",
};

/** Why this member cannot change how the doc's edits are shared, if they cannot. */
export function editModeRefusal(
  doc: { access: string; archivedAt?: number },
  online: boolean,
  words: typeof EDIT_MODE_REFUSALS = EDIT_MODE_REFUSALS,
): { disabledReason?: string } {
  if (doc.archivedAt !== undefined) return { disabledReason: words.archived };
  if (doc.access !== "write") return { disabledReason: words.access };
  return online ? {} : { disabledReason: words.offline };
}
