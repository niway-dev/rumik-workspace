/**
 * A team's Labels settings: its labels with their colors. Everyone in the team reads them; leads
 * and admins add, rename and recolor. Plain props, no app.
 */
import { DEFAULT_LABEL_COLOR } from "@rumik/domain/constants";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { Plus } from "lucide-react";
import { useState } from "react";

import { settingDefaults } from "../../../lib/settings/registry";
import { Button } from "../../ui/button";
import {
  DEFAULT_LABEL_COLOR_COPY,
  LabelColorField,
  parseLabelColor,
  type LabelColorCopy,
} from "./label-color-field";
import { NameField } from "./name-field";
import { RowMenu } from "./row-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsGroup, SettingsRow } from "./settings-page";
import { SettingsLine, SettingsNote } from "./settings-states";

const styles = stylex.create({
  dot: { borderRadius: radii.pill, flexShrink: 0, height: "10px", width: "10px" },
  fill: (color: string) => ({ backgroundColor: color }),
});

export type TeamLabelRow = { id: string; name: string; color: string };

export type TeamLabelsSettingsCopy = {
  join(team: string): string;
  loading: string;
  none: string;
  newLabel: string;
  editLabel: string;
  name: string;
  add: string;
  save: string;
  edit: string;
  actionsFor(name: string): string;
  color?: LabelColorCopy;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAM_LABELS_COPY: TeamLabelsSettingsCopy = {
  join: (team) => `Join ${team} to see its labels.`,
  loading: "Loading labels...",
  none: "No team labels yet.",
  newLabel: "New label",
  editLabel: "Edit label",
  name: "Name",
  add: "Add label",
  save: "Save",
  edit: "Edit",
  actionsFor: (name) => `Actions for ${name}`,
};

export type TeamLabelsSettingsProps = {
  teamName: string;
  canRead: boolean;
  canManage: boolean;
  /** The team's own labels, `undefined` while loading. */
  labels: readonly TeamLabelRow[] | undefined;
  /** Each write resolves `true` once stored; the app says what was refused. */
  onCreate(name: string, color: string): Promise<boolean>;
  /** Only what changed. */
  onUpdate(labelId: string, patch: { name?: string; color?: string }): Promise<boolean>;
  copy?: Partial<TeamLabelsSettingsCopy>;
};

/** Creates a label, or edits `label`. */
function LabelDialog({
  label,
  copy,
  onCreate,
  onUpdate,
  onClose,
}: {
  label: TeamLabelRow | null;
  copy: TeamLabelsSettingsCopy;
  onCreate: TeamLabelsSettingsProps["onCreate"];
  onUpdate: TeamLabelsSettingsProps["onUpdate"];
  onClose(): void;
}) {
  const [name, setName] = useState(label?.name ?? "");
  const [typed, setTyped] = useState(label?.color ?? DEFAULT_LABEL_COLOR);
  const color = parseLabelColor(typed);
  const patch = {
    ...(label !== null && name.trim() === label.name ? {} : { name }),
    ...(color === null || color.toLowerCase() === label?.color.toLowerCase() ? {} : { color }),
  };
  const changed = label === null || Object.keys(patch).length > 0;

  return (
    <SettingsDialog
      title={label === null ? copy.newLabel : copy.editLabel}
      submitLabel={label === null ? copy.add : copy.save}
      canSubmit={name.trim() !== "" && color !== null && changed}
      onSubmit={() =>
        label === null ? onCreate(name, color ?? DEFAULT_LABEL_COLOR) : onUpdate(label.id, patch)
      }
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <NameField id="label-name" label={copy.name} value={name} onChange={setName} />
      <LabelColorField
        value={typed}
        onChange={setTyped}
        copy={copy.color ?? DEFAULT_LABEL_COLOR_COPY}
      />
    </SettingsDialog>
  );
}

export function TeamLabelsSettings(props: TeamLabelsSettingsProps) {
  const copy = { ...DEFAULT_TEAM_LABELS_COPY, ...props.copy };
  /** `"new"`, the label being edited, or closed. */
  const [open, setOpen] = useState<"new" | TeamLabelRow | null>(null);
  if (!props.canRead) return <SettingsNote>{copy.join(props.teamName)}</SettingsNote>;
  const { canManage, labels } = props;

  return (
    <>
      <SettingsGroup
        title={settingDefaults("label-list").label}
        scope="team"
        settingId="label-list"
        {...(canManage
          ? {
              action: (
                <Button type="button" variant="outline" size="sm" onClick={() => setOpen("new")}>
                  <Plus size={14} aria-hidden />
                  {copy.newLabel}
                </Button>
              ),
            }
          : {})}
      >
        {labels === undefined ? (
          <SettingsLine loading>{copy.loading}</SettingsLine>
        ) : labels.length === 0 ? (
          <SettingsLine>{copy.none}</SettingsLine>
        ) : (
          labels.map((label) => (
            <SettingsRow
              key={label.id}
              label={label.name}
              leading={<span aria-hidden {...stylex.props(styles.dot, styles.fill(label.color))} />}
            >
              {canManage ? (
                <RowMenu
                  label={copy.actionsFor(label.name)}
                  items={[{ label: copy.edit, onSelect: () => setOpen(label) }]}
                />
              ) : null}
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {canManage && open !== null ? (
        <LabelDialog
          label={open === "new" ? null : open}
          copy={copy}
          onCreate={props.onCreate}
          onUpdate={props.onUpdate}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}
