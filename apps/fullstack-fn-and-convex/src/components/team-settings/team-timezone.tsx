import * as stylex from "@stylexjs/stylex";
import { useMutation } from "convex/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Field, FieldLabel } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { controlStyles } from "@/components/auth-shell";
import { TimeZoneField } from "@/components/onboarding/time-zone-field";
import { Actions, FormRow } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: "260px",
  },
});

/**
 * A team's time zone: a web-ui Combobox to pick an IANA zone, or the inherit action that clears
 * the stored zone (`timezone: null`) so the team follows the workspace's zone. Leads and admins
 * only; `teams:updateTeam` accepts the value or `null`.
 */
export function TeamTimezone({
  workspaceId,
  teamId,
  timezone,
  workspaceTimezone,
}: {
  workspaceId: string;
  teamId: string;
  /** The team's own IANA zone, or `null` when it inherits the workspace's zone. */
  timezone: string | null;
  /** The workspace's IANA zone, shown as the inherited fallback. */
  workspaceTimezone: string;
}) {
  const updateTeam = useMutation(api.teams.updateTeam);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [draft, setDraft] = useState<string | null | undefined>(undefined);
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSaved(undefined);
    setDraft(undefined);
  }, [timezone]);

  const baseline = saved !== undefined ? saved : timezone;
  const current = draft !== undefined ? draft : baseline;
  const dirty = draft !== undefined && draft !== baseline;
  const display = current === null ? `Inherit workspace timezone (${workspaceTimezone})` : current;

  return (
    <FormRow
      onSubmit={() => {
        if (!dirty || saving) return;
        setSaving(true);
        void updateTeam({ workspaceId, teamId, timezone: current })
          .then(() => {
            setSaved(current);
            setDraft(undefined);
            toast.success("Time zone updated");
          })
          .catch((error: unknown) => {
            toast.error(errorMessage(error));
          })
          .finally(() => {
            setSaving(false);
          });
      }}
    >
      <div {...stylex.props(styles.stack)}>
        <Field>
          <FieldLabel htmlFor="team-timezone">Time zone</FieldLabel>
          <TimeZoneField
            id="team-timezone"
            value={current ?? workspaceTimezone}
            deviceZone={deviceZone}
            onValueChange={(zone) => setDraft(zone)}
          />
        </Field>
        <p {...stylex.props(controlStyles.hint)}>{display}</p>
      </div>
      <Actions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={current === null || saving}
          onClick={() => setDraft(null)}
        >
          Inherit workspace timezone
        </Button>
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </Actions>
    </FormRow>
  );
}
