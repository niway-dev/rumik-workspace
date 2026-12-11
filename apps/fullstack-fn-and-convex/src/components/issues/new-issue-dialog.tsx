import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  priorityName,
  type Priority,
} from "@rumik/web-ui";

import { NativeSelect } from "@/components/page";
import type { LabelRow, MemberRow, StatusRow } from "@/lib/issue-board";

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
  switchRow: { alignItems: "center", display: "flex", gap: "8px", fontSize: "13px" },
});

export type NewIssueValues = {
  operationId: string;
  issueId: string;
  title: string;
  statusId: string;
  priority: Priority;
  assigneeMemberId: string | null;
  labelIds: string[];
};

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  teamName: string;
  statuses: StatusRow[];
  /** The status the dialog opens on. */
  initialStatusId: string;
  labels: LabelRow[];
  members: MemberRow[];
  /** The page's draft switch; it is the initial value of `Save to private draft`. */
  draftMode: boolean;
  /** Resolves when the issue (or the draft op) was saved; the dialog closes then. */
  onSubmit(values: NewIssueValues, asDraft: boolean): Promise<void>;
};

/** The dialog mounts only while open, so ids are generated once per open and a double click reuses them. */
export function NewIssueDialog(props: Props) {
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
  draftMode,
  onSubmit,
}: Props) {
  const [ids] = useState(() => ({ operationId: newLogicalId(), issueId: newLogicalId() }));
  const [title, setTitle] = useState("");
  const [statusId, setStatusId] = useState(initialStatusId);
  const [priority, setPriority] = useState<Priority>(0);
  const [assignee, setAssignee] = useState("");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [asDraft, setAsDraft] = useState(draftMode);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (title.trim() === "" || busy) return;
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
        },
        asDraft,
      );
      onOpenChange(false);
    } catch {
      // The caller already showed the error toast; the dialog stays open for a retry.
    } finally {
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
        <label {...stylex.props(styles.switchRow)}>
          <input
            type="checkbox"
            role="switch"
            checked={asDraft}
            onChange={(event) => setAsDraft(event.target.checked)}
          />
          Save to private draft
        </label>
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
