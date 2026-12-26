/** One agent's keys by prefix: scopes, teams, last use (to the minute), expiry, and Revoke. */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Badge } from "../../../ui/badge";
import { Button } from "../../../ui/button";
import { SettingsTable } from "../settings-page";
import {
  DEFAULT_AGENTS_COPY,
  keyState,
  type AgentKeyView,
  type KeysCopy,
  type TeamOption,
} from "./agents-copy";

const styles = stylex.create({
  prefix: { color: v5.ink, fontFamily: v5.fontMono, fontSize: typeScale.small },
  dim: { color: v5.ink3 },
  cell: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  muted: { color: v5.ink3, fontSize: typeScale.small, fontWeight: 400 },
  empty: {
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
});

export type KeysTableProps = {
  agentName: string;
  keys: AgentKeyView[];
  /** Every team, to name also one the member has left since minting. */
  teams: TeamOption[];
  now: number;
  onRevoke(keyId: string): void;
  copy?: KeysCopy;
  formatDate?(timestamp: number): string;
};

export function KeysTable({
  agentName,
  keys,
  teams,
  now,
  onRevoke,
  copy = DEFAULT_AGENTS_COPY.keys,
  formatDate = DEFAULT_AGENTS_COPY.formatDate,
}: KeysTableProps) {
  if (keys.length === 0) return <p {...stylex.props(styles.empty)}>{copy.empty}</p>;
  const teamName = (id: string) =>
    teams.find((team) => team.teamId === id)?.name ?? copy.unknownTeam;
  return (
    <SettingsTable
      bare
      wideActions
      label={copy.tableLabel(agentName)}
      columns={[
        { key: "key", header: copy.key },
        { key: "scopes", header: copy.scopes },
        { key: "teams", header: copy.teams },
        { key: "lastUsed", header: copy.lastUsed },
        { key: "expires", header: copy.expires },
        { key: "actions", header: copy.actions, hideHeader: true },
      ]}
      rows={keys.map((key) => {
        const state = keyState(key, now);
        return {
          id: key.id,
          cells: [
            <span {...stylex.props(styles.cell)}>
              <span {...stylex.props(styles.prefix, state !== "active" && styles.dim)}>
                {key.keyPrefix}…
              </span>
              {key.label === undefined ? null : (
                <span {...stylex.props(styles.muted)}>{key.label}</span>
              )}
            </span>,
            <span {...stylex.props(styles.cell)}>
              <span>{key.scopes.join(", ")}</span>
              {key.personalScope ? (
                <span {...stylex.props(styles.muted)}>{copy.readsDrafts}</span>
              ) : null}
            </span>,
            key.teamIds === undefined ? copy.allTeams : key.teamIds.map(teamName).join(", "),
            key.lastUsedAt === undefined ? copy.never : formatDate(key.lastUsedAt),
            key.expiresAt === undefined ? copy.never : formatDate(key.expiresAt),
            state === "active" ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={copy.revokeKey(key.keyPrefix)}
                onClick={() => onRevoke(key.id)}
              >
                {copy.revoke}
              </Button>
            ) : (
              <Badge variant="outline">{state === "revoked" ? copy.revoked : copy.expired}</Badge>
            ),
          ],
        };
      })}
    />
  );
}
