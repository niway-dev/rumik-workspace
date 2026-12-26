import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { SpecDocOption } from "../docs/issue-spec-doc-picker";
import { IssueSpecDocPicker } from "../docs/issue-spec-doc-picker";
import { Checkbox } from "../../ui/checkbox";
import { ChipPicker, type ChipOption } from "../chip-picker";
import { IssueDateFields, type DatePatch } from "../issue-date-fields";
import { isPlainEnter, isPlainEscape } from "../../../hooks/use-keyboard-layer";
import { matchesShortcut } from "../../../lib/shortcuts/matcher";
import { currentOs } from "../../../lib/shortcuts/registry";
import { usePeekLayout } from "../../../lib/peek-layout-preference";
import { type IssuePeekCopy } from "./peek-options";
import { useUiCopy } from "../../../lib/copy/context";

/*
 * The presentational parts of the issue peek (v5/v7 `Main`). The web and the desktop app compose
 * these and keep their own data wiring: no fetching, no Convex, no Tauri here.
 */

const styles = stylex.create({
  // It floats over the board or list (see `IssuesScreenLayout.Content`), so it paints its own
  // background and a shadow on the side it covers.
  drawer: {
    backgroundColor: v5.bg,
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minWidth: 0,
    overflowY: "auto",
    // Peek pointer contract: see "The peek floats over the board" in docs/features/issues.md.
    pointerEvents: "auto",
  },
  // The modal layout: a card with a border on every side, round corners and the floating shadow.
  modal: {
    borderColor: v5.line2,
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
  },
  // The full layout covers the row: no edge to draw, nothing under it to shade.
  full: { borderLeftWidth: 0, boxShadow: "none" },
  // While it leaves, the drawer no longer takes the pointer or the focus.
  leaving: { pointerEvents: "none" },
  // The design's section rhythm (v5 `Main` peek): 18px between the blocks, and each divided block
  // starts 16px below its rule.
  body: { display: "flex", flexDirection: "column", gap: "18px", padding: "20px" },
  titleBlock: { display: "flex", flexDirection: "column", gap: "8px" },
  identifier: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  // The title is a textarea that grows to wrap, not a clipped one-line input. Its text starts at the
  // column's edge (the box's padding is pulled back out), so it lines up with the identifier and
  // the property keys.
  titleInput: {
    backgroundColor: { ":hover": v5.hov, ":focus": v5.surf, default: "transparent" },
    borderColor: { ":focus": v5.line2, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "18px",
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.3,
    marginInline: "-6px",
    overflow: "hidden",
    padding: "4px 6px",
    resize: "none",
    width: "calc(100% + 12px)",
  },
  note: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
  // The design's property grid (v5 `Main` peek): a 92px label column, 26px rows and 6px gaps, so a
  // row pitch of 32px.
  props: {
    alignItems: "center",
    display: "grid",
    gap: "6px 12px",
    gridTemplateColumns: "92px minmax(0, 1fr)",
    margin: 0,
  },
  label: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: typeScale.label,
    margin: 0,
  },
  value: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.ui,
    gap: "8px",
    margin: 0,
    minHeight: "26px",
  },
  // The lease's trailing text may wrap to two lines, as in the design; the Release button sits at
  // the row's end.
  leaseNote: { color: v5.ink3, fontSize: typeScale.small, minWidth: 0 },
  leaseRelease: {
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: typeScale.small,
    height: "24px",
    marginInlineStart: "auto",
    paddingInline: "8px",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
  },
  addDates: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    marginInlineStart: "-8px",
    paddingInline: "8px",
    height: "26px",
  },
  section: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "16px",
  },
  // The description body: the design's 14px text at a 1.6 line height. The editor paints its own
  // font size; this sets the line height its paragraphs inherit.
  descriptionBody: { lineHeight: 1.6 },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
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
    fontSize: typeScale.label,
    gap: "8px",
    justifyContent: "space-between",
  },
  activityText: { minWidth: 0 },
  autoStart: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
  },
  time: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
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
  /** Closes the peek on Escape. */
  onEscape?(): void;
}) {
  const [layout] = usePeekLayout();
  const copy = useUiCopy().issues.peekUi;
  return (
    <aside
      aria-label={copy.region}
      // While it leaves the drawer is inert: it takes no focus and no pointer, and a screen reader
      // does not land in a panel that is going away (`aria-hidden` over a focused button is invalid).
      inert={leaving}
      onTransitionEnd={onTransitionEnd}
      onKeyDown={
        onEscape === undefined
          ? undefined
          : (event) => {
              // A menu, picker or dialog opened from the peek is drawn outside it, but its keys
              // bubble here through React: that Escape closes only what it was pressed in.
              if (!event.currentTarget.contains(event.target as Node)) return;
              const target = event.target as HTMLElement;
              if (
                matchesShortcut(
                  "close",
                  {
                    key: event.nativeEvent.key,
                    code: event.nativeEvent.code,
                    shiftKey: false,
                    metaKey: false,
                    ctrlKey: false,
                    altKey: false,
                  },
                  {
                    app: "web",
                    os: currentOs(),
                  },
                ) &&
                isPlainEscape(event) &&
                !event.defaultPrevented &&
                !target.closest('[role="menu"]')
              ) {
                onEscape();
              }
            }
      }
      {...stylex.props(
        styles.drawer,
        layout === "modal" && styles.modal,
        layout === "full" && styles.full,
        ...motion,
        leaving && styles.leaving,
      )}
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
 * The identifier (`RMK-11`, or `UNSYNCED_LABEL`) above the editable title. The title saves on blur or Enter;
 * Escape first cancels the edit and a second Escape reaches the peek (closes it). `onCommit`
 * resolves `false`, or rejects, when the save did not happen: the saved title is shown again.
 * The title is one line of text: a newline (Enter, a pasted break) never reaches the value.
 */
export function IssuePeekTitle({
  identifier,
  title,
  readOnly = false,
  label: givenLabel,
  onCommit,
}: {
  identifier: string;
  title: string;
  readOnly?: boolean;
  /** The input's accessible name, translated by the app. */
  label?: string;
  onCommit(next: string): Promise<boolean | void> | boolean | void;
}) {
  const words = useUiCopy().issues.peek;
  const label = givenLabel ?? words.title;
  const [draft, setDraft] = useState(title);
  const [synced, setSynced] = useState(title);
  const field = useRef<HTMLTextAreaElement>(null);
  if (synced !== title) {
    // The live or drafted title changed under us (another tab, a publish): follow it.
    setSynced(title);
    setDraft(title);
  }
  // Grow with the text so a long title wraps onto more lines instead of scrolling inside the box.
  useLayoutEffect(() => {
    const el = field.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);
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
      <textarea
        ref={field}
        aria-label={label}
        value={draft}
        rows={1}
        maxLength={500}
        readOnly={readOnly}
        onChange={(event) => setDraft(event.target.value.replace(/[\r\n]+/g, " "))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (isPlainEnter(event)) {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (isPlainEscape(event) && draft !== title) {
            // The web app mounts React on `document` and listens there too: only a prevented event tells it.
            event.preventDefault();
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
  const copy = useUiCopy().issues.peekUi;
  return (
    <IssuePeekSection title={copy.description}>
      <div {...stylex.props(styles.descriptionBody)}>{children}</div>
    </IssuePeekSection>
  );
}

/** The "start the issue when I copy its branch name" switch under the title. */
export function IssuePeekAutoStart({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange(value: boolean): void;
}) {
  const id = useId();
  const copy = useUiCopy().issues.peekUi;
  return (
    <label htmlFor={id} {...stylex.props(styles.autoStart)}>
      <Checkbox
        id={id}
        nativeButton
        render={<button type="button" />}
        checked={checked}
        onCheckedChange={(value) => onChange(value)}
      />
      {copy.autoStart}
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
  /**
   * The agent lease chip an agent's hold adds to the Assignee row. Its "renews on heartbeat" note
   * and the Release button (when `onReleaseLease` is given) follow it.
   */
  lease?: ReactNode;
  /** Releases the lease. Omitted when the app has no release action, and the button is then absent. */
  onReleaseLease?(): void;
  labels: {
    value: string[];
    options: ChipOption[];
    onChange(value: string[]): void;
    onCreate?: (name: string) => Promise<string | void>;
    createDisabledReason?: string;
  };
  project: IssuePeekField;
  /** Omitted when the app has no sprints: the row is then not shown. */
  sprint?: IssuePeekField;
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
 * The property grid of the peek (v5): Status, Priority, Assignee, Labels, Project, Estimate and
 * Spec, shown as the design shows them. Priority, project and labels are bordered pills; status,
 * assignee and estimate are plain values. Each one opens the shared picker. A picker that picks
 * the value it already shows does not fire `onChange`.
 *
 * Dates has no row of its own while none is set: an "Add dates" action (not shown read-only) opens
 * the date fields in its place, and the row stays once a date is set.
 */
export function IssuePeekProperties({
  readOnly = false,
  copy: words,
  status,
  priority,
  assignee,
  lease,
  onReleaseLease,
  labels,
  project,
  sprint,
  estimate,
  dates,
  spec,
}: IssuePeekPropertiesProps) {
  const ui = useUiCopy().issues;
  const copy = { ...ui.peek, ...words };
  const prompts = ui.peekUi;
  const [addingDates, setAddingDates] = useState(false);
  const hasDates = dates.startDate !== null || dates.dueDate !== null;
  const hasLease = lease !== undefined && lease !== null && lease !== false;
  const single = (
    label: string,
    search: string,
    field: IssuePeekField,
    variant: "plain" | "property",
  ) => (
    <ChipPicker
      variant={variant}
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
      <dd {...stylex.props(styles.value)}>
        {single(copy.status, prompts.changeStatus, status, "plain")}
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.priority}</dt>
      <dd {...stylex.props(styles.value)}>
        {single(copy.priority, prompts.changePriority, priority, "property")}
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.project}</dt>
      <dd {...stylex.props(styles.value)}>
        {single(copy.project, prompts.changeProject, project, "property")}
      </dd>

      {sprint === undefined ? null : (
        <>
          <dt {...stylex.props(styles.label)}>{copy.sprint}</dt>
          <dd {...stylex.props(styles.value)}>
            {single(copy.sprint, prompts.changeSprint, sprint, "property")}
          </dd>
        </>
      )}

      <dt {...stylex.props(styles.label)}>{copy.assignee}</dt>
      <dd {...stylex.props(styles.value)}>
        {/* A lease with nobody assigned shows only the agent: no "Unassigned" beside it. */}
        {hasLease && assignee.value === ""
          ? null
          : single(copy.assignee, prompts.assignTo, assignee, "plain")}
        {hasLease ? (
          <>
            {lease}
            <span {...stylex.props(styles.leaseNote)}>{copy.renewsOnHeartbeat}</span>
            {onReleaseLease === undefined ? null : (
              <button type="button" onClick={onReleaseLease} {...stylex.props(styles.leaseRelease)}>
                {copy.releaseLease}
              </button>
            )}
          </>
        ) : null}
      </dd>

      <dt {...stylex.props(styles.label)}>{copy.labels}</dt>
      <dd {...stylex.props(styles.value)}>
        <ChipPicker
          multiple
          variant="property"
          label={copy.labels}
          emptyText={copy.noLabels}
          searchPlaceholder={prompts.changeLabels}
          options={labels.options}
          value={labels.value}
          disabled={readOnly}
          onChange={labels.onChange}
          onCreate={readOnly ? undefined : labels.onCreate}
          createDisabledReason={labels.createDisabledReason}
        />
      </dd>

      {hasDates || addingDates ? (
        <>
          <dt {...stylex.props(styles.label)}>{copy.dates}</dt>
          <dd {...stylex.props(styles.value)}>
            <IssueDateFields
              variant="chip"
              startDate={dates.startDate}
              dueDate={dates.dueDate}
              disabled={readOnly}
              // Once the fields are open they stay, even when a clear empties both dates.
              onChange={(patch) => {
                setAddingDates(true);
                dates.onChange(patch);
              }}
            />
          </dd>
        </>
      ) : readOnly ? null : (
        <>
          <dt aria-hidden="true" {...stylex.props(styles.label)} />
          <dd {...stylex.props(styles.value)}>
            <button
              type="button"
              onClick={() => setAddingDates(true)}
              {...stylex.props(styles.addDates)}
            >
              {copy.addDates}
            </button>
          </dd>
        </>
      )}

      {estimate === undefined ? null : (
        <>
          <dt {...stylex.props(styles.label)}>{copy.estimate}</dt>
          <dd {...stylex.props(styles.value)}>
            {single(copy.estimate, prompts.setEstimate, estimate, "plain")}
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
  const copy = useUiCopy().issues.peekUi;
  return (
    <IssuePeekSection title={copy.activity}>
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
