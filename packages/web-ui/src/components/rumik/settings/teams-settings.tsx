/**
 * The workspace's Teams page: the table of teams and the dialog that creates one. Plain props: the
 * app chooses which teams to list and draws its own links.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Plus } from "lucide-react";
import { useState, type ComponentPropsWithRef, type ReactElement, type ReactNode } from "react";

import { Button } from "../../ui/button";
import { Field, FieldError, FieldLabel } from "../../ui/field";
import { Input } from "../../ui/input";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsTable, useSettingText } from "./settings-page";
import { SettingsLine } from "./settings-states";

const styles = stylex.create({
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  link: {
    color: v5.ink,
    overflowWrap: "anywhere",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  open: { display: "flex", justifyContent: "flex-end" },
  note: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  noteLink: { color: v5.ink, textDecorationLine: "underline" },
});

export type TeamListRow = {
  id: string;
  key: string;
  name: string;
  /** The leads' names, or empty when nobody leads or the roster is not read yet. */
  leads: string;
  members: number | undefined;
};

export type TeamsSettingsCopy = {
  loading: string;
  team: string;
  key: string;
  lead: string;
  members: string;
  settings: string;
  settingsOf(team: string): string;
  none: string;
  noneOfYours: string;
  browse: string;
  workspacePage: string;
  newTeam: string;
  name: string;
  keyLabel: string;
  create: string;
  creating: string;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAMS_COPY: TeamsSettingsCopy = {
  loading: "Loading teams...",
  team: "Team",
  key: "Key",
  lead: "Lead",
  members: "Members",
  settings: "Settings",
  settingsOf: (team) => `Settings of ${team}`,
  none: "No teams yet.",
  noneOfYours: "You are not in a team yet.",
  browse: "To browse, join or request a team, open the",
  workspacePage: "Workspace page",
  newTeam: "New team",
  name: "Name",
  keyLabel: "Key (2 to 5 capital letters)",
  create: "Create team",
  creating: "Creating…",
};

type LinkProps = ComponentPropsWithRef<"a">;

export type TeamsSettingsProps = {
  /** `undefined` while loading. */
  teams: readonly TeamListRow[] | undefined;
  /** An admin's list holds every team; a member's, their own. */
  isAdmin: boolean;
  /** The app's link to a team's settings, spread with the given props. */
  renderTeamLink(team: TeamListRow, props: LinkProps): ReactElement;
  /** The app's link to where teams are browsed and joined. */
  renderWorkspaceLink(props: LinkProps): ReactNode;
  copy?: Partial<TeamsSettingsCopy>;
};

export function TeamsSettings(props: TeamsSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_TEAMS_COPY, ...props.copy };
  const { teams, renderTeamLink } = props;
  return (
    <>
      {teams === undefined ? (
        <SettingsLine loading>{copy.loading}</SettingsLine>
      ) : (
        <SettingsTable
          settingId="team-list"
          label={setting("team-list").label}
          columns={[
            { key: "name", header: copy.team, width: "34%" },
            { key: "key", header: copy.key, width: "14%" },
            { key: "lead", header: copy.lead, width: "24%" },
            { key: "members", header: copy.members, width: "14%" },
            { key: "open", header: "" },
          ]}
          rows={teams.map((team) => ({
            id: team.id,
            cells: [
              renderTeamLink(team, { ...stylex.props(styles.link), children: team.name }),
              <span key="key" {...stylex.props(styles.mono)}>
                {team.key}
              </span>,
              team.leads || "—",
              team.members ?? "—",
              <span key="open" {...stylex.props(styles.open)}>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={copy.settingsOf(team.name)}
                  render={(linkProps) => renderTeamLink(team, linkProps as LinkProps)}
                >
                  {copy.settings}
                </Button>
              </span>,
            ],
          }))}
          empty={props.isAdmin ? copy.none : copy.noneOfYours}
        />
      )}
      <p {...stylex.props(styles.note)}>
        {copy.browse}{" "}
        {props.renderWorkspaceLink({
          ...stylex.props(styles.noteLink),
          children: copy.workspacePage,
        })}
        .
      </p>
    </>
  );
}

/** The action beside the Teams page title, the same in both apps. */
export function NewTeamButton({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <Button type="button" size="sm" onClick={onClick}>
      <Plus size={14} aria-hidden />
      {label}
    </Button>
  );
}

export type NewTeamDialogProps = {
  /** Resolves `null` once created, or what was refused of each field; `{}` if the app said it. */
  onCreate(name: string, key: string): Promise<{ name?: string; key?: string } | null>;
  onClose(): void;
  copy?: Partial<TeamsSettingsCopy>;
};

export function NewTeamDialog({ onCreate, onClose, copy: given }: NewTeamDialogProps) {
  const copy = { ...DEFAULT_TEAMS_COPY, ...given };
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [refused, setRefused] = useState<{ name?: string; key?: string }>({});

  return (
    <SettingsDialog
      title={copy.newTeam}
      submitLabel={copy.create}
      canSubmit={name.trim() !== "" && key !== ""}
      onSubmit={async () => {
        setRefused({});
        const result = await onCreate(name.trim(), key);
        if (result !== null) setRefused(result);
        return result === null;
      }}
      onClose={onClose}
      copy={{ saving: copy.creating, ...copy.dialog }}
    >
      <Field>
        <FieldLabel htmlFor="new-team-name">{copy.name}</FieldLabel>
        <Input
          id="new-team-name"
          value={name}
          aria-invalid={refused.name !== undefined || undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {refused.name === undefined ? null : <FieldError>{refused.name}</FieldError>}
      </Field>
      <Field>
        <FieldLabel htmlFor="new-team-key">{copy.keyLabel}</FieldLabel>
        <Input
          id="new-team-key"
          value={key}
          maxLength={5}
          spellCheck={false}
          style={styles.mono}
          aria-invalid={refused.key !== undefined || undefined}
          onChange={(event) => setKey(event.target.value.toUpperCase())}
        />
        {refused.key === undefined ? null : <FieldError>{refused.key}</FieldError>}
      </Field>
    </SettingsDialog>
  );
}
