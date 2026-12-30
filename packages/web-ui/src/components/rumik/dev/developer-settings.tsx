import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SettingsGroup, SettingsRow } from "../settings/settings-page";
import { SettingsLine } from "../settings/settings-states";
import { useFeatureFlagSwitches } from "../../../lib/dev/feature-flags";

export type DeveloperSettingsCopy = {
  flagsGroup: string;
  flagsEmpty: string;
  onboardingGroup: string;
  replayLabel: string;
  replayHint: string;
  replayButton: string;
};

export const DEFAULT_DEVELOPER_SETTINGS_COPY: DeveloperSettingsCopy = {
  flagsGroup: "Feature flags",
  flagsEmpty: "No feature flags are declared yet. Add one in packages/domain/src/flags/index.ts.",
  onboardingGroup: "Onboarding",
  replayLabel: "Replay onboarding",
  replayHint: "Walk through the first-run flow from Welcome. Nothing is created or saved.",
  replayButton: "Replay onboarding",
};

export type DeveloperSettingsViewProps = {
  copy?: Partial<DeveloperSettingsCopy>;
  onReplayOnboarding: () => void;
};

/** The dev-only settings page: one switch per declared flag and the onboarding replay. */
export function DeveloperSettingsView({
  copy: overrides,
  onReplayOnboarding,
}: DeveloperSettingsViewProps) {
  const copy = { ...DEFAULT_DEVELOPER_SETTINGS_COPY, ...overrides };
  const { flags, setFlag } = useFeatureFlagSwitches();
  return (
    <>
      <SettingsGroup title={copy.flagsGroup} scope="device" settingId="developer-flags">
        {flags.length === 0 ? (
          <SettingsLine>{copy.flagsEmpty}</SettingsLine>
        ) : (
          flags.map((flag) => (
            <SettingsRow key={flag.id} label={flag.label} hint={flag.description}>
              <Switch
                aria-label={flag.label}
                checked={flag.value}
                onCheckedChange={(checked) => setFlag(flag.id, checked)}
              />
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      <SettingsGroup title={copy.onboardingGroup} scope="device">
        <SettingsRow
          settingId="developer-onboarding"
          label={copy.replayLabel}
          hint={copy.replayHint}
        >
          <Button type="button" variant="outline" onClick={onReplayOnboarding}>
            {copy.replayButton}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
