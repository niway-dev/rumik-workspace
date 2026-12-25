/**
 * A team's Projects settings: the projects that belong to it. Everyone in the team reads them;
 * leads and admins who are in the team add and rename. Plain props, no app.
 */
import { Plus } from "lucide-react";
import { useState } from "react";

import { settingDefaults } from "../../../lib/settings/registry";
import { Button } from "../../ui/button";
import { NameField } from "./name-field";
import { RowMenu } from "./row-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsGroup, SettingsRow } from "./settings-page";
import { SettingsLine, SettingsNote } from "./settings-states";

export type TeamProjectRow = { id: string; name: string };

export type TeamProjectsSettingsCopy = {
  join(team: string): string;
  loading: string;
  none: string;
  newProject: string;
  renameProject: string;
  name: string;
  add: string;
  save: string;
  rename: string;
  actionsFor(name: string): string;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAM_PROJECTS_COPY: TeamProjectsSettingsCopy = {
  join: (team) => `Join ${team} to see its projects.`,
  loading: "Loading projects...",
  none: "No team projects yet.",
  newProject: "New project",
  renameProject: "Rename project",
  name: "Name",
  add: "Add project",
  save: "Save",
  rename: "Rename",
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
  onCreate(name: string): Promise<boolean>;
  onRename(projectId: string, name: string): Promise<boolean>;
  copy?: Partial<TeamProjectsSettingsCopy>;
};

/** Creates a project, or renames `project`. */
function ProjectDialog({
  project,
  copy,
  onCreate,
  onRename,
  onClose,
}: {
  project: TeamProjectRow | null;
  copy: TeamProjectsSettingsCopy;
  onCreate: TeamProjectsSettingsProps["onCreate"];
  onRename: TeamProjectsSettingsProps["onRename"];
  onClose(): void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  return (
    <SettingsDialog
      title={project === null ? copy.newProject : copy.renameProject}
      submitLabel={project === null ? copy.add : copy.save}
      canSubmit={name.trim() !== "" && name.trim() !== project?.name}
      onSubmit={() => (project === null ? onCreate(name) : onRename(project.id, name))}
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <NameField id="project-name" label={copy.name} value={name} onChange={setName} />
    </SettingsDialog>
  );
}

export function TeamProjectsSettings(props: TeamProjectsSettingsProps) {
  const copy = { ...DEFAULT_TEAM_PROJECTS_COPY, ...props.copy };
  /** `"new"`, the project being renamed, or closed. */
  const [open, setOpen] = useState<"new" | TeamProjectRow | null>(null);
  if (!props.canRead) return <SettingsNote>{copy.join(props.teamName)}</SettingsNote>;
  const { canManage, projects } = props;

  return (
    <>
      <SettingsGroup
        title={settingDefaults("project-list").label}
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
            <SettingsRow key={project.id} label={project.name}>
              {canManage ? (
                <RowMenu
                  label={copy.actionsFor(project.name)}
                  items={[{ label: copy.rename, onSelect: () => setOpen(project) }]}
                />
              ) : null}
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {canManage && open !== null ? (
        <ProjectDialog
          project={open === "new" ? null : open}
          copy={copy}
          onCreate={props.onCreate}
          onRename={props.onRename}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}
