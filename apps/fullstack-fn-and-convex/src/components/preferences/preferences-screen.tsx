import type { ReactNode } from "react";
import { toast } from "sonner";
import { deviceTimeZone, useAutoStartOnBranchCopy, useMemberPrefs } from "@rumik/sync-react";
import { PageHeader, PreferencesForm } from "@rumik/web-ui";

import { PageBody } from "@/components/page";

/** The preferences screen every member can open (unlike Settings, which is for admins). */
export function PreferencesScreen({ children }: { children?: ReactNode }) {
  const prefs = useMemberPrefs();
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  return (
    <>
      <PageHeader title="Preferences" />
      <PageBody>
        <PreferencesForm
          ready={prefs.ready}
          timezone={prefs.timezone}
          weekStartsOn={prefs.weekStartsOn}
          workspaceTimezone={prefs.workspaceTimezone}
          effectiveZone={prefs.effectiveZone}
          deviceZone={deviceTimeZone() ?? "UTC"}
          zoneNotice={prefs.zoneNotice}
          autoStart={autoStart}
          onTimezoneChange={async (zone) => {
            await prefs.setTimezone(zone);
            toast.success("Time zone saved");
          }}
          onWeekStartChange={async (day) => {
            try {
              await prefs.setWeekStartsOn(day as 1 | 2 | 3 | 4 | 5 | 6 | 7 | null);
            } catch {
              toast.error("Could not save the week start.");
            }
          }}
          onAutoStartChange={setAutoStart}
        />
        {children}
      </PageBody>
    </>
  );
}
