/**
 * A team's Projects settings: the projects that belong to it. Everyone in the team reads them;
 * leads and admins who are in the team add, rename and choose the icon and color. Plain props, no app.
 */
import {
  DEFAULT_PROJECT_ICON,
  LABEL_COLOR_PRESETS,
  projectAppearance,
  type ProjectAppearance,
  type ProjectIconId,
} from "@rumik/domain/constants";
import { Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/button";
import { ProjectGlyph } from "../project-glyph";
import {
  DEFAULT_LABEL_COLOR_COPY,
  LabelColorField,
  parseLabelColor,
  type LabelColorCopy,
} from "./label-color-field";
import { NameField } from "./name-field";
import {
  DEFAULT_PROJECT_ICON_COPY,
  ProjectIconField,
  type ProjectIconCopy,
} from "./project-icon-field";
import { RowMenu } from "./row-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsGroup, SettingsRow, useSettingText } from "./settings-page";
import { SettingsLine, SettingsNote } from "./settings-states";

/** Without an icon or a color, the project has its default ones. */
export type TeamProjectRow = { id: string; name: string; icon?: string; color?: string };

export type ProjectPatch = { name?: string; icon?: ProjectIconId; color?: string };

export type TeamProjectsSettingsCopy = {
  join(team: string): string;
  loading: string;
  none: string;
  newProject: string;
  editProject: string;
  name: string;
  add: string;
  save: string;
  edit: string;
  actionsFor(name: string): string;
  color?: LabelColorCopy;
  icon?: ProjectIconCopy;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAM_PROJECTS_COPY: TeamProjectsSettingsCopy = {
  join: (team) => `Join ${team} to see its projects.`,
  loading: "Loading projects...",
  none: "No team projects yet.",
  newProject: "New project",
  editProject: "Edit project",
  name: "Name",
  add: "Add project",
  save: "Save",
  edit: "Edit",
  actionsFor: (name) => `Actions for ${name}`,
};

export type TeamProjectsSettingsProps = {
  teamName: string;
  canRead: boolean;
  /** Team projects need team membership: an admin outside the team reads them only. */
  canManage: boolean;
  /** The team's own projects, `undefined` while loading. */
  projects: readonly TeamProjectRow[] | undefined;
  /** Each write resolves `true` once stored; the app says what was refused. */
  onCreate(project: { name: string } & ProjectAppearance): Promise<boolean>;
  /** Only what changed. */
  onUpdate(projectId: string, patch: ProjectPatch): Promise<boolean>;
  copy?: Partial<TeamProjectsSettingsCopy>;
};

/** The color a new project starts with: the presets in turn, without the gray. */
function nextColor(count: number): string {
  const [, ...presets] = LABEL_COLOR_PRESETS;
  return presets[count % presets.length]!.value;
}

/** Creates a project, or edits `project`. */
function ProjectDialog({
  project,
  count,
  copy,
  onCreate,
  onUpdate,
  onClose,
}: {
  project: TeamProjectRow | null;
  /** How many projects the team has. */
  count: number;
  copy: TeamProjectsSettingsCopy;
  onCreate: TeamProjectsSettingsProps["onCreate"];
  onUpdate: TeamProjectsSettingsProps["onUpdate"];
  onClose(): void;
}) {
  // What the project looks like now, chosen or automatic: an untouched field is not sent, so an
  // automatic color stays automatic through a rename.
  const [shown] = useState<ProjectAppearance>(() =>
    project === null
      ? { icon: DEFAULT_PROJECT_ICON, color: nextColor(count) }
      : projectAppearance(project),
  );
  const [name, setName] = useState(project?.name ?? "");
  const [typed, setTyped] = useState(shown.color);
  const [icon, setIcon] = useState(shown.icon);
  const color = parseLabelColor(typed);
  const patch: ProjectPatch = {
    ...(name.trim() === project?.name ? {} : { name }),
    ...(color === null || color.toLowerCase() === shown.color.toLowerCase() ? {} : { color }),
    ...(icon === shown.icon ? {} : { icon }),
  };
  const changed = project === null || Object.keys(patch).length > 0;

  return (
    <SettingsDialog
      title={project === null ? copy.newProject : copy.editProject}
      submitLabel={project === null ? copy.add : copy.save}
      canSubmit={name.trim() !== "" && color !== null && changed}
      onSubmit={() =>
        project === null
          ? onCreate({ name, icon, color: color ?? shown.color })
          : onUpdate(project.id, patch)
      }
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <NameField id="project-name" label={copy.name} value={name} onChange={setName} />
      <LabelColorField
        value={typed}
        onChange={setTyped}
        copy={copy.color ?? DEFAULT_LABEL_COLOR_COPY}
      />
      <ProjectIconField
        value={icon}
        color={color ?? undefined}
        onChange={setIcon}
        copy={copy.icon ?? DEFAULT_PROJECT_ICON_COPY}
      />
    </SettingsDialog>
  );
}

export function TeamProjectsSettings(props: TeamProjectsSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_TEAM_PROJECTS_COPY, ...props.copy };
  const [open, setOpen] = useState<"new" | TeamProjectRow | null>(null);
  if (!props.canRead) return <SettingsNote>{copy.join(props.teamName)}</SettingsNote>;
  const { canManage, projects } = props;

  return (
    <>
      <SettingsGroup
        title={setting("project-list").label}
        scope="team"
        settingId="project-list"
        {...(canManage
          ? {
              action: (
                <Button type="button" variant="outline" size="sm" onClick={() => setOpen("new")}>
                  <Plus size={14} aria-hidden />
                  {copy.newProject}
                </Button>
              ),
            }
          : {})}
      >
        {projects === undefined ? (
          <SettingsLine loading>{copy.loading}</SettingsLine>
        ) : projects.length === 0 ? (
          <SettingsLine>{copy.none}</SettingsLine>
        ) : (
          projects.map((project) => (
            <SettingsRow
              key={project.id}
              label={project.name}
              leading={<ProjectGlyph {...projectAppearance(project)} size={16} />}
            >
              {canManage ? (
                <RowMenu
                  label={copy.actionsFor(project.name)}
                  items={[{ label: copy.edit, onSelect: () => setOpen(project) }]}
                />
              ) : null}
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {canManage && open !== null ? (
        <ProjectDialog
          project={open === "new" ? null : open}
          count={projects?.length ?? 0}
          copy={copy}
          onCreate={props.onCreate}
          onUpdate={props.onUpdate}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}
