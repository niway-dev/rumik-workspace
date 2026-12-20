"use client";

import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { colors } from "@/lib/tokens.stylex";
import { useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Field, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { Chip } from "./chip";
import { DatePicker } from "./date-picker";

const styles = stylex.create({
  // Archive stays focusable while blocked so keyboard and touch users can reach its reason.
  blockedButton: { opacity: 0.5, cursor: "not-allowed" },
  root: { display: "flex", flexDirection: "column", gap: "20px" },
  bar: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "space-between",
  },
  zone: { color: v5.ink3, fontSize: "12px", margin: 0 },
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: { display: "flex", flexDirection: "column", margin: 0, padding: 0 },
  row: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink,
    display: "flex",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "12px",
    listStyle: "none",
    minHeight: "44px",
    paddingBlock: "8px",
  },
  main: { display: "flex", flex: "1 1 220px", flexDirection: "column", gap: "2px", minWidth: 0 },
  label: { fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  dates: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: "11.5px" },
  count: { color: v5.ink2, fontSize: "12px", whiteSpace: "nowrap" },
  actions: { alignItems: "center", display: "flex", flexShrink: 0, gap: "6px" },
  form: {
    alignItems: "flex-end",
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
    padding: "12px",
  },
  nameField: { flex: "1 1 200px", minWidth: "160px" },
  muted: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  // The close dialog renders in a portal outside the v5 theme scope, so its content takes the
  // shared `colors` tokens, like the alert dialog's own text, not `v5`.
  choice: {
    borderStyle: "none",
    borderWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    margin: 0,
    minInlineSize: 0,
    padding: 0,
  },
  choiceLegend: {
    color: colors.mutedForeground,
    fontSize: "12.5px",
    marginBottom: "8px",
    padding: 0,
  },
  choiceOption: {
    alignItems: "center",
    color: colors.foreground,
    cursor: "pointer",
    display: "flex",
    fontSize: "13px",
    gap: "8px",
  },
  dialogNote: { color: colors.mutedForeground, fontSize: "12.5px", margin: 0 },
  notice: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: "12.5px",
    margin: 0,
    padding: "10px 12px",
  },
});

/** The colour of a sprint's state dot: green while it runs, amber once it overran, else quiet. */
const STATE_DOT: Record<SprintsPanelItem["state"], string | undefined> = {
  upcoming: undefined,
  active: "#3FB984",
  ended: "#E0AE5B",
  closing: "#56B6C2",
  closed: undefined,
};

export type SprintsPanelItem = {
  id: string;
  /** `Sprint 12`, or `Sprint 12: Hardening`. */
  label: string;
  name: string | null;
  /** `YYYY-MM-DD`, first and last day, inclusive. */
  startsOn: string;
  endsOn: string;
  state: "upcoming" | "active" | "ended" | "closing" | "closed";
  issueCount: number;
  /** Issues that are not done or canceled: the ones a close moves out of the sprint. */
  unfinishedCount: number;
  /** The open sprint that follows this one, where its unfinished issues would go. */
  nextLabel: string | null;
};

/** Where a closed sprint's unfinished issues go: the next open sprint, or no sprint. */
export type SprintCarryTo = "next" | "none";

export type SprintDraft = { name: string | null; startsOn: string; endsOn: string };

export type SprintsPanelCopy = {
  zone: (zone: string) => string;
  newSprint: string;
  create: string;
  save: string;
  cancel: string;
  edit: string;
  close: string;
  archive: string;
  archiveBlocked: string;
  name: string;
  namePlaceholder: string;
  startsOn: string;
  endsOn: string;
  open: string;
  closed: string;
  empty: string;
  readOnly: string;
  states: Record<SprintsPanelItem["state"], string>;
  issues: (count: number) => string;
  /** Why Close is unavailable on a sprint that has not started. */
  closeUpcoming: string;
  closeTitle: (label: string) => string;
  /** What closing does: how many issues leave the sprint, and that finished ones stay. */
  closeBody: (label: string, unfinishedCount: number) => string;
  /** The legend of the choice between the next sprint and no sprint. */
  closeChoice: string;
  carryNext: (nextLabel: string) => string;
  carryNone: string;
  /** Shown instead of the choice when no later open sprint exists. */
  carryNoNext: string;
  closeConfirm: string;
};

export const DEFAULT_SPRINTS_COPY: SprintsPanelCopy = {
  zone: (zone) => `Sprints start and end in ${zone}.`,
  newSprint: "New sprint",
  create: "Create sprint",
  save: "Save",
  cancel: "Cancel",
  edit: "Edit",
  close: "Close sprint",
  archive: "Archive",
  archiveBlocked: "Move its issues out before archiving",
  name: "Name (optional)",
  namePlaceholder: "Hardening",
  startsOn: "Starts on",
  endsOn: "Ends on",
  open: "Open",
  closed: "Closed",
  empty: "No sprints yet.",
  readOnly: "Only team leads and admins manage sprints.",
  states: {
    upcoming: "Upcoming",
    active: "Active",
    ended: "Ended, closing soon",
    closing: "Closing",
    closed: "Closed",
  },
  issues: (count) => `${count} ${count === 1 ? "issue" : "issues"}`,
  closeUpcoming: "A sprint can be closed once it has started",
  closeTitle: (label) => `Close ${label}?`,
  closeBody: (label, unfinishedCount) =>
    `${unfinishedCount} unfinished ${unfinishedCount === 1 ? "issue leaves" : "issues leave"} ${label}. Done and canceled issues stay in ${label}.`,
  closeChoice: "Where should the unfinished issues go?",
  carryNext: (nextLabel) => `Move them to ${nextLabel}`,
  carryNone: "No sprint",
  carryNoNext: "No later sprint exists, so they will have no sprint.",
  closeConfirm: "Close sprint",
};

export type SprintsPanelProps = {
  /** Open sprints first, then closed ones (what `useTeamSprints` returns). */
  sprints: readonly SprintsPanelItem[];
  /** The IANA zone the team's sprints end in. */
  zone: string;
  /** The dates a new sprint starts with: the day after the last open sprint, two weeks long. */
  defaultDraft: SprintDraft;
  /** A team lead or an admin of the workspace: may create, edit, close and archive. */
  canManage: boolean;
  /** A write is in flight: the buttons that send it are disabled. */
  busy?: boolean;
  /** The last write's refusal (an overlap, a name that is too long), shown above the list. */
  error?: string | null;
  /** Resolve `false` when the write was refused: the form stays open with what was typed. */
  onCreate(draft: SprintDraft): Promise<boolean> | void;
  onUpdate(id: string, draft: SprintDraft): Promise<boolean> | void;
  onArchive(id: string): void;
  /** `carryTo` is what the member chose: `"next"` only when a later open sprint exists. */
  onClose(id: string, carryTo: SprintCarryTo): void;
  copy?: SprintsPanelCopy;
};

/**
 * A team's sprints: the open ones, then the closed ones, with create, edit, close and archive for
 * those who manage them. Closing asks first, because it moves issues. Plain props: the app wires
 * the mutations, this component holds only the form state.
 */
export function SprintsPanel({
  sprints,
  zone,
  defaultDraft,
  canManage,
  busy = false,
  error = null,
  onCreate,
  onUpdate,
  onArchive,
  onClose,
  copy = DEFAULT_SPRINTS_COPY,
}: SprintsPanelProps) {
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [closing, setClosing] = useState<SprintsPanelItem | null>(null);
  const [carryTo, setCarryTo] = useState<SprintCarryTo>("next");
  const choiceName = useId();
  const openSprints = sprints.filter((sprint) => sprint.state !== "closed");
  const closedSprints = sprints.filter((sprint) => sprint.state === "closed");

  const renderRow = (sprint: SprintsPanelItem) => {
    if (editingId === sprint.id) {
      return (
        <li key={sprint.id} {...stylex.props(styles.row)}>
          <SprintForm
            initial={{ name: sprint.name, startsOn: sprint.startsOn, endsOn: sprint.endsOn }}
            submitLabel={copy.save}
            busy={busy}
            copy={copy}
            onSubmit={async (draft) => {
              if ((await onUpdate(sprint.id, draft)) !== false) setEditingId(null);
            }}
            onCancel={() => setEditingId(null)}
          />
        </li>
      );
    }
    const manageable = canManage && sprint.state !== "closed" && sprint.state !== "closing";
    return (
      <li key={sprint.id} {...stylex.props(styles.row)}>
        <div {...stylex.props(styles.main)}>
          <span {...stylex.props(styles.label)}>{sprint.label}</span>
          <span {...stylex.props(styles.dates)}>
            {sprint.startsOn} → {sprint.endsOn}
          </span>
        </div>
        <Chip dotColor={STATE_DOT[sprint.state]}>{copy.states[sprint.state]}</Chip>
        <span {...stylex.props(styles.count)}>{copy.issues(sprint.issueCount)}</span>
        {manageable ? (
          <div {...stylex.props(styles.actions)}>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditingId(sprint.id)}>
              {copy.edit}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              aria-disabled={sprint.state === "upcoming" || undefined}
              style={sprint.state === "upcoming" ? styles.blockedButton : undefined}
              title={sprint.state === "upcoming" ? copy.closeUpcoming : undefined}
              onClick={() => {
                if (sprint.state === "upcoming") return;
                setCarryTo(sprint.nextLabel === null ? "none" : "next");
                setClosing(sprint);
              }}
            >
              {copy.close}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-disabled={sprint.issueCount > 0 || undefined}
              style={sprint.issueCount > 0 ? styles.blockedButton : undefined}
              title={sprint.issueCount > 0 ? copy.archiveBlocked : undefined}
              onClick={() => {
                if (sprint.issueCount === 0) onArchive(sprint.id);
              }}
            >
              {copy.archive}
            </Button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.bar)}>
        <p {...stylex.props(styles.zone)}>{copy.zone(zone)}</p>
        {canManage && !creating ? (
          <Button type="button" size="sm" onClick={() => setCreating(true)}>
            {copy.newSprint}
          </Button>
        ) : null}
      </div>
      {canManage ? null : <p {...stylex.props(styles.notice)}>{copy.readOnly}</p>}
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
      {creating ? (
        <SprintForm
          initial={defaultDraft}
          submitLabel={copy.create}
          busy={busy}
          copy={copy}
          onSubmit={async (draft) => {
            if ((await onCreate(draft)) !== false) setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : null}
      {sprints.length === 0 ? <p {...stylex.props(styles.muted)}>{copy.empty}</p> : null}
      {openSprints.length > 0 ? (
        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionTitle)}>{copy.open}</h2>
          <ul {...stylex.props(styles.list)}>{openSprints.map(renderRow)}</ul>
        </section>
      ) : null}
      {closedSprints.length > 0 ? (
        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionTitle)}>{copy.closed}</h2>
          <ul {...stylex.props(styles.list)}>{closedSprints.map(renderRow)}</ul>
        </section>
      ) : null}
      <AlertDialog
        open={closing !== null}
        onOpenChange={(open) => (open ? undefined : setClosing(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {closing === null ? "" : copy.closeTitle(closing.label)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {closing === null ? "" : copy.closeBody(closing.label, closing.unfinishedCount)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {closing === null ? null : closing.nextLabel === null ? (
            <p {...stylex.props(styles.dialogNote)}>{copy.carryNoNext}</p>
          ) : (
            <fieldset {...stylex.props(styles.choice)}>
              <legend {...stylex.props(styles.choiceLegend)}>{copy.closeChoice}</legend>
              <label {...stylex.props(styles.choiceOption)}>
                <input
                  type="radio"
                  name={choiceName}
                  checked={carryTo === "next"}
                  onChange={() => setCarryTo("next")}
                />
                {copy.carryNext(closing.nextLabel)}
              </label>
              <label {...stylex.props(styles.choiceOption)}>
                <input
                  type="radio"
                  name={choiceName}
                  checked={carryTo === "none"}
                  onChange={() => setCarryTo("none")}
                />
                {copy.carryNone}
              </label>
            </fieldset>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                if (closing !== null) {
                  onClose(closing.id, closing.nextLabel === null ? "none" : carryTo);
                }
                setClosing(null);
              }}
            >
              {copy.closeConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SprintForm(props: {
  initial: SprintDraft;
  submitLabel: string;
  busy: boolean;
  copy: SprintsPanelCopy;
  onSubmit(draft: SprintDraft): Promise<void> | void;
  onCancel(): void;
}) {
  const { initial, submitLabel, busy, copy, onSubmit, onCancel } = props;
  const [name, setName] = useState(initial.name ?? "");
  const [startsOn, setStartsOn] = useState(initial.startsOn);
  const [endsOn, setEndsOn] = useState(initial.endsOn);
  const valid = startsOn !== "" && endsOn !== "" && startsOn <= endsOn;
  const idPrefix = useId();
  const ids = {
    name: `${idPrefix}-name`,
    startsOn: `${idPrefix}-starts-on`,
    endsOn: `${idPrefix}-ends-on`,
  };
  return (
    <form
      {...stylex.props(styles.form)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const trimmed = name.trim();
        void onSubmit({ name: trimmed === "" ? null : trimmed, startsOn, endsOn });
      }}
    >
      <Field style={styles.nameField}>
        <FieldLabel htmlFor={ids.name}>{copy.name}</FieldLabel>
        <Input
          id={ids.name}
          value={name}
          placeholder={copy.namePlaceholder}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={ids.startsOn}>{copy.startsOn}</FieldLabel>
        <DatePicker
          id={ids.startsOn}
          label={copy.startsOn}
          value={startsOn}
          max={endsOn || undefined}
          onChange={(value) => setStartsOn(value ?? "")}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={ids.endsOn}>{copy.endsOn}</FieldLabel>
        <DatePicker
          id={ids.endsOn}
          label={copy.endsOn}
          value={endsOn}
          min={startsOn || undefined}
          onChange={(value) => setEndsOn(value ?? "")}
        />
      </Field>
      <div {...stylex.props(styles.actions)}>
        <Button type="submit" size="sm" disabled={busy || !valid}>
          {submitLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {copy.cancel}
        </Button>
      </div>
    </form>
  );
}
