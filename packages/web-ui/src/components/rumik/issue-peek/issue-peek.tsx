import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useState, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { SpecDocOption } from "../docs/issue-spec-doc-picker";
import { IssueSpecDocPicker } from "../docs/issue-spec-doc-picker";
import { ChipPicker, type ChipOption } from "../chip-picker";
import { IssueDateFields, type DatePatch } from "../issue-date-fields";
import { DEFAULT_PEEK_COPY, type IssuePeekCopy } from "./peek-options";

/*
 * The presentational parts of the issue peek (v5/v7 `Main`). The web and the desktop app compose
 * these and keep their own data wiring: no fetching, no Convex, no Tauri here.
 */

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 1 480px",
    flexDirection: "column",
    minWidth: "320px",
    overflowY: "auto",
  },
  // While it leaves, the drawer no longer takes the pointer or the focus.
  leaving: { pointerEvents: "none" },
  body: { display: "flex", flexDirection: "column", gap: "16px", padding: "20px" },
  titleBlock: { display: "flex", flexDirection: "column", gap: "8px" },
  identifier: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  titleInput: {
    backgroundColor: { ":hover": v5.hov, ":focus": v5.surf, default: "transparent" },
    borderColor: { ":focus": v5.line2, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "18px",
    fontWeight: 500,
    padding: "4px 6px",
    width: "100%",
  },
  note: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  props: {
    alignItems: "center",
    display: "grid",
    gap: "2px 12px",
    gridTemplateColumns: "84px minmax(0, 1fr)",
    margin: 0,
  },
  label: { alignItems: "center", color: v5.ink3, display: "flex", fontSize: "12.5px", margin: 0 },
  value: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "6px",
    margin: 0,
    minHeight: "28px",
  },
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  activity: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  activityRow: {
    alignItems: "baseline",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    justifyContent: "space-between",
  },
  activityText: { minWidth: 0 },
  autoStart: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
  },
  time: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    fontVariantNumeric: "tabular-nums",
  },
});

/** The root `<aside>` of the peek. Its header and body are the parts below, in this order. */
export function IssuePeek({
  children,
  motion = [],
  leaving = false,
  onTransitionEnd,
  onEscape,
}: {
  children: ReactNode;
  /** The sheet motion of the drawer (from `useSheetPresence`); empty when it does not animate. */
  motion?: StyleXStyles[];
  leaving?: boolean;
  onTransitionEnd?(event: { target: unknown; currentTarget: unknown }): void;
  /** Closes the peek on Escape; the menus portal out of the drawer, so their own Escape is not ours. */
  onEscape?(): void;
}) {
  return (
    <aside
      aria-label="Issue peek"
      // While it leaves the drawer is inert: it takes no focus and no pointer, and a screen reader
      // does not land in a panel that is going away (`aria-hidden` over a focused button is invalid).
      inert={leaving}
      onTransitionEnd={onTransitionEnd}
      onKeyDown={
        onEscape === undefined
          ? undefined
          : (event) => {
              const target = event.target as HTMLElement;
              if (
                event.key === "Escape" &&
                !event.defaultPrevented &&
                !target.closest('[role="menu"]')
              ) {
                onEscape();
              }
            }
      }
      {...stylex.props(styles.drawer, ...motion, leaving && styles.leaving)}
    >
      {children}
    </aside>
  );
}

/** The scrolling column under the header: title, properties, then the sections. */
export function IssuePeekBody({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.body)}>{children}</div>;
}

/**
 * The identifier (`RMK-11`, or `DRAFT`) above the editable title. The title saves on blur or Enter;
 * Escape first cancels the edit and a second Escape reaches the peek (closes it). `onCommit`
 * resolves `false`, or rejects, when the save did not happen: the saved title is shown again.
 */
export function IssuePeekTitle({
  identifier,
  title,
  readOnly = false,
  label = DEFAULT_PEEK_COPY.title,
  onCommit,
}: {
  identifier: string;
  title: string;
  readOnly?: boolean;
  /** The input's accessible name, translated by the app. */
  label?: string;
  onCommit(next: string): Promise<boolean | void> | boolean | void;
}) {
  const [draft, setDraft] = useState(title);
  const [synced, setSynced] = useState(title);
  if (synced !== title) {
    // The live or drafted title changed under us (another tab, a publish): follow it.
    setSynced(title);
    setDraft(title);
  }
  const commit = () => {
    const next = draft.trim();
    if (next === "" || next === title) {
      setDraft(title);
      return;
    }
    const revert = () => setDraft(title);
    void Promise.resolve(onCommit(next)).then((saved) => {
      if (saved === false) revert();
    }, revert);
  };
  return (
    <div {...stylex.props(styles.titleBlock)}>
      <span {...stylex.props(styles.identifier)}>{identifier}</span>
      <input
        aria-label={label}
        value={draft}
        maxLength={500}
        readOnly={readOnly}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.currentTarget.blur();
          } else if (event.key === "Escape" && draft !== title) {
            event.stopPropagation();
            setDraft(title);
          }
        }}
        {...stylex.props(styles.titleInput)}
      />
    </div>
  );
}

/** A muted (or error) line under the title: a draft, a read-only note, a failed save. */
export function IssuePeekNote({
  tone = "muted",
  role,
  children,
}: {
  tone?: "muted" | "error";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <p role={role} {...stylex.props(tone === "error" ? styles.error : styles.note)}>
      {children}
    </p>
  );
}

/** A caps section heading (`DESCRIPTION`, `ACTIVITY`) over its content. */
export function IssuePeekSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.sectionTitle)}>{title}</h2>
      {children}
    </section>
  );
}

/** The description section; the app puts its editor (or its unsynced note) inside. */
export function IssuePeekDescription({ children }: { children: ReactNode }) {
  return <IssuePeekSection title="Description">{children}</IssuePeekSection>;
}

/** The "start the issue when I copy its branch name" switch under the title. */
export function IssuePeekAutoStart({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <label {...stylex.props(styles.autoStart)}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      Start the issue when I copy its branch name
    </label>
  );
}

/** One single-value property: its chip options and the value shown on the chip. */
export type IssuePeekField = {
  value: string;
  options: ChipOption[];
  onChange(value: string): void;
  /** Creates a new option from the typed name and returns its id (the picker then selects it). */
  onCreate?: (name: string) => Promise<string | void>;
  /** Shown on the create row, which is then disabled (for example offline on the desktop). */
  createDisabledReason?: string;
};

export type IssuePeekPropertiesProps = {
  /** An admin outside the team: every value is shown and none is editable. */
  readOnly?: boolean;
  /** The words of the rows and chips; missing ones stay English. */
  copy?: Partial<IssuePeekCopy>;
  status: IssuePeekField;
  priority: IssuePeekField;
  assignee: IssuePeekField;
  /** The lease chip (and a Release button) an agent's hold adds to the Assignee row. */
  lease?: ReactNode;
  labels: {
    value: string[];
    options: ChipOption[];
    onChange(value: string[]): void;
    onCreate?: (name: string) => Promise<string | void>;
    createDisabledReason?: string;
  };
  project: IssuePeekField;
  /** Omitted when the app has no estimates: the row is then not shown. */
  estimate?: IssuePeekField;
  dates: { startDate: string | null; dueDate: string | null; onChange(patch: DatePatch): void };
  spec: {
    value: string | null;
    candidates: SpecDocOption[];
    /** Disabled while the docs the spec picker lists are still loading. */
    disabled?: boolean;
    onChange(docId: string | null): void;
  };
};

/**
 * The property grid of the peek (v5): Status, Priority, Assignee, Labels, Project, Dates, Estimate
 * and Spec, as borderless chips that open the shared pickers. A picker that picks the value it
 * already shows does not fire `onChange`.
 */
export function IssuePeekProperties({
  readOnly = false,
  copy: words,
  status,
  priority,
  assignee,
  lease,
  labels,
  project,
  estimate,
  dates,
  spec,
}: IssuePeekPropertiesProps) {
  const copy = { ...DEFAULT_PEEK_COPY, ...words };
  const single = (label: string, search: string, field: IssuePeekField) => (
    <ChipPicker
      variant="property"
      label={label}
      searchPlaceholder={search}
      options={field.options}
      value={field.value}
      disabled={readOnly}
      onChange={(next) => next !== field.value && field.onChange(next)}
      onCreate={readOnly ? undefined : field.onCreate}
      createDisabledReason={field.createDisabledReason}
    />
  );
  return (
    <dl {...stylex.props(styles.props)}>
      <dt {...stylex.props(styles.label)}>{copy.status}</dt>
      <dd {...stylex.props(styles.value)}>{single(copy.status, "Change status to…", status)}</dd>

      <dt {...stylex.props(styles.label)}>{copy.priority}</dt>
      <dd {...stylex.props(styles.value)}>
        {single(copy.priority, "Change priority to…", priority)}
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.assignee}</dt>
      <dd {...stylex.props(styles.value)}>
        {single(copy.assignee, "Assign to…", assignee)}
        {lease}
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.labels}</dt>
      <dd {...stylex.props(styles.value)}>
        <ChipPicker
          multiple
          variant="property"
          label={copy.labels}
          emptyText={copy.noLabels}
          searchPlaceholder="Change or add labels…"
          options={labels.options}
          value={labels.value}
          disabled={readOnly}
          onChange={labels.onChange}
          onCreate={readOnly ? undefined : labels.onCreate}
          createDisabledReason={labels.createDisabledReason}
        />
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.project}</dt>
      <dd {...stylex.props(styles.value)}>{single(copy.project, "Change project…", project)}</dd>

      <dt {...stylex.props(styles.label)}>{copy.dates}</dt>
      <dd {...stylex.props(styles.value)}>
        <IssueDateFields
          variant="chip"
          startDate={dates.startDate}
          dueDate={dates.dueDate}
          disabled={readOnly}
          onChange={dates.onChange}
        />
      </dd>

      {estimate === undefined ? null : (
        <>
          <dt {...stylex.props(styles.label)}>{copy.estimate}</dt>
          <dd {...stylex.props(styles.value)}>
            {single(copy.estimate, "Set estimate…", estimate)}
          </dd>
        </>
      )}

      <dt {...stylex.props(styles.label)}>{copy.spec}</dt>
      <dd {...stylex.props(styles.value)}>
        <IssueSpecDocPicker
          value={spec.value}
          candidates={spec.candidates}
          disabled={readOnly || spec.disabled === true}
          onChange={spec.onChange}
        />
      </dd>
    </dl>
  );
}

/** One line of the activity feed: who, what changed, and when (`createdAt` formatted by the app). */
export type IssuePeekActivityRow = {
  id: string;
  actor: string;
  /** What changed, as one phrase: `changed status to Done`. */
  text: string;
  time: string | null;
};

/** The activity list: one row per change, with the time right-aligned in mono. */
export function IssuePeekActivity({ rows }: { rows: IssuePeekActivityRow[] }) {
  return (
    <IssuePeekSection title="Activity">
      <ul {...stylex.props(styles.activity)}>
        {rows.map((row) => (
          <li key={row.id} {...stylex.props(styles.activityRow)}>
            <span {...stylex.props(styles.activityText)}>
              {row.actor} {row.text}
            </span>
            {row.time === null ? null : <span {...stylex.props(styles.time)}>{row.time}</span>}
          </li>
        ))}
      </ul>
    </IssuePeekSection>
  );
}
