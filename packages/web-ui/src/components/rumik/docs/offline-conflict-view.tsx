import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";

const styles = stylex.create({
  root: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    maxWidth: "1100px",
    padding: "20px 24px",
  },
  intro: { color: v5.ink2, fontSize: "13px", margin: 0 },
  stable: {
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink3,
    fontSize: "12px",
    paddingBlock: "6px",
    paddingInline: "10px",
  },
  hunk: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
  },
  hunkResolved: { borderColor: v5.pub },
  head: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  reason: { color: v5.dink, fontSize: "12px", fontWeight: 500 },
  resolvedTag: { color: v5.pub, fontSize: "12px" },
  columns: { display: "grid", gap: "8px", gridTemplateColumns: "repeat(3, minmax(0, 1fr))" },
  column: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    minWidth: 0,
    padding: "8px",
  },
  columnTitle: {
    color: v5.ink3,
    fontSize: "11px",
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  text: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    margin: 0,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  empty: { color: v5.ink3, fontStyle: "italic" },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  editor: {
    backgroundColor: v5.col,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    minHeight: "96px",
    padding: "8px",
    width: "100%",
  },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
  panel: {
    backgroundColor: v5.agentBg,
    borderColor: v5.agent,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "8px 10px",
  },
  panelTitle: { color: v5.agent, fontSize: "12px", fontWeight: 500, margin: 0 },
  intent: { color: v5.ink, fontSize: "12.5px", margin: 0 },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    gap: "12px",
    justifyContent: "space-between",
    paddingTop: "12px",
  },
  progress: { color: v5.ink2, fontSize: "12.5px" },
});

/** Why a block needs a decision, in the words the member sees. */
export type ConflictReasonKind = "modify-modify" | "delete-modify" | "insert-insert" | "ambiguous";

const REASON_LABEL: Record<ConflictReasonKind, string> = {
  "modify-modify": "Both of you edited this block",
  "delete-modify": "One of you deleted what the other edited",
  "insert-insert": "Both of you inserted different text here",
  ambiguous: "Repeated blocks: the two edits cannot be told apart",
};

/** A run of blocks nobody has to decide on, or one conflict. Text is the Markdown of the blocks. */
export type OfflineConflictHunkView =
  | { kind: "stable"; key: string; blockCount: number }
  | {
      kind: "conflict";
      /** The key of the resolution, as the merge numbers it. */
      id: number;
      reason: ConflictReasonKind;
      base: string;
      mine: string;
      theirs: string;
    };

/** How a conflict was resolved: the text the member kept, edited or accepted from the ADE. */
export type OfflineConflictResolution = {
  source: "mine" | "theirs" | "edited" | "ade";
  text: string;
};

/** What the sandboxed resolver did for one conflict. */
export type OfflineConflictProposal =
  | { status: "running" }
  | { status: "error"; message: string }
  | { status: "ready"; summary: [string, string]; text: string };

export type OfflineConflictViewProps = {
  hunks: OfflineConflictHunkView[];
  resolutions: Record<number, OfflineConflictResolution>;
  onResolve(id: number, resolution: OfflineConflictResolution): void;
  onClearResolution(id: number): void;
  /** A message per conflict id for an edit the editor cannot hold. */
  errors?: Record<number, string>;
  /** Present only on Desktop with a configured CLI; the web resolves by hand. */
  resolver?: {
    /** The button text, e.g. `Resolve with Claude`. */
    label: string;
    proposals: Record<number, OfflineConflictProposal>;
    onRun(id: number): void;
  };
  publishing?: boolean;
  /** A failure of the last publish, or a note that a teammate saved meanwhile. */
  publishError?: string;
  /** Saves the resolved document. Called only by an explicit click on `Accept Merge & Publish`. */
  onPublish(): void;
  onDiscardDraft?(): void;
  /** When true, clicking discard asks inline before calling `onDiscardDraft`. */
  confirmDiscard?: boolean;
  /** Inline confirmation copy shown when `confirmDiscard` is armed. */
  discardConfirmMessage?: string;
  /** The discard button's text (default `Discard my draft`). */
  discardLabel?: string;
  /** Replaces the opening line, e.g. for an agent's proposal. */
  intro?: string;
  /** The title of the member's column (default `Your offline draft`). */
  mineTitle?: string;
};

function Version({
  title,
  text,
  emptyLabel = "(deleted)",
}: {
  title: string;
  text: string;
  /** What an empty version means here: a deleted block, or a block that did not exist yet. */
  emptyLabel?: string;
}) {
  return (
    <div {...stylex.props(styles.column)}>
      <span {...stylex.props(styles.columnTitle)}>{title}</span>
      {text === "" ? (
        <p {...stylex.props(styles.text, styles.empty)}>{emptyLabel}</p>
      ) : (
        <pre {...stylex.props(styles.text)}>{text}</pre>
      )}
    </div>
  );
}

function ConflictHunk({
  hunk,
  resolution,
  error,
  resolver,
  mineTitle,
  onResolve,
  onClear,
}: {
  mineTitle: string;
  hunk: Extract<OfflineConflictHunkView, { kind: "conflict" }>;
  resolution: OfflineConflictResolution | undefined;
  error: string | undefined;
  resolver: OfflineConflictViewProps["resolver"];
  onResolve: OfflineConflictViewProps["onResolve"];
  onClear: OfflineConflictViewProps["onClearResolution"];
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const proposal = resolver?.proposals[hunk.id];
  return (
    <section
      aria-label={`Conflict ${hunk.id + 1}`}
      {...stylex.props(styles.hunk, resolution !== undefined && styles.hunkResolved)}
    >
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.reason)}>{REASON_LABEL[hunk.reason]}</span>
        {resolution === undefined ? null : (
          <span {...stylex.props(styles.resolvedTag)}>
            Resolved:{" "}
            {
              { mine: "kept yours", theirs: "kept theirs", edited: "edited", ade: "from the ADE" }[
                resolution.source
              ]
            }
          </span>
        )}
      </div>
      <div {...stylex.props(styles.columns)}>
        <Version title="Base" text={hunk.base} emptyLabel="(nothing)" />
        <Version title={mineTitle} text={hunk.mine} />
        <Version title="Team head" text={hunk.theirs} />
      </div>
      {resolution === undefined ? null : (
        <Version title="Result" text={resolution.text} emptyLabel="(block removed)" />
      )}
      <div {...stylex.props(styles.actions)}>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(false);
            onResolve(hunk.id, { source: "mine", text: hunk.mine });
          }}
        >
          Keep Mine
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(false);
            onResolve(hunk.id, { source: "theirs", text: hunk.theirs });
          }}
        >
          Keep Theirs
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={editing}
          onClick={() => {
            if (!editing) setDraft(resolution?.text ?? hunk.mine);
            setEditing(!editing);
          }}
        >
          Edit
        </Button>
        {resolver === undefined ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={proposal?.status === "running"}
            onClick={() => resolver.onRun(hunk.id)}
          >
            {resolver.label}
          </Button>
        )}
        {resolution === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={() => onClear(hunk.id)}>
            Undo
          </Button>
        )}
      </div>
      {editing ? (
        <div {...stylex.props(styles.panel)}>
          <textarea
            aria-label={`Edit conflict ${hunk.id + 1}`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            {...stylex.props(styles.editor)}
          />
          <div {...stylex.props(styles.actions)}>
            <Button
              size="sm"
              onClick={() => {
                onResolve(hunk.id, { source: "edited", text: draft });
                setEditing(false);
              }}
            >
              Use this text
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
      {proposal === undefined ? null : (
        <div role="status" {...stylex.props(styles.panel)}>
          {proposal.status === "running" ? (
            <p {...stylex.props(styles.intent)}>Asking your AI CLI for a proposal…</p>
          ) : proposal.status === "error" ? (
            <p role="alert" {...stylex.props(styles.error)}>
              {proposal.message}
            </p>
          ) : (
            <>
              <p {...stylex.props(styles.panelTitle)}>
                Proposal from your AI CLI (not applied yet)
              </p>
              <p {...stylex.props(styles.intent)}>{proposal.summary[0]}</p>
              <p {...stylex.props(styles.intent)}>{proposal.summary[1]}</p>
              <pre {...stylex.props(styles.text)}>{proposal.text}</pre>
              <div {...stylex.props(styles.actions)}>
                <Button
                  size="sm"
                  onClick={() => onResolve(hunk.id, { source: "ade", text: proposal.text })}
                >
                  Use this proposal
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The `Offline Conflict` view: what the member typed offline against what the team saved
 * meanwhile, block by block, in three columns. Nothing is saved from here except through the one
 * `Accept Merge & Publish` button, enabled only once every conflict has a resolution, and a
 * proposal from the resolver is only staged until the member accepts it.
 */
export function OfflineConflictView({
  hunks,
  resolutions,
  onResolve,
  onClearResolution,
  errors = {},
  resolver,
  publishing = false,
  publishError,
  onPublish,
  onDiscardDraft,
  confirmDiscard = false,
  discardConfirmMessage = "Discard this draft? Your unpublished edits will be removed.",
  discardLabel = "Discard my draft",
  intro = "You edited this doc offline while someone else saved it. Choose what each block should say, then publish the merged doc.",
  mineTitle = "Your offline draft",
}: OfflineConflictViewProps) {
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const conflicts = hunks.filter((hunk) => hunk.kind === "conflict");
  const resolved = conflicts.filter((hunk) => resolutions[hunk.id] !== undefined).length;
  const ready = resolved === conflicts.length;
  return (
    <div {...stylex.props(styles.root)}>
      <p {...stylex.props(styles.intro)}>{intro}</p>
      {hunks.map((hunk) =>
        hunk.kind === "stable" ? (
          <div key={hunk.key} {...stylex.props(styles.stable)}>
            {hunk.blockCount === 1 ? "1 block" : `${hunk.blockCount} blocks`} merged without a
            conflict
          </div>
        ) : (
          <ConflictHunk
            key={hunk.id}
            hunk={hunk}
            resolution={resolutions[hunk.id]}
            error={errors[hunk.id]}
            resolver={resolver}
            mineTitle={mineTitle}
            onResolve={onResolve}
            onClear={onClearResolution}
          />
        ),
      )}
      {publishError === undefined ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {publishError}
        </p>
      )}
      <div {...stylex.props(styles.footer)}>
        <span {...stylex.props(styles.progress)}>
          {confirmDiscard && confirmingDiscard
            ? discardConfirmMessage
            : conflicts.length === 0
              ? "No conflicts: publishing applies the merged doc"
              : `${resolved} of ${conflicts.length} ${conflicts.length === 1 ? "conflict" : "conflicts"} resolved`}
        </span>
        <div {...stylex.props(styles.actions)}>
          {onDiscardDraft === undefined ? null : confirmDiscard && confirmingDiscard ? (
            <>
              <Button
                variant="destructive"
                disabled={publishing}
                onClick={() => {
                  setConfirmingDiscard(false);
                  onDiscardDraft();
                }}
              >
                {discardLabel}
              </Button>
              <Button
                variant="ghost"
                disabled={publishing}
                onClick={() => setConfirmingDiscard(false)}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              disabled={publishing}
              onClick={() => {
                if (confirmDiscard) setConfirmingDiscard(true);
                else onDiscardDraft();
              }}
            >
              {discardLabel}
            </Button>
          )}
          <Button disabled={!ready || publishing} onClick={onPublish}>
            Accept Merge &amp; Publish
          </Button>
        </div>
      </div>
    </div>
  );
}
