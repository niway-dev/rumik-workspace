import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { ChoiceMenu } from "../choice-menu";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  panel: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    position: "absolute",
    right: "16px",
    top: "46px",
    width: "320px",
    zIndex: layers.popover,
  },
  title: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 500, margin: 0 },
  note: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
  audience: { display: "flex", flexDirection: "column", gap: "2px" },
  audienceTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  audienceLine: { color: v5.ink, fontSize: typeScale.label, margin: 0 },
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
    justifyContent: "space-between",
  },
  add: { alignItems: "center", display: "flex", gap: "6px" },
});

export type ShareGrantView = {
  id: string;
  teamId: string;
  teamName: string;
  role: "view" | "edit";
};

export type DocSharePopoverProps = {
  open: boolean;
  onClose(): void;
  grants: ShareGrantView[];
  /** Teams that can still receive a grant (not the source team, not already granted). */
  candidates: { id: string; name: string }[];
  onGrant(input: { teamId: string; role: "view" | "edit" }): void;
  onRevoke(grantId: string): void;
  /** A grant call is running. */
  busy?: boolean;
  /** A short failure message from the last call. */
  error?: string | null;
  /** Why sharing is unavailable (offline, not a team doc); the panel then only explains it. */
  unavailableReason?: string;
  /**
   * "Who can see this": the audience line of the doc (`describeDocAudience`) and, when the
   * sharing list could not be read, a note saying so. Absent, the block is not drawn.
   */
  audience?: { line: string; note?: string } | null;
};

/** The `docGrants` panel of a team doc: active grants, grant `view` or `edit`, revoke. Online-only. */
export function DocSharePopover({
  open,
  onClose,
  grants,
  candidates,
  onGrant,
  onRevoke,
  busy = false,
  error = null,
  unavailableReason,
  audience = null,
}: DocSharePopoverProps) {
  const copy = useUiCopy().docs.share;
  const [teamId, setTeamId] = useState("");
  const [role, setRole] = useState<"view" | "edit">("view");
  const layer = useKeyboardLayer<HTMLDivElement>({ open, onEscape: onClose });
  if (!open) return null;
  const selected = candidates.some((entry) => entry.id === teamId)
    ? teamId
    : (candidates[0]?.id ?? "");
  return (
    <div role="dialog" aria-label={copy.shareDoc} {...layer} {...stylex.props(styles.panel)}>
      {audience === null ? null : (
        <section aria-label={copy.whoSees} {...stylex.props(styles.audience)}>
          <h3 {...stylex.props(styles.audienceTitle)}>{copy.whoSees}</h3>
          <p {...stylex.props(styles.audienceLine)}>{audience.line}</p>
          {audience.note === undefined ? null : (
            <p {...stylex.props(styles.note)}>{audience.note}</p>
          )}
        </section>
      )}
      <h2 {...stylex.props(styles.title)}>{copy.shareWithTeams}</h2>
      {unavailableReason === undefined ? (
        <>
          {grants.length === 0 ? (
            <p {...stylex.props(styles.note)}>{copy.notShared}</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {grants.map((grant) => (
                <li key={grant.id} {...stylex.props(styles.row)}>
                  <span>
                    {grant.teamName} · {grant.role}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    aria-label={copy.revoke({ name: grant.teamName })}
                    onClick={() => onRevoke(grant.id)}
                  >
                    {copy.revokeButton}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {candidates.length === 0 ? null : (
            <div {...stylex.props(styles.add)}>
              <ChoiceMenu
                label={copy.team}
                value={selected}
                options={candidates.map((entry) => ({ value: entry.id, label: entry.name }))}
                onChange={setTeamId}
              />
              <ChoiceMenu
                label={copy.access}
                value={role}
                options={[
                  { value: "view", label: copy.view },
                  { value: "edit", label: copy.edit },
                ]}
                onChange={(next) => setRole(next === "edit" ? "edit" : "view")}
              />
              <Button
                size="sm"
                disabled={busy || selected === ""}
                onClick={() => onGrant({ teamId: selected, role })}
              >
                {copy.grant}
              </Button>
            </div>
          )}
        </>
      ) : (
        <p {...stylex.props(styles.note)}>{unavailableReason}</p>
      )}
      {error === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        {copy.close}
      </Button>
    </div>
  );
}
