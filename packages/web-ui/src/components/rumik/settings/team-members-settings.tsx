/**
 * A team's Members settings: who is in the team and who leads it, adding people and answering join
 * requests. Members read the roster; leads and admins change it. Plain props, no app.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { MoreHorizontal, Plus } from "lucide-react";

import { settingDefaults } from "../../../lib/settings/registry";
import { Button } from "../../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { ChoiceMenu } from "../choice-menu";
import { SettingsGroup, SettingsRow } from "./settings-page";

const styles = stylex.create({
  note: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
  empty: {
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
  value: { color: v5.ink2 },
});

export type TeamRoleValue = "lead" | "member";

export type TeamMemberRow = { id: string; displayName: string; role: TeamRoleValue };

export type TeamJoinRequestRow = {
  id: string;
  displayName: string;
  /** When it was asked and what was said with it, already worded. */
  detail: string;
};

export type TeamMembersSettingsCopy = {
  join(team: string): string;
  loading: string;
  none: string;
  noRequests: string;
  roles: Record<TeamRoleValue, string>;
  roleOf(name: string): string;
  actionsFor(name: string): string;
  remove: string;
  addMember: string;
  nobodyToAdd: string;
  approve: string;
  decline: string;
};

export const DEFAULT_TEAM_MEMBERS_COPY: TeamMembersSettingsCopy = {
  join: (team) => `Join ${team} to see its members.`,
  loading: "Loading members...",
  none: "Nobody is in this team yet.",
  noRequests: "No pending requests.",
  roles: { lead: "Lead", member: "Member" },
  roleOf: (name) => `Role of ${name}`,
  actionsFor: (name) => `Actions for ${name}`,
  remove: "Remove from team",
  addMember: "Add member",
  nobodyToAdd: "Everyone is already in the team",
  approve: "Approve",
  decline: "Decline",
};

export type TeamMembersSettingsProps = {
  teamName: string;
  canRead: boolean;
  canManage: boolean;
  /** `undefined` while loading. */
  members: readonly TeamMemberRow[] | undefined;
  /** Pending requests, `undefined` while loading. Read only when `canManage`. */
  requests: readonly TeamJoinRequestRow[] | undefined;
  /** Active workspace members who are not in the team. Read only when `canManage`. */
  candidates: readonly { id: string; displayName: string }[];
  onRoleChange(memberId: string, role: TeamRoleValue): void;
  onRemove(memberId: string): void;
  onAdd(memberId: string): void;
  onDecide(requestId: string, approve: boolean): void;
  copy?: Partial<TeamMembersSettingsCopy>;
};

export function TeamMembersSettings(props: TeamMembersSettingsProps) {
  const copy = { ...DEFAULT_TEAM_MEMBERS_COPY, ...props.copy };
  if (!props.canRead) return <p {...stylex.props(styles.note)}>{copy.join(props.teamName)}</p>;
  const { canManage, members, requests, candidates } = props;
  const roles = (["lead", "member"] as const).map((value) => ({ value, label: copy.roles[value] }));

  const addButton = canManage ? (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <Plus size={14} aria-hidden />
        {copy.addMember}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {candidates.length === 0 ? (
          <DropdownMenuItem disabled>{copy.nobodyToAdd}</DropdownMenuItem>
        ) : (
          candidates.map((candidate) => (
            <DropdownMenuItem key={candidate.id} onClick={() => props.onAdd(candidate.id)}>
              {candidate.displayName}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  return (
    <>
      <SettingsGroup
        title={settingDefaults("team-people").label}
        scope="team"
        settingId="team-people"
        action={addButton}
      >
        {members === undefined ? (
          <p role="status" {...stylex.props(styles.empty)}>
            {copy.loading}
          </p>
        ) : members.length === 0 ? (
          <p {...stylex.props(styles.empty)}>{copy.none}</p>
        ) : (
          members.map((member) => (
            <SettingsRow key={member.id} label={member.displayName}>
              {canManage ? (
                <>
                  <ChoiceMenu
                    field
                    compact
                    label={copy.roleOf(member.displayName)}
                    value={member.role}
                    options={roles}
                    onChange={(role) => props.onRoleChange(member.id, role as TeamRoleValue)}
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={copy.actionsFor(member.displayName)}
                      render={<Button type="button" variant="ghost" size="icon-sm" />}
                    >
                      <MoreHorizontal size={14} aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => props.onRemove(member.id)}>
                        {copy.remove}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              ) : (
                <span {...stylex.props(styles.value)}>{copy.roles[member.role]}</span>
              )}
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {canManage ? (
        <SettingsGroup
          title={settingDefaults("team-join-requests").label}
          scope="team"
          settingId="team-join-requests"
        >
          {requests === undefined || requests.length === 0 ? (
            <p {...stylex.props(styles.empty)}>
              {requests === undefined ? copy.loading : copy.noRequests}
            </p>
          ) : (
            requests.map((request) => (
              <SettingsRow key={request.id} label={request.displayName} hint={request.detail}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => props.onDecide(request.id, false)}
                >
                  {copy.decline}
                </Button>
                <Button type="button" size="sm" onClick={() => props.onDecide(request.id, true)}>
                  {copy.approve}
                </Button>
              </SettingsRow>
            ))
          )}
        </SettingsGroup>
      ) : null}
    </>
  );
}
