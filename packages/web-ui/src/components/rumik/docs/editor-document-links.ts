/**
 * Document references of the Docs editor (Layer 3): what a writer may link to, how a typed query
 * ranks it, how a missing target is created once, and what the editor needs from its host.
 *
 * Everything here is plain data and pure functions, with no Tiptap and no Convex. The host (a Docs
 * screen) builds a {@link DocumentLinksPort} from what its replica already holds, so a suggestion
 * never costs a network call and never shows a doc the viewer cannot read. The editor view and the
 * `@` / `[[` menu only call the port.
 *
 * Authority stays on the server: `createDoc` re-checks scope and folder, a link stores only the doc
 * key, and the title shown for a key is read per reader. Nothing in this file copies a title into
 * the document text.
 */
import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";
import { isGhostTitle } from "@rumik/markdown/links";

// ── What the host feeds in ───────────────────────────────────────────────────────────────────

/** A `docs` row of the replica, as far as linking needs it. */
export type DocumentLinkDocRow = {
  id: string;
  number: number;
  scopeKey: string;
  folderId?: string;
  title: string;
  updatedAt?: number;
  archivedAt?: number;
};

/** A `docGrants` shell: a doc of another team that was shared with a team of the viewer. */
export type DocumentLinkGrantRow = {
  docId: string;
  granteeTeamId: string;
  sourceTeamId: string;
  docNumber: number;
  docTitle: string;
  archivedAt?: number;
};

export type DocumentLinkFolderRow = {
  id: string;
  scopeKey: string;
  parentFolderId?: string;
  name: string;
  archivedAt?: number;
};

/** The doc the writer is editing. */
export type DocumentLinkSource = { docId: string; scopeKey: string; folderId?: string };

export type DocumentLinkInput = {
  source: DocumentLinkSource;
  docs: readonly DocumentLinkDocRow[];
  grants: readonly DocumentLinkGrantRow[];
  folders: readonly DocumentLinkFolderRow[];
  /** Teams the viewer is a member of: a grant counts only when it targets one of them. */
  teamIds: readonly string[];
  /** Names of every team of the workspace by id (the source side of a grant). */
  teamNames: Readonly<Record<string, string>>;
  /** The label of a scope: `Workspace`, a team name, `My draft`. */
  scopeLabel(scopeKey: string): string;
};

// ── Entries: what the viewer may link to ─────────────────────────────────────────────────────

export type DocumentLinkEntry = {
  id: string;
  /** `DOC-42`: the only thing a link stores. */
  key: string;
  title: string;
  scopeKey: string;
  /** Where the doc lives for this viewer: `Workspace`, a team, `Shared from <team>`, `My draft`. */
  scopeLabel: string;
  folderLabel?: string;
  updatedAt?: number;
  /** Reached only through a team grant, not through a scope the viewer belongs to. */
  shared: boolean;
  /** True when more than one readable doc has this title: the row must show where it lives. */
  duplicateTitle: boolean;
};

export const docKeyOf = (number: number): string => `DOC-${number}`;

const isDraftScope = (scopeKey: string): boolean => scopeKey.startsWith("user:");

/** Lower case, accents folded, whitespace collapsed: how a title and a query are compared. */
export function normalizeTitle(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function folderPath(
  folders: ReadonlyMap<string, DocumentLinkFolderRow>,
  folderId: string | undefined,
): string | undefined {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = folderId === undefined ? undefined : folders.get(folderId);
  while (current !== undefined && !seen.has(current.id) && names.length < 4) {
    seen.add(current.id);
    names.unshift(current.name);
    current =
      current.parentFolderId === undefined ? undefined : folders.get(current.parentFolderId);
  }
  return names.length === 0 ? undefined : names.join(" / ");
}

/**
 * The docs the viewer may link to from `source`.
 *
 * - Archived docs and the source itself are left out (`lookup` keeps the source and drafts).
 * - A private draft (`user:`) is offered only from another private draft: a link in shared text
 *   would point readers at a doc they cannot open, and name the draft to the writer's teammates.
 * - A grant counts only for a team the viewer belongs to, and never repeats a doc already listed.
 * - `duplicateTitle` is computed over the whole readable set, not over the shown results, so a
 *   twin that ranks lower still marks the row.
 */
export function buildDocumentLinkEntries(
  input: DocumentLinkInput,
  options: { lookup?: boolean; words?: Localized<typeof DOCS_COPY.links> } = {},
): DocumentLinkEntry[] {
  const words = options.words ?? DOCS_COPY.links;
  const folders = new Map(
    input.folders.filter((row) => row.archivedAt === undefined).map((row) => [row.id, row]),
  );
  // A lookup (open, describe) covers everything the viewer can read, the source and own drafts
  // included; a suggestion list applies the rules above.
  const fromDraft = options.lookup === true || isDraftScope(input.source.scopeKey);
  const entries: DocumentLinkEntry[] = [];
  const listed = new Set<string>(options.lookup === true ? [] : [input.source.docId]);

  for (const row of input.docs) {
    if (row.archivedAt !== undefined || listed.has(row.id)) continue;
    if (isDraftScope(row.scopeKey) && !fromDraft) continue;
    listed.add(row.id);
    const folderLabel = folderPath(folders, row.folderId);
    entries.push({
      id: row.id,
      key: docKeyOf(row.number),
      title: row.title,
      scopeKey: row.scopeKey,
      scopeLabel: input.scopeLabel(row.scopeKey),
      ...(folderLabel === undefined ? {} : { folderLabel }),
      ...(row.updatedAt === undefined ? {} : { updatedAt: row.updatedAt }),
      shared: false,
      duplicateTitle: false,
    });
  }
  for (const grant of input.grants) {
    if (grant.archivedAt !== undefined || listed.has(grant.docId)) continue;
    if (!input.teamIds.includes(grant.granteeTeamId)) continue;
    listed.add(grant.docId);
    const from = input.teamNames[grant.sourceTeamId];
    entries.push({
      id: grant.docId,
      key: docKeyOf(grant.docNumber),
      title: grant.docTitle,
      scopeKey: `team:${grant.sourceTeamId}`,
      scopeLabel: from === undefined ? words.shared : words.sharedFrom({ team: from }),
      shared: true,
      duplicateTitle: false,
    });
  }

  const counts = new Map<string, number>();
  for (const entry of entries) {
    const title = normalizeTitle(entry.title);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return entries.map((entry) => ({
    ...entry,
    duplicateTitle: (counts.get(normalizeTitle(entry.title)) ?? 0) > 1,
  }));
}

// ── Search ───────────────────────────────────────────────────────────────────────────────────

export const DEFAULT_LINK_RESULT_LIMIT = 8;

function rankOf(entry: DocumentLinkEntry, query: string): number | null {
  const title = normalizeTitle(entry.title);
  const key = entry.key.toLowerCase();
  if (title === query || key === query) return 0;
  if (/^\d+$/.test(query) && key === `doc-${query}`) return 0;
  if (title.startsWith(query)) return 1;
  if (title.split(" ").some((word) => word.startsWith(query))) return 2;
  if (key.startsWith(query)) return 3;
  if (title.includes(query)) return 4;
  return null;
}

/**
 * Ranks entries for a typed query, best first. An empty query lists the most recently updated
 * docs. Ties go to the source's own scope, then to the lowest number, so the order is stable.
 */
export function searchDocumentLinks(
  entries: readonly DocumentLinkEntry[],
  rawQuery: string,
  options: { sourceScopeKey?: string; limit?: number } = {},
): DocumentLinkEntry[] {
  const limit = options.limit ?? DEFAULT_LINK_RESULT_LIMIT;
  const query = normalizeTitle(rawQuery);
  const sameScope = (entry: DocumentLinkEntry) => Number(entry.scopeKey === options.sourceScopeKey);
  const numberOf = (entry: DocumentLinkEntry) =>
    Number(entry.key.slice(entry.key.indexOf("-") + 1));
  const ranked: { entry: DocumentLinkEntry; rank: number }[] = [];
  for (const entry of entries) {
    const rank = query === "" ? 5 : rankOf(entry, query);
    if (rank !== null) ranked.push({ entry, rank });
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      (query === "" ? (b.entry.updatedAt ?? 0) - (a.entry.updatedAt ?? 0) : 0) ||
      sameScope(b.entry) - sameScope(a.entry) ||
      numberOf(a.entry) - numberOf(b.entry),
  );
  return ranked.slice(0, limit).map((item) => item.entry);
}

/** What a typed `[[Title]]` ghost resolves to among the readable docs. */
export type GhostResolution =
  | { status: "unique"; entry: DocumentLinkEntry }
  | { status: "ambiguous"; candidates: DocumentLinkEntry[] }
  | { status: "missing" }
  | { status: "invalid" }
  /** The replica has not finished downloading: neither a match nor a miss can be claimed. */
  | { status: "unavailable" };

/**
 * Finds the docs whose title equals a ghost's. Never creates: the caller asks the writer. Several
 * matches are sorted source scope first, then lowest number (the order the old resolver silently
 * picked from), and returned for the writer to choose from.
 */
export function resolveGhostTitle(
  entries: readonly DocumentLinkEntry[],
  title: string,
  sourceScopeKey: string,
): GhostResolution {
  const wanted = title.trim();
  if (!isGhostTitle(wanted)) return { status: "invalid" };
  const matches = searchDocumentLinks(
    entries.filter((entry) => normalizeTitle(entry.title) === normalizeTitle(wanted)),
    wanted,
    { sourceScopeKey, limit: entries.length },
  );
  if (matches.length === 0) return { status: "missing" };
  if (matches.length === 1 && matches[0] !== undefined)
    return { status: "unique", entry: matches[0] };
  return { status: "ambiguous", candidates: matches };
}

/** How a reader sees a key: the title they may read, or a neutral state that names nothing. */
export type DocumentDescription =
  | { state: "available"; id: string; title: string; scopeLabel: string }
  | { state: "unavailable" };

export function describeDocumentKey(
  entries: readonly DocumentLinkEntry[],
  key: string,
): DocumentDescription {
  const entry = entries.find((candidate) => candidate.key === key);
  return entry === undefined
    ? { state: "unavailable" }
    : { state: "available", id: entry.id, title: entry.title, scopeLabel: entry.scopeLabel };
}

// ── Creation ─────────────────────────────────────────────────────────────────────────────────

export const MAX_NEW_DOC_TITLE = 200;

/** A place a new doc may go. The server decides whether the writer may really write there. */
export type DocumentCreateScope = {
  scopeKey: string;
  label: string;
  folderLabel?: string;
  folderId?: string;
};

/**
 * What the creation preview shows before anything is written: an editable title, the places to
 * choose from and which one is selected. The source's location comes first when the writer is
 * likely to write there; a private draft is always offered and never selected by default for a
 * shared source (visibility is never widened or narrowed silently: the label says which it is).
 */
export type DocumentCreationPlan = {
  title: string;
  scopes: DocumentCreateScope[];
  /** Index of the selected scope. */
  selected: number;
  /** Exact-title matches that already exist: show them before offering to create a twin. */
  existing: DocumentLinkEntry[];
};

export type DocumentCreationContext = {
  source: DocumentLinkSource;
  sourceScopeLabel: string;
  sourceFolderLabel?: string;
  /** The viewer's private draft scope (`user:<member>`) and its label, when known. */
  draftScopeKey?: string;
  /** The source's scope is one the viewer is likely able to write to (the server still checks). */
  sourceScopeWritable: boolean;
  entries: readonly DocumentLinkEntry[];
  words?: Localized<typeof DOCS_COPY.links>;
};

export function cleanNewDocTitle(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function isCreatableTitle(raw: string): boolean {
  const title = cleanNewDocTitle(raw);
  return title.length >= 1 && title.length <= MAX_NEW_DOC_TITLE;
}

export function planDocumentCreation(
  rawTitle: string,
  context: DocumentCreationContext,
): DocumentCreationPlan | null {
  const words = context.words ?? DOCS_COPY.links;
  const title = cleanNewDocTitle(rawTitle);
  if (!isCreatableTitle(title)) return null;
  const scopes: DocumentCreateScope[] = [];
  if (context.sourceScopeWritable) {
    scopes.push({
      scopeKey: context.source.scopeKey,
      label: context.sourceScopeLabel,
      ...(context.sourceFolderLabel === undefined
        ? {}
        : { folderLabel: context.sourceFolderLabel }),
      ...(context.source.folderId === undefined ? {} : { folderId: context.source.folderId }),
    });
  }
  if (
    context.draftScopeKey !== undefined &&
    !scopes.some((s) => s.scopeKey === context.draftScopeKey)
  ) {
    scopes.push({ scopeKey: context.draftScopeKey, label: words.myDraft });
  }
  if (scopes.length === 0) return null;
  const wanted = normalizeTitle(title);
  return {
    title,
    scopes,
    selected: 0,
    existing: context.entries.filter((entry) => normalizeTitle(entry.title) === wanted),
  };
}

/** One creation as the writer confirmed it. `intentId` names the intent, not the title. */
export type DocumentCreateRequest = {
  intentId: string;
  title: string;
  scopeKey: string;
  folderId?: string;
};

export type DocumentCreateResult = {
  docId: string;
  key: string;
  title: string;
  scopeKey: string;
};

/** Raised when a retry of an intent whose first attempt may have succeeded asks for other data. */
export class DocumentIntentChangedError extends Error {
  constructor() {
    super("This creation was already sent with other details. Cancel it and start again.");
    this.name = "DocumentIntentChangedError";
  }
}

/** The ids a server write is sent with. The same intent always gets the same ids. */
export type DocumentCreateIds = { operationId: string; docId: string };

type LedgerEntry = {
  ids: DocumentCreateIds;
  fingerprint: string;
  inflight?: Promise<DocumentCreateResult>;
  result?: DocumentCreateResult;
  /** When the last attempt failed without an answer from the server. */
  failedAt?: number;
};

/**
 * How long an unanswered creation by title alone stays a retry. Its only intent is the title, so
 * without a limit the same title typed hours later would open the earlier doc.
 */
export const TITLE_CREATE_RETRY_MS = 5 * 60_000;

const fingerprintOf = (request: DocumentCreateRequest): string =>
  JSON.stringify([cleanNewDocTitle(request.title), request.scopeKey, request.folderId ?? null]);

/**
 * Makes one creation retryable. Creation and the insertion of its link are separate writes, and
 * the transport may lose a response, so every attempt of one intent is sent with the same
 * operation id and doc id: the server replays an operation it already applied and answers the
 * same key.
 *
 * - A second call while the first is in flight returns the first promise (double submit).
 * - After success the result is kept, so a late retry answers without another write.
 * - After a failure that may have written (a network error), the next attempt reuses the ids and
 *   must carry the same details, or {@link DocumentIntentChangedError} is thrown.
 * - After a failure the server answered (`definitive`), nothing was written: the ids are dropped,
 *   so the writer may fix the title and try again as a fresh operation.
 */
export class DocumentCreationLedger {
  private readonly entries = new Map<string, LedgerEntry>();

  constructor(private readonly newId: () => string) {}

  /**
   * `retryWithinMs` is for an intent that is only its details: an unanswered attempt older than
   * that is forgotten, and the call is a new create. Without it the intent is kept for good.
   */
  run(
    request: DocumentCreateRequest,
    send: (ids: DocumentCreateIds, request: DocumentCreateRequest) => Promise<DocumentCreateResult>,
    isDefinitive: (error: unknown) => boolean = () => false,
    retryWithinMs = Infinity,
  ): Promise<DocumentCreateResult> {
    const fingerprint = fingerprintOf(request);
    let entry = this.entries.get(request.intentId);
    if (entry?.failedAt !== undefined && entry.inflight === undefined) {
      if (entry.result === undefined && Date.now() - entry.failedAt > retryWithinMs) {
        this.entries.delete(request.intentId);
        entry = undefined;
      }
    }
    if (entry !== undefined && entry.fingerprint !== fingerprint) {
      return Promise.reject(new DocumentIntentChangedError());
    }
    if (entry?.result !== undefined) return Promise.resolve(entry.result);
    if (entry?.inflight !== undefined) return entry.inflight;
    if (entry === undefined) {
      entry = { ids: { operationId: this.newId(), docId: this.newId() }, fingerprint };
      this.entries.set(request.intentId, entry);
    }
    const current = entry;
    current.inflight = send(current.ids, request).then(
      (result) => {
        current.result = result;
        current.inflight = undefined;
        return result;
      },
      (error: unknown) => {
        current.inflight = undefined;
        current.failedAt = Date.now();
        if (isDefinitive(error)) this.entries.delete(request.intentId);
        throw error;
      },
    );
    return current.inflight;
  }

  /**
   * Forget an answered intent, for a caller whose intent is only its details: the same title
   * asked again is then a new doc. An unanswered intent is kept, so its retry reuses the ids.
   */
  release(intentId: string): void {
    if (this.entries.get(intentId)?.result !== undefined) this.entries.delete(intentId);
  }

  /** The doc an intent created, if its response arrived: what a failed insertion links to. */
  created(intentId: string): DocumentCreateResult | undefined {
    return this.entries.get(intentId)?.result;
  }

  /** Forget an intent the writer cancelled before any attempt. A sent intent is kept. */
  discard(intentId: string): void {
    const entry = this.entries.get(intentId);
    if (entry !== undefined && entry.inflight === undefined && entry.result === undefined) {
      this.entries.delete(intentId);
    }
  }
}

// ── Position memory: Back returns to where the writer was ────────────────────────────────────

export type DocumentSourcePosition = {
  selectionFrom: number;
  selectionTo: number;
  scrollTop: number;
};

/**
 * Remembers where the writer was in a doc when they followed a link out of it, so Back can put the
 * caret and the scroll position there. In memory only: a reload starts at the top.
 */
export class DocumentPositionMemory {
  private readonly positions = new Map<string, DocumentSourcePosition>();

  remember(docId: string, position: DocumentSourcePosition): void {
    this.positions.set(docId, position);
  }

  /** Returns the remembered position once; asking again answers `null`. */
  take(docId: string): DocumentSourcePosition | null {
    const position = this.positions.get(docId) ?? null;
    this.positions.delete(docId);
    return position;
  }
}

// ── The port ─────────────────────────────────────────────────────────────────────────────────

/**
 * What the editor view and its `@` / `[[` / `/link` menus receive as `documentLinks`. Every method
 * is cheap and local except `create`. The host rebuilds the port when the replica, the source doc
 * or the writer's access changes, so a menu that stays open never offers a stale list; the view
 * must still call `canInsert()` at commit time.
 */
export type DocumentLinksPort = {
  /** The source doc, so a menu can dismiss itself when it changes. */
  readonly sourceDocId: string;
  /** Whether the writer may add a link now: online, writer access, body not read-only. */
  canInsert(): boolean;
  /** Whether the replica is ready. While `false`, search is empty and nothing may be created. */
  ready(): boolean;
  /** Ranked readable docs for a typed query. Bounded, synchronous, never a network call. */
  search(query: string): DocumentLinkEntry[];
  /** The default creation preview for a typed title, or `null` when creation is not possible. */
  planCreation(title: string): DocumentCreationPlan | null;
  /** A fresh id for one creation intent: mint it when the preview opens, keep it across retries. */
  newIntentId(): string;
  /** Creates the doc once per intent (see {@link DocumentCreationLedger}); never inserts a link. */
  create(request: DocumentCreateRequest): Promise<DocumentCreateResult>;
  /** The doc an intent created, when its response arrived. */
  created(intentId: string): DocumentCreateResult | undefined;
  /** How a key reads for this viewer: its title, or a neutral unavailable state. */
  describe(key: string): DocumentDescription;
  /** Opens the target by key and remembers `from`. `false` when the viewer cannot open it. */
  open(key: string, from?: DocumentSourcePosition): boolean;
  /** The remembered position of this doc, once, for Back. */
  takePosition(): DocumentSourcePosition | null;
  /** Looks up a ghost title: unique, ambiguous, missing, invalid or unavailable. Never creates. */
  resolveTitle(title: string): GhostResolution;
  /**
   * The link could not be placed (the text moved or access changed): tell the writer and give
   * them a way to the created doc. Does not throw.
   */
  recoverCreated(result: DocumentCreateResult, reason?: string): void;
};

export type CreateDocumentLinksPortOptions = {
  /** The words the port writes itself, in the viewer's language. */
  words?: Localized<typeof DOCS_COPY.links>;
  input: DocumentLinkInput;
  ready: boolean;
  /** Online with writer access and an editable body. */
  canWrite: boolean;
  sourceScopeWritable: boolean;
  draftScopeKey?: string;
  newId(): string;
  /**
   * Sends one creation through a {@link DocumentCreationLedger} (the host's actions own it, so
   * the ids outlive a rebuilt port).
   */
  createLinkedDoc(request: DocumentCreateRequest): Promise<DocumentCreateResult>;
  createdForIntent(intentId: string): DocumentCreateResult | undefined;
  openDoc(docId: string): void;
  positions: DocumentPositionMemory;
  notifyRecovery(result: DocumentCreateResult, reason: string | undefined): void;
};

/** The prop the editor view takes for document references (`documentLinks`). */
export type DocumentLinksProp = { documentLinks: DocumentLinksPort };

/** Assembles the port from a host's replica data. Pure: no hooks, so it is tested directly. */
export function createDocumentLinksPort(
  options: CreateDocumentLinksPortOptions,
): DocumentLinksPort {
  const { input, words = DOCS_COPY.links } = options;
  const entries = options.ready ? buildDocumentLinkEntries(input, { words }) : [];
  const lookupEntries = options.ready
    ? buildDocumentLinkEntries(input, { lookup: true, words })
    : [];
  const folders = new Map(input.folders.map((row) => [row.id, row]));
  const source = input.source;
  // The suggestion list leaves the source out, but a `[[Title]]` typed in a doc of that title must
  // find the doc itself, not offer to create a twin of it.
  const sourceEntry = lookupEntries.find((entry) => entry.id === source.docId);
  const titled = sourceEntry === undefined ? entries : [sourceEntry, ...entries];
  const sourceFolderLabel = folderPath(folders, source.folderId);
  const planContext: DocumentCreationContext = {
    source,
    sourceScopeLabel: input.scopeLabel(source.scopeKey),
    ...(sourceFolderLabel === undefined ? {} : { sourceFolderLabel }),
    ...(options.draftScopeKey === undefined ? {} : { draftScopeKey: options.draftScopeKey }),
    sourceScopeWritable: options.sourceScopeWritable,
    entries: titled,
    words,
  };
  const canInsert = () => options.ready && options.canWrite;
  return {
    sourceDocId: source.docId,
    canInsert,
    ready: () => options.ready,
    search: (query) =>
      options.ready ? searchDocumentLinks(entries, query, { sourceScopeKey: source.scopeKey }) : [],
    planCreation: (title) => (canInsert() ? planDocumentCreation(title, planContext) : null),
    newIntentId: options.newId,
    create: (request) => {
      if (!canInsert()) return Promise.reject(new Error(words.notAllowed));
      return options.createLinkedDoc(request);
    },
    created: (intentId) => options.createdForIntent(intentId),
    describe: (key) => describeDocumentKey(lookupEntries, key),
    open: (key, from) => {
      const entry = lookupEntries.find((candidate) => candidate.key === key);
      if (entry === undefined) return false;
      if (from !== undefined) options.positions.remember(source.docId, from);
      options.openDoc(entry.id);
      return true;
    },
    takePosition: () => options.positions.take(source.docId),
    resolveTitle: (title) =>
      options.ready ? resolveGhostTitle(titled, title, source.scopeKey) : { status: "unavailable" },
    recoverCreated: (result, reason) => options.notifyRecovery(result, reason),
  };
}
