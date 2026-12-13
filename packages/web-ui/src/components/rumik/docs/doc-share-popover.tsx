import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { NativeSelect } from "../native-select";

const styles = stylex.create({
  panel: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: "8px",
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
    zIndex: 20,
  },
  title: { color: v5.ink, fontSize: "13px", fontWeight: 500, margin: 0 },
  note: { color: v5.ink3, fontSize: "12px", margin: 0 },
  error: { color: "#E5484D", fontSize: "12px", margin: 0 },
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
    fontSize: "12.5px",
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
}: DocSharePopoverProps) {
  const [teamId, setTeamId] = useState("");
  const [role, setRole] = useState<"view" | "edit">("view");
  if (!open) return null;
  const selected = candidates.some((entry) => entry.id === teamId)
    ? teamId
    : (candidates[0]?.id ?? "");
  return (
    <div
      role="dialog"
      aria-label="Share doc"
      {...stylex.props(styles.panel)}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <h2 {...stylex.props(styles.title)}>Share with teams</h2>
      {unavailableReason === undefined ? (
        <>
          {grants.length === 0 ? (
            <p {...stylex.props(styles.note)}>Not shared with any other team.</p>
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
                    aria-label={`Revoke ${grant.teamName}`}
                    onClick={() => onRevoke(grant.id)}
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {candidates.length === 0 ? null : (
            <div {...stylex.props(styles.add)}>
              <NativeSelect
                aria-label="Team"
                value={selected}
                onChange={(event) => setTeamId(event.target.value)}
              >
                {candidates.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect
                aria-label="Access"
                value={role}
                onChange={(event) => setRole(event.target.value === "edit" ? "edit" : "view")}
              >
                <option value="view">View</option>
                <option value="edit">Edit</option>
              </NativeSelect>
              <Button
                size="sm"
                disabled={busy || selected === ""}
                onClick={() => onGrant({ teamId: selected, role })}
              >
                Grant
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
        Close
      </Button>
    </div>
  );
}
