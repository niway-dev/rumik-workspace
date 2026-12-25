/**
 * A team's Statuses settings: its workflow in order. Everyone in the team reads it; leads and
 * admins add, rename and reorder. Plain props, no app.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useState } from "react";

import { settingDefaults } from "../../../lib/settings/registry";
import { Button } from "../../ui/button";
import { Field, FieldTitle } from "../../ui/field";
import { ChoiceMenu } from "../choice-menu";
import { StatusGlyph, type StatusCategory } from "../status-glyph";
import { NameField } from "./name-field";
import { RowMenu } from "./row-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsGroup, SettingsRow } from "./settings-page";
import { SettingsLine, SettingsNote } from "./settings-states";

const styles = stylex.create({
  category: { color: v5.ink2, fontSize: typeScale.label, minWidth: "88px" },
});

/** The categories of a status, in workflow order. */
const CATEGORIES: readonly StatusCategory[] = [
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
];

export type TeamStatusRow = {
  id: string;
  name: string;
  category: StatusCategory;
  position: number;
};

export type TeamStatusesSettingsCopy = {
  join(team: string): string;
  loading: string;
  none: string;
  categories: Record<StatusCategory, string>;
  newStatus: string;
  renameStatus: string;
  name: string;
  category: string;
  add: string;
  save: string;
  rename: string;
  actionsFor(name: string): string;
  moveUp(name: string): string;
  moveDown(name: string): string;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAM_STATUSES_COPY: TeamStatusesSettingsCopy = {
  join: (team) => `Join ${team} to see its statuses.`,
  loading: "Loading statuses...",
  none: "No statuses yet.",
  categories: {
    backlog: "Backlog",
    unstarted: "Unstarted",
    started: "Started",
    review: "Review",
    completed: "Completed",
    canceled: "Canceled",
  },
  newStatus: "New status",
  renameStatus: "Rename status",
  name: "Name",
  category: "Category",
  add: "Add status",
  save: "Save",
  rename: "Rename",
  actionsFor: (name) => `Actions for ${name}`,
  moveUp: (name) => `Move ${name} up`,
  moveDown: (name) => `Move ${name} down`,
};

export type TeamStatusesSettingsProps = {
  teamName: string;
  canRead: boolean;
  canManage: boolean;
  /** `undefined` while loading. In any order: the page sorts them. */
  statuses: readonly TeamStatusRow[] | undefined;
  /** Each write resolves `true` once stored; the app says what was refused. */
  onCreate(name: string, category: StatusCategory): Promise<boolean>;
  onRename(statusId: string, name: string): Promise<boolean>;
  onMove(statusId: string, position: number): void;
  copy?: Partial<TeamStatusesSettingsCopy>;
};

function NewStatusDialog({
  copy,
  onCreate,
  onClose,
}: {
  copy: TeamStatusesSettingsCopy;
  onCreate: TeamStatusesSettingsProps["onCreate"];
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<StatusCategory>("unstarted");
  return (
    <SettingsDialog
      title={copy.newStatus}
      submitLabel={copy.add}
      canSubmit={name.trim() !== ""}
      onSubmit={() => onCreate(name, category)}
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <NameField id="status-name" label={copy.name} value={name} onChange={setName} />
      <Field>
        <FieldTitle>{copy.category}</FieldTitle>
        <ChoiceMenu
          field
          label={copy.category}
          value={category}
          options={CATEGORIES.map((value) => ({ value, label: copy.categories[value] }))}
          onChange={(value) => setCategory(value as StatusCategory)}
        />
      </Field>
    </SettingsDialog>
  );
}

function RenameStatusDialog({
  status,
  copy,
  onRename,
  onClose,
}: {
  status: TeamStatusRow;
  copy: TeamStatusesSettingsCopy;
  onRename: TeamStatusesSettingsProps["onRename"];
  onClose(): void;
}) {
  const [name, setName] = useState(status.name);
  return (
    <SettingsDialog
      title={copy.renameStatus}
      submitLabel={copy.save}
      canSubmit={name.trim() !== "" && name.trim() !== status.name}
      onSubmit={() => onRename(status.id, name)}
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <NameField id="status-name" label={copy.name} value={name} onChange={setName} />
    </SettingsDialog>
  );
}

export function TeamStatusesSettings(props: TeamStatusesSettingsProps) {
  const copy = { ...DEFAULT_TEAM_STATUSES_COPY, ...props.copy };
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<TeamStatusRow | null>(null);
  if (!props.canRead) return <SettingsNote>{copy.join(props.teamName)}</SettingsNote>;
  const { canManage } = props;
  const rows =
    props.statuses === undefined
      ? undefined
      : [...props.statuses].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

  /**
   * Moves one status past its neighbour with a single write: its new `position` sits between the
   * neighbour and the status beyond it, so no two statuses ever share a position and a failed
   * call changes nothing.
   */
  const move = (index: number, delta: -1 | 1) => {
    const moving = rows?.[index];
    const neighbour = rows?.[index + delta];
    if (moving === undefined || neighbour === undefined) return;
    const beyond = rows?.[index + 2 * delta];
    props.onMove(
      moving.id,
      beyond === undefined
        ? neighbour.position + delta
        : (neighbour.position + beyond.position) / 2,
    );
  };

  return (
    <>
      <SettingsGroup
        title={settingDefaults("status-workflow").label}
        scope="team"
        settingId="status-workflow"
        {...(canManage
          ? {
              action: (
                <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
                  <Plus size={14} aria-hidden />
                  {copy.newStatus}
                </Button>
              ),
            }
          : {})}
      >
        {rows === undefined ? (
          <SettingsLine loading>{copy.loading}</SettingsLine>
        ) : rows.length === 0 ? (
          <SettingsLine>{copy.none}</SettingsLine>
        ) : (
          rows.map((row, index) => (
            <SettingsRow
              key={row.id}
              label={row.name}
              leading={
                <StatusGlyph category={row.category} label={copy.categories[row.category]} />
              }
            >
              <span {...stylex.props(styles.category)}>{copy.categories[row.category]}</span>
              {canManage ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={copy.moveUp(row.name)}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp size={14} aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={copy.moveDown(row.name)}
                    disabled={index === rows.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown size={14} aria-hidden />
                  </Button>
                  <RowMenu
                    label={copy.actionsFor(row.name)}
                    items={[{ label: copy.rename, onSelect: () => setRenaming(row) }]}
                  />
                </>
              ) : null}
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {canManage && creating ? (
        <NewStatusDialog copy={copy} onCreate={props.onCreate} onClose={() => setCreating(false)} />
      ) : null}
      {canManage && renaming !== null ? (
        <RenameStatusDialog
          status={renaming}
          copy={copy}
          onRename={props.onRename}
          onClose={() => setRenaming(null)}
        />
      ) : null}
    </>
  );
}
