import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeSelect } from "./native-select";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "20px", maxWidth: "520px" },
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  heading: { color: v5.ink, fontSize: "13px", fontWeight: 500, margin: 0 },
  hint: { color: v5.ink2, fontSize: "12px", margin: 0 },
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
  check: { alignItems: "center", color: v5.ink, display: "flex", fontSize: "13px", gap: "8px" },
});

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export type PreferencesFormProps = {
  /** The `ws` and `user:` scopes are downloaded; before that no value is shown. */
  ready: boolean;
  /** The member's stored IANA zone, if any. */
  timezone: string | undefined;
  /** 1 Monday to 7 Sunday; `undefined` is the Monday default. */
  weekStartsOn: number | undefined;
  workspaceTimezone: string | null;
  /** The zone Today uses right now. */
  effectiveZone: string;
  /** The zone this device reports. */
  deviceZone: string;
  /** Set when the stored zone is not a name this device knows. */
  zoneNotice: string | null;
  autoStart: boolean;
  /** An IANA name to store, or `null` to fall back to the workspace's zone. */
  onTimezoneChange(zone: string | null): Promise<void>;
  /** 1 Monday to 7 Sunday; `null` returns to the Monday default. */
  onWeekStartChange(day: number | null): Promise<void>;
  onAutoStartChange(value: boolean): void;
};

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const zoneNames = (): string[] => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
};

/** The preferences every member can open: time zone, week start and branch-copy behavior. */
export function PreferencesForm(props: PreferencesFormProps) {
  const { ready, timezone, weekStartsOn, workspaceTimezone, effectiveZone, deviceZone } = props;
  const [draft, setDraft] = useState(timezone ?? "");
  const [error, setError] = useState<string | null>(null);
  // The stored value wins when another device changes it.
  useEffect(() => setDraft(timezone ?? ""), [timezone]);

  if (!ready) {
    return (
      <p role="status" {...stylex.props(styles.hint)}>
        Syncing your workspace
      </p>
    );
  }

  const saveZone = async (zone: string | null) => {
    if (zone !== null && !isTimeZone(zone)) {
      setError(`"${zone}" is not a time zone. Use a name such as America/Lima.`);
      return;
    }
    setError(null);
    try {
      await props.onTimezoneChange(zone);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the time zone.");
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>Time zone</h2>
        <p {...stylex.props(styles.hint)}>
          Today and This week use {effectiveZone}
          {timezone === undefined
            ? workspaceTimezone === null
              ? " (the default)"
              : " (the workspace's zone)"
            : ""}
          .
        </p>
        {props.zoneNotice ? <p {...stylex.props(styles.hint)}>{props.zoneNotice}</p> : null}
        <div {...stylex.props(styles.row)}>
          <label htmlFor="pref-zone" hidden>
            Time zone
          </label>
          <Input
            id="pref-zone"
            aria-label="Time zone"
            list="pref-zone-names"
            value={draft}
            placeholder={workspaceTimezone ?? "UTC"}
            onChange={(event) => setDraft(event.target.value)}
          />
          <datalist id="pref-zone-names">
            {zoneNames().map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <Button
            size="sm"
            onClick={() => void saveZone(draft.trim() === "" ? null : draft.trim())}
          >
            Save zone
          </Button>
        </div>
        <div {...stylex.props(styles.row)}>
          <Button variant="outline" size="sm" onClick={() => void saveZone(deviceZone)}>
            Use this device's zone
          </Button>
          <Button variant="outline" size="sm" onClick={() => void saveZone(null)}>
            Use the workspace's zone
          </Button>
        </div>
        {error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        ) : null}
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>Week</h2>
        <div {...stylex.props(styles.row)}>
          <label htmlFor="pref-week" {...stylex.props(styles.hint)}>
            Week starts on
          </label>
          <NativeSelect
            id="pref-week"
            value={weekStartsOn === undefined ? "" : String(weekStartsOn)}
            onChange={(event) =>
              void props.onWeekStartChange(
                event.target.value === "" ? null : Number(event.target.value),
              )
            }
          >
            <option value="">Monday (default)</option>
            {WEEKDAYS.map((name, index) => (
              <option key={name} value={String(index + 1)}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>Branches</h2>
        <label {...stylex.props(styles.check)}>
          <input
            type="checkbox"
            checked={props.autoStart}
            onChange={(event) => props.onAutoStartChange(event.target.checked)}
          />
          Start the issue when I copy its branch name
        </label>
      </section>
    </div>
  );
}
