/**
 * A team's Sprints settings: the zone that closes a sprint, then the sprints themselves (the app
 * passes `SprintsPanel` in). Plain props, no app.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

import { settingDefaults } from "../../../lib/settings/registry";
import { SettingsGroup, SettingsRow } from "./settings-page";

const styles = stylex.create({
  note: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
});

export type TeamSprintsSettingsCopy = {
  schedule: string;
  zoneHint(zone: string): string;
  join(team: string): string;
};

export const DEFAULT_TEAM_SPRINTS_COPY: TeamSprintsSettingsCopy = {
  schedule: "Schedule",
  zoneHint: (zone) => `In the team’s time zone: ${zone}.`,
  join: (team) => `Join ${team} to see its sprints.`,
};

export type TeamSprintsSettingsProps = {
  teamName: string;
  /** Sprints need team membership; the schedule does not. */
  isMember: boolean;
  zone: string;
  /** Where the zone is changed: the app's link to the team's General page, for who may change it. */
  zoneAction?: ReactNode;
  /** The sprints themselves. */
  children: ReactNode;
  copy?: Partial<TeamSprintsSettingsCopy>;
};

export function TeamSprintsSettings(props: TeamSprintsSettingsProps) {
  const copy = { ...DEFAULT_TEAM_SPRINTS_COPY, ...props.copy };
  return (
    <>
      <SettingsGroup title={copy.schedule} scope="team">
        <SettingsRow
          settingId="sprint-close"
          label={settingDefaults("sprint-close").label}
          hint={copy.zoneHint(props.zone)}
        >
          {props.zoneAction}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup
        title={settingDefaults("sprint-list").label}
        scope="team"
        settingId="sprint-list"
        bare
      >
        {props.isMember ? (
          props.children
        ) : (
          <p {...stylex.props(styles.note)}>{copy.join(props.teamName)}</p>
        )}
      </SettingsGroup>
    </>
  );
}
