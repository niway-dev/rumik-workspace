import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { deviceTimeZone, useMemberPrefs } from "@rumik/sync-react";
import {
  READING_FONTS,
  READING_FONT_LABEL,
  READING_SIZES,
  READING_SIZE_LABEL,
  isReadingFont,
  isReadingSize,
} from "@rumik/tokens/reading";
import {
  Button,
  ChoiceMenu,
  SegmentedControl,
  SettingsGroup,
  SettingsRow,
  TimeZoneField,
  setReadingFont,
  setReadingSize,
  useReadingPreferences,
} from "@rumik/web-ui";

import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { errorMessage } from "@/lib/convex-errors";
import { settingText } from "@/lib/settings/settings-text";
import { THEME_PREFERENCES, isThemePreference } from "@/lib/theme/preference";
import { setThemePreference, useThemePreference } from "@/lib/theme/store";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The week start that is stored as nothing: Monday, until the member picks a day. */
const DEFAULT_WEEK = "default";

const WEEK_OPTIONS = [
  { value: DEFAULT_WEEK, label: "Monday (default)" },
  ...WEEKDAYS.map((label, index) => ({ value: String(index + 1), label })),
];

const THEME_LABEL = { system: "System", light: "Light", dark: "Dark" } as const;

const styles = stylex.create({
  control: { width: "260px", maxWidth: "100%" },
});

/** The theme stays on this device, in a cookie the server reads. */
function AppearanceGroup() {
  const preference = useThemePreference();
  const text = settingText("theme");
  return (
    <SettingsGroup title="Appearance" scope="device">
      <SettingsRow settingId="theme" {...text}>
        <SegmentedControl
          label={text.label}
          value={preference}
          options={THEME_PREFERENCES.map((value) => ({ value, label: THEME_LABEL[value] }))}
          onChange={(value) => {
            if (isThemePreference(value)) setThemePreference(value);
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

/** Reading stays on this device, so it needs no signed-in member and no synced replica. */
function ReadingGroup() {
  const { size, font } = useReadingPreferences();
  return (
    <SettingsGroup title="Reading" scope="device">
      <SettingsRow settingId="text-size" {...settingText("text-size")}>
        <ChoiceMenu
          field
          label="Text size"
          value={size}
          options={READING_SIZES.map((value) => ({ value, label: READING_SIZE_LABEL[value] }))}
          onChange={(value) => {
            if (isReadingSize(value)) setReadingSize(value);
          }}
        />
      </SettingsRow>
      <SettingsRow settingId="reading-font" {...settingText("reading-font")}>
        <ChoiceMenu
          field
          label="Reading font"
          value={font}
          options={READING_FONTS.map((value) => ({ value, label: READING_FONT_LABEL[value] }))}
          onChange={(value) => {
            if (isReadingFont(value)) setReadingFont(value);
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

/** Time zone and week start. Each choice is saved as it is made. */
function DatesGroup() {
  const prefs = useMemberPrefs();
  const deviceZone = deviceTimeZone() ?? "UTC";

  if (!prefs.ready) {
    return (
      <SettingsGroup title="Dates" scope="account">
        <SettingsRow label="Syncing your workspace" />
      </SettingsGroup>
    );
  }

  const saveZone = async (zone: string | null) => {
    try {
      await prefs.setTimezone(zone);
      toast.success("Time zone saved");
    } catch (failure) {
      toast.error(errorMessage(failure));
    }
  };
  const source =
    prefs.timezone !== undefined
      ? "set by you"
      : prefs.workspaceTimezone === null
        ? "the default"
        : "the workspace's zone";

  return (
    <SettingsGroup title="Dates" scope="account">
      <SettingsRow settingId="time-zone" htmlFor="pref-zone" {...settingText("time-zone")}>
        <div {...stylex.props(styles.control)}>
          <TimeZoneField
            id="pref-zone"
            value={prefs.effectiveZone}
            deviceZone={deviceZone}
            onValueChange={(zone) => void saveZone(zone)}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        label="Zone in use"
        hint={
          <>
            {prefs.effectiveZone}, {source}.{prefs.zoneNotice ? ` ${prefs.zoneNotice}` : null}
          </>
        }
      >
        <Button variant="outline" size="sm" onClick={() => void saveZone(deviceZone)}>
          Use this device&apos;s zone
        </Button>
        <Button variant="outline" size="sm" onClick={() => void saveZone(null)}>
          Use the workspace&apos;s zone
        </Button>
      </SettingsRow>
      <SettingsRow settingId="week-start" {...settingText("week-start")}>
        <ChoiceMenu
          field
          label="Week starts on"
          value={prefs.weekStartsOn === undefined ? DEFAULT_WEEK : String(prefs.weekStartsOn)}
          options={WEEK_OPTIONS}
          onChange={(value) => {
            const day = value === DEFAULT_WEEK ? null : Number(value);
            void prefs
              .setWeekStartsOn(day as 1 | 2 | 3 | 4 | 5 | 6 | 7 | null)
              .catch(() => toast.error("Could not save the week start."));
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

/** The preferences screen every member can open. */
export function PreferencesScreen() {
  return (
    <WebSettingsPage page="preferences">
      <AppearanceGroup />
      <ReadingGroup />
      <DatesGroup />
    </WebSettingsPage>
  );
}
