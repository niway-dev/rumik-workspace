import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Field, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { NativeSelect } from "./native-select";
import { priorityName, type Priority } from "./priority-icon";

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  chips: { display: "flex", flexWrap: "wrap", gap: "6px" },
  chip: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    height: "22px",
    paddingInline: "7px",
  },
  chipOn: { borderColor: v5Accent.acc, color: v5.ink },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  switchRow: { alignItems: "center", display: "flex", gap: "8px", fontSize: "13px" },
});

/** What the dialog reads of a team's status, label and member rows. */
export type NewIssueStatus = { id: string; name: string };
export type NewIssueLabel = { id: string; name: string };
export type NewIssueMember = { memberId: string; displayName: string; status: string };
export type NewIssueProject = { id: string; name: string };

export type NewIssueValues = {
  operationId: string;
  issueId: string;
  title: string;
  statusId: string;
  priority: Priority;
  assigneeMemberId: string | null;
  labelIds: string[];
  /** The chosen project; null when none (always present, also when no project select is shown). */
  projectId: string | null;
};

export type NewIssueDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  teamName: string;
  statuses: NewIssueStatus[];
  /** The status the dialog opens on. */
  initialStatusId: string;
  labels: NewIssueLabel[];
  members: NewIssueMember[];
  /** The team's projects; the dialog shows a Project select only when this is non-empty. */
  projects?: NewIssueProject[];
  /**
   * The page's draft switch: when set, the dialog shows `Save to private draft` starting at this
   * value. Leave it out where there are no private drafts (the desktop today).
   */
  draftMode?: boolean;
  /** A new logical id (UUIDv7); called twice per open (once for the operation, once for the issue); both stay the same across retries. */
  newId(): string;
  /** What went wrong with the last submit, shown in the dialog; the app that has no toast sets it. */
  error?: string | null;
  /** Resolves when the issue (or the draft op) was saved; the dialog closes then. */
  onSubmit(values: NewIssueValues, asDraft: boolean): Promise<void>;
};

/** The dialog mounts only while open, so ids are generated once per open and a double click reuses them. */
export function NewIssueDialog(props: NewIssueDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <NewIssueContent {...props} /> : null}
    </Dialog>
  );
}

function NewIssueContent({
  onOpenChange,
  teamName,
  statuses,
  initialStatusId,
  labels,
  members,
  projects,
  draftMode,
  error,
  newId,
  onSubmit,
}: NewIssueDialogProps) {
  const [ids] = useState(() => ({ operationId: newId(), issueId: newId() }));
  const [title, setTitle] = useState("");
  const [statusId, setStatusId] = useState(initialStatusId);
  const [priority, setPriority] = useState<Priority>(0);
  const [assignee, setAssignee] = useState("");
  const [projectId, setProjectId] = useState("");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [asDraft, setAsDraft] = useState(draftMode ?? false);
  const [busy, setBusy] = useState(false);
  // State lags a render: two submits in the same tick would both read `busy` as false.
  const submitting = useRef(false);

  const submit = async () => {
    if (title.trim() === "" || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await onSubmit(
        {
          ...ids,
          title: title.trim(),
          statusId,
          priority,
          assigneeMemberId: assignee === "" ? null : assignee,
          labelIds,
          projectId: projectId === "" ? null : projectId,
        },
        asDraft,
      );
      onOpenChange(false);
    } catch {
      // The caller already showed the error; the dialog stays open for a retry.
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>New issue in {teamName}</DialogTitle>
      </DialogHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        {...stylex.props(styles.form)}
      >
        <Field>
          <FieldLabel htmlFor="new-issue-title">Title</FieldLabel>
          <Input
            id="new-issue-title"
            autoFocus
            value={title}
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-issue-status">Status</FieldLabel>
          <NativeSelect
            id="new-issue-status"
            value={statusId}
            onChange={(event) => setStatusId(event.target.value)}
          >
            {statuses.map((status) => (
              <option key={status.id} value={status.id}>
                {status.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="new-issue-priority">Priority</FieldLabel>
          <NativeSelect
            id="new-issue-priority"
            value={priority}
            onChange={(event) => setPriority(Number(event.target.value) as Priority)}
          >
            {([0, 1, 2, 3, 4] as const).map((value) => (
              <option key={value} value={value}>
                {priorityName(value)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="new-issue-assignee">Assignee</FieldLabel>
          <NativeSelect
            id="new-issue-assignee"
            value={assignee}
            onChange={(event) => setAssignee(event.target.value)}
          >
            <option value="">Unassigned</option>
            {members
              .filter((member) => member.status === "active")
              .map((member) => (
                <option key={member.memberId} value={member.memberId}>
                  {member.displayName}
                </option>
              ))}
          </NativeSelect>
        </Field>
        {projects !== undefined && projects.length > 0 ? (
          <Field>
            <FieldLabel htmlFor="new-issue-project">Project</FieldLabel>
            <NativeSelect
              id="new-issue-project"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              <option value="">No project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {labels.length > 0 ? (
          <Field>
            <FieldLabel>Labels</FieldLabel>
            <div {...stylex.props(styles.chips)}>
              {labels.map((label) => {
                const on = labelIds.includes(label.id);
                return (
                  <button
                    key={label.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setLabelIds(
                        on ? labelIds.filter((id) => id !== label.id) : [...labelIds, label.id],
                      )
                    }
                    {...stylex.props(styles.chip, on && styles.chipOn)}
                  >
                    {label.name}
                  </button>
                );
              })}
            </div>
          </Field>
        ) : null}
        {error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        ) : null}
        {draftMode === undefined ? null : (
          <label {...stylex.props(styles.switchRow)}>
            <input
              type="checkbox"
              role="switch"
              checked={asDraft}
              onChange={(event) => setAsDraft(event.target.checked)}
            />
            Save to private draft
          </label>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || title.trim() === ""}>
            {asDraft ? "Add to draft" : "Create issue"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
