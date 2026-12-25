import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  importFields,
  inspectMarkdownFile,
  MAX_IMPORT_BYTES,
  tooLargeInspection,
  type MarkdownImportInspection,
} from "@rumik/markdown";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { NativeSelect } from "../native-select";

/** The most files the list holds; the rest are named and skipped. */
const MAX_FILES = 20;
const MARKDOWN_NAME = /\.(md|markdown|mdown|mkd)$/i;

export type ImportDestinationKind = "drafts" | "team" | "workspace";

export type ImportDestination = {
  scopeKey: string;
  kind: ImportDestinationKind;
  /** The name in the button and the readers line: `Drafts`, a team name or `Workspace`. */
  label: string;
  folders: { id: string; label: string }[];
  /** Titles of the documents already there, to offer "Import as new" or "Skip" on a match. */
  existingTitles: string[];
};

/** A file the host already read (a native desktop drop hands over text, not a `File`). */
export type PickedMarkdown = { name: string; text: string };

export type NativeDropEvent =
  | { type: "hover" }
  | { type: "leave" }
  | {
      type: "drop";
      files: PickedMarkdown[];
      /** Physical pixels from the window's top left, as Tauri reports them. */
      position?: { x: number; y: number };
    };

export type MarkdownImportItem = {
  /** Stable for the life of the dialog row: a retry of the same row reuses it. */
  entryId: string;
  scopeKey: string;
  folderId?: string;
  fileName: string;
  content: unknown;
  fields: { title: string; status?: string; tags?: string[] };
};

export type MarkdownImportDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  destinations: ImportDestination[];
  /** `false` disables the import: documents are created live, never queued. */
  online: boolean;
  /** Creates one document. A throw marks that file failed; the others still import. */
  onImportFile(item: MarkdownImportItem): Promise<void>;
  /**
   * The desktop's native file drop. Called with a handler while the dialog is open; returns the
   * unsubscribe. Optional: the web has no native drop, its dropzone reads `dataTransfer`.
   */
  subscribeNativeDrop?(handler: (event: NativeDropEvent) => void): () => void;
};

type PickedFile = PickedMarkdown | { name: string; sizeBytes: number };

type Entry = {
  entryId: string;
  inspection: MarkdownImportInspection;
  clash: "skip" | "new";
  state: "idle" | "importing" | "done" | "failed";
  error?: string;
};

const styles = stylex.create({
  zone: {
    alignItems: "center",
    backgroundColor: { ":hover": v5Accent.accSoft, default: "transparent" },
    borderColor: { ":hover": v5Accent.acc, default: v5.line },
    borderRadius: radii.card,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "4px",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    paddingBlock: "18px",
    width: "100%",
  },
  zoneOver: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc },
  zoneOff: { cursor: "default", opacity: 0.6 },
  zoneHint: { color: v5.ink3, fontSize: typeScale.small },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    listStyle: "none",
    margin: 0,
    maxHeight: "300px",
    overflowY: "auto",
    padding: 0,
  },
  row: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingBlock: "8px",
    paddingInline: "10px",
  },
  rowBlocked: { borderColor: v5.danger },
  head: { alignItems: "baseline", display: "flex", gap: "8px", justifyContent: "space-between" },
  title: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600 },
  meta: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  source: { color: v5.ink3, fontSize: typeScale.small },
  error: { color: v5.danger, fontSize: typeScale.label },
  ok: { color: v5.pub, fontSize: typeScale.label },
  facts: {
    color: v5.ink2,
    columnGap: "10px",
    display: "grid",
    fontSize: typeScale.small,
    gridTemplateColumns: "auto 1fr",
    margin: 0,
  },
  factKey: { color: v5.ink3, fontFamily: v5.fontMono },
  factValue: { margin: 0 },
  context: {
    backgroundColor: v5.col,
    borderRadius: radii.chip,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    margin: 0,
    overflowX: "auto",
    paddingBlock: "4px",
  },
  line: { display: "flex", gap: "10px", paddingInline: "8px", whiteSpace: "pre" },
  lineHit: { backgroundColor: v5.hov, color: v5.danger },
  lineNo: { color: v5.ink3, minWidth: "2ch", textAlign: "right" },
  clash: {
    alignItems: "center",
    color: v5.dink,
    display: "flex",
    fontSize: typeScale.small,
    gap: "10px",
  },
  field: { display: "flex", flexDirection: "column", gap: "4px" },
  label: { color: v5.ink2, fontSize: typeScale.small },
  grid: { display: "grid", gap: "10px", gridTemplateColumns: "1fr 1fr" },
  note: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  warn: { color: v5.dink, fontSize: typeScale.label, margin: 0 },
  footer: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "flex-end" },
  publish: {
    backgroundColor: v5.pub,
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.pubInk,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 600,
    minHeight: "32px",
    opacity: { ":disabled": 0.5, default: 1 },
    paddingInline: "14px",
  },
  hidden: { display: "none" },
});

function readText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

const kib = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);
const SOURCE_TEXT = {
  frontmatter: "Title from the frontmatter",
  heading: "Title from the first heading",
  fileName: "Title from the file name",
} as const;

function readersLine(destination: ImportDestination): string {
  if (destination.kind === "drafts") {
    return "Only you can read imported documents until you publish them.";
  }
  if (destination.kind === "team") {
    return `Everyone in ${destination.label} can read and edit the imported documents.`;
  }
  return "Every member of the workspace can read the imported documents.";
}

let counter = 0;
const nextEntryId = () => `import-${Date.now().toString(36)}-${(counter += 1)}`;

/**
 * Import `.md` files as documents. Each dropped or picked file is checked by the strict Markdown
 * parser: a file with a construct outside the dialect is blocked whole and shows the line and the
 * lines around it, and the other files stay ready. The default destination is the member's private
 * drafts; a team or the workspace turns the button into the green Publish and names who can read.
 * It does no I/O: the host creates each document through `onImportFile`.
 */
export function MarkdownImportDialog({
  open,
  onOpenChange,
  destinations,
  online,
  onImportFile,
  subscribeNativeDrop,
}: MarkdownImportDialogProps) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const zone = useRef<HTMLButtonElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [scopeKey, setScopeKey] = useState(destinations[0]?.scopeKey ?? "");
  const [folderId, setFolderId] = useState("");
  const [applyMeta, setApplyMeta] = useState(false);
  const [busy, setBusy] = useState(false);

  const destination = destinations.find((item) => item.scopeKey === scopeKey) ?? destinations[0];
  // A folder of another scope, or one that is gone, is never sent: the select shows "No folder".
  const folder = destination?.folders.some((item) => item.id === folderId) ? folderId : "";

  // A closed dialog forgets its files and its choices, so it reopens on private drafts.
  useEffect(() => {
    if (open) return;
    setEntries([]);
    setNotes([]);
    setOver(false);
    setScopeKey(destinations[0]?.scopeKey ?? "");
    setFolderId("");
    setApplyMeta(false);
  }, [open, destinations]);

  const entryCount = useRef(0);
  entryCount.current = entries.length;
  const busyNow = useRef(false);
  busyNow.current = busy;

  const addInspected = useCallback((picked: PickedFile[], skipped: string[]) => {
    const notes = [...skipped];
    const room = Math.max(0, MAX_FILES - entryCount.current);
    const accepted = picked.slice(0, room);
    for (const extra of picked.slice(room)) notes.push(`Skipped ${extra.name}: too many files`);
    setEntries((current) => [
      ...current,
      ...accepted.map(
        (file): Entry => ({
          entryId: nextEntryId(),
          inspection:
            "text" in file
              ? inspectMarkdownFile(file.name, file.text)
              : tooLargeInspection(file.name, file.sizeBytes),
          clash: "skip",
          state: "idle",
        }),
      ),
    ]);
    setNotes(notes);
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      const skipped: string[] = [];
      const markdown: File[] = [];
      for (const file of files) {
        if (MARKDOWN_NAME.test(file.name)) markdown.push(file);
        else skipped.push(`Skipped ${file.name}: only .md files can be imported`);
      }
      const picked: PickedFile[] = [];
      for (const file of markdown) {
        // A file over the limit is never read into memory.
        if (file.size > MAX_IMPORT_BYTES) picked.push({ name: file.name, sizeBytes: file.size });
        else picked.push({ name: file.name, text: await readText(file) });
      }
      addInspected(picked, skipped);
    },
    [addInspected],
  );

  useEffect(() => {
    if (!open || subscribeNativeDrop === undefined) return;
    return subscribeNativeDrop((event) => {
      if (event.type === "hover") return setOver(true);
      if (event.type === "leave") return setOver(false);
      setOver(false);
      if (busyNow.current) return;
      const rect = zone.current?.getBoundingClientRect();
      if (event.position !== undefined && rect !== undefined && rect.width > 0) {
        const ratio = window.devicePixelRatio || 1;
        const x = event.position.x / ratio;
        const y = event.position.y / ratio;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      }
      const skipped = event.files
        .filter((file) => !MARKDOWN_NAME.test(file.name))
        .map((file) => `Skipped ${file.name}: only .md files can be imported`);
      addInspected(
        event.files.filter((file) => MARKDOWN_NAME.test(file.name)),
        skipped,
      );
    });
  }, [open, subscribeNativeDrop, addInspected]);

  const clashes = (entry: Entry) => {
    const file = entry.inspection;
    if (file.status !== "ready" || destination === undefined) return false;
    const title = file.title.trim().toLowerCase();
    return destination.existingTitles.some((existing) => existing.trim().toLowerCase() === title);
  };
  const willImport = (entry: Entry) =>
    entry.inspection.status === "ready" &&
    entry.state !== "done" &&
    (!clashes(entry) || entry.clash === "new");
  const count = entries.filter(willImport).length;
  const publishing = destination !== undefined && destination.kind !== "drafts";
  const buttonLabel =
    destination === undefined
      ? "Import"
      : publishing
        ? `Publish ${count} to ${destination.label}`
        : `Import ${count} to drafts`;

  const run = async () => {
    if (destination === undefined || !online) return;
    setBusy(true);
    const targets = entries.filter(willImport);
    for (const entry of targets) {
      const file = entry.inspection;
      if (file.status !== "ready") continue;
      setEntries((current) =>
        current.map((item) =>
          item.entryId === entry.entryId ? { ...item, state: "importing" } : item,
        ),
      );
      try {
        await onImportFile({
          entryId: entry.entryId,
          scopeKey: destination.scopeKey,
          ...(folder === "" ? {} : { folderId: folder }),
          fileName: file.fileName,
          content: file.content,
          fields: importFields(file, { applyStatusAndTags: applyMeta }),
        });
        setEntries((current) =>
          current.map((item) =>
            item.entryId === entry.entryId ? { ...item, state: "done" } : item,
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not import this file";
        setEntries((current) =>
          current.map((item) =>
            item.entryId === entry.entryId ? { ...item, state: "failed", error: message } : item,
          ),
        );
      }
    }
    setBusy(false);
  };

  const hasMeta = entries.some(
    (entry) =>
      entry.inspection.status === "ready" &&
      (entry.inspection.frontmatter.status !== undefined ||
        (entry.inspection.frontmatter.tags?.length ?? 0) > 0),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import Markdown</DialogTitle>
          <DialogDescription>
            Each file becomes a document. A file with Markdown the editor cannot hold is blocked
            whole and imports nothing.
          </DialogDescription>
        </DialogHeader>
        <input
          ref={input}
          id={inputId}
          type="file"
          multiple
          accept=".md,.markdown,.mdown,.mkd,text/markdown"
          aria-label="Choose Markdown files"
          {...stylex.props(styles.hidden)}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void addFiles(files);
          }}
        />
        <button
          ref={zone}
          type="button"
          disabled={busy}
          {...stylex.props(styles.zone, over && styles.zoneOver, !online && styles.zoneOff)}
          onClick={() => input.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            if (busy) return;
            void addFiles(Array.from(event.dataTransfer?.files ?? []));
          }}
        >
          <span>Drop .md files here, or choose files</span>
          <span {...stylex.props(styles.zoneHint)}>
            Up to {MAX_FILES} files, 512 KiB each. Frontmatter is read; only the title applies
            unless you opt in.
          </span>
        </button>
        {notes.map((note) => (
          <p key={note} role="status" {...stylex.props(styles.warn)}>
            {note}
          </p>
        ))}
        {entries.length > 0 ? (
          <ul aria-label="Files" {...stylex.props(styles.list)}>
            {entries.map((entry) => (
              <li
                key={entry.entryId}
                aria-label={entry.inspection.fileName}
                {...stylex.props(
                  styles.row,
                  entry.inspection.status === "blocked" && styles.rowBlocked,
                )}
              >
                <div {...stylex.props(styles.head)}>
                  <span {...stylex.props(styles.title)}>
                    {entry.inspection.status === "ready"
                      ? entry.inspection.title
                      : entry.inspection.fileName}
                  </span>
                  <span {...stylex.props(styles.meta)}>
                    {entry.inspection.fileName} · {kib(entry.inspection.sizeBytes)}
                  </span>
                </div>
                {entry.inspection.status === "ready" ? (
                  <>
                    <span {...stylex.props(styles.source)}>
                      {SOURCE_TEXT[entry.inspection.titleSource]}
                    </span>
                    <dl {...stylex.props(styles.facts)}>
                      {Object.entries(entry.inspection.frontmatter).map(([key, value]) => (
                        <FrontmatterFact key={key} name={key} value={value} />
                      ))}
                    </dl>
                    {entry.inspection.ignoredKeys.length > 0 ? (
                      <span {...stylex.props(styles.source)}>
                        Not imported: {entry.inspection.ignoredKeys.join(", ")}
                      </span>
                    ) : null}
                    {clashes(entry) && entry.state !== "done" ? (
                      <div
                        role="radiogroup"
                        aria-label="Same title"
                        {...stylex.props(styles.clash)}
                      >
                        <span>A document with this title already exists here.</span>
                        <label>
                          <input
                            type="radio"
                            disabled={busy}
                            name={`clash-${entry.entryId}`}
                            checked={entry.clash === "new"}
                            onChange={() =>
                              setEntries((current) =>
                                current.map((item) =>
                                  item.entryId === entry.entryId ? { ...item, clash: "new" } : item,
                                ),
                              )
                            }
                          />{" "}
                          Import as new
                        </label>
                        <label>
                          <input
                            type="radio"
                            disabled={busy}
                            name={`clash-${entry.entryId}`}
                            checked={entry.clash === "skip"}
                            onChange={() =>
                              setEntries((current) =>
                                current.map((item) =>
                                  item.entryId === entry.entryId
                                    ? { ...item, clash: "skip" }
                                    : item,
                                ),
                              )
                            }
                          />{" "}
                          Skip
                        </label>
                      </div>
                    ) : null}
                    {entry.state === "done" ? (
                      <span {...stylex.props(styles.ok)}>Imported</span>
                    ) : null}
                    {entry.state === "importing" ? (
                      <span {...stylex.props(styles.source)}>Importing…</span>
                    ) : null}
                    {entry.state === "failed" ? (
                      <span role="alert" {...stylex.props(styles.error)}>
                        Not imported: {entry.error}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span role="alert" {...stylex.props(styles.error)}>
                      {entry.inspection.reason}
                    </span>
                    {entry.inspection.context.length > 0 ? (
                      <pre {...stylex.props(styles.context)}>
                        {entry.inspection.context.map((row) => (
                          <div
                            key={row.line}
                            data-highlight={row.highlight ? "true" : "false"}
                            {...stylex.props(styles.line, row.highlight && styles.lineHit)}
                          >
                            <span {...stylex.props(styles.lineNo)}>{row.line}</span>
                            <code>{row.text}</code>
                          </div>
                        ))}
                      </pre>
                    ) : null}
                    <span {...stylex.props(styles.source)}>
                      Nothing from this file is imported.
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {destination !== undefined ? (
          <>
            <div {...stylex.props(styles.grid)}>
              <label {...stylex.props(styles.field)}>
                <span {...stylex.props(styles.label)}>Destination</span>
                <NativeSelect
                  aria-label="Destination"
                  value={destination.scopeKey}
                  disabled={busy}
                  onChange={(event) => {
                    setScopeKey(event.target.value);
                    setFolderId("");
                  }}
                >
                  {destinations.map((item) => (
                    <option key={item.scopeKey} value={item.scopeKey}>
                      {item.kind === "drafts" ? "Private drafts" : item.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              {destination.folders.length > 0 ? (
                <label {...stylex.props(styles.field)}>
                  <span {...stylex.props(styles.label)}>Folder</span>
                  <NativeSelect
                    aria-label="Folder"
                    value={folder}
                    disabled={busy}
                    onChange={(event) => setFolderId(event.target.value)}
                  >
                    <option value="">No folder</option>
                    {destination.folders.map((folder) => (
                      <option key={folder.id} value={folder.id}>
                        {folder.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              ) : null}
            </div>
            <p {...stylex.props(styles.note)}>{readersLine(destination)}</p>
          </>
        ) : null}
        {hasMeta ? (
          <label {...stylex.props(styles.note)}>
            <input
              type="checkbox"
              checked={applyMeta}
              disabled={busy}
              onChange={(event) => setApplyMeta(event.target.checked)}
            />{" "}
            Apply status and tags from the frontmatter (the title always applies; id and key never
            do)
          </label>
        ) : null}
        {!online ? (
          <p role="status" {...stylex.props(styles.warn)}>
            Import needs a connection. Documents are created live.
          </p>
        ) : null}
        <div {...stylex.props(styles.footer)}>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {publishing ? (
            <button
              type="button"
              data-intent="publish"
              disabled={!online || busy || count === 0}
              {...stylex.props(styles.publish)}
              onClick={() => void run()}
            >
              {buttonLabel}
            </button>
          ) : (
            <Button disabled={!online || busy || count === 0} onClick={() => void run()}>
              {buttonLabel}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FrontmatterFact({ name, value }: { name: string; value: unknown }) {
  const shown = Array.isArray(value) ? value.join(", ") : String(value);
  const note = name === "id" || name === "key" ? " (never applied)" : "";
  return (
    <>
      <dt {...stylex.props(styles.factKey)}>{name}</dt>
      <dd {...stylex.props(styles.factValue)}>{`${shown}${note}`}</dd>
    </>
  );
}
