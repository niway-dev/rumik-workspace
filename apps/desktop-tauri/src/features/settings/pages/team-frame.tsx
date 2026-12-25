import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { SettingsDialogRefusal, type FieldSaveResult } from "@rumik/web-ui";
import { useAction, useIsOnline } from "@/features/directory/directory-support";
import { useTeamSettingsCopy } from "./team-settings-copy";

const styles = stylex.create({
  refusal: {
    backgroundColor: v5.bg,
    color: v5.danger,
    fontSize: typeScale.label,
    margin: 0,
    paddingBlock: "8px",
    position: "sticky",
    top: 0,
    zIndex: 1,
  },
});

/** What every team settings page is given about its team. The viewer can read every listed team. */
export type TeamPageProps = {
  workspaceId: string;
  team: { id: string; name: string; key: string };
  /** An admin, or a lead of the team. */
  canManage: boolean;
  isMember: boolean;
};

/**
 * The writes of one settings page. Offline nothing is sent. `run` keeps the refusal for the page
 * to say above its rows; `save` hands it back to the field that was saved.
 */
export function useSettingsWrites() {
  const copy = useTeamSettingsCopy();
  const online = useIsOnline();
  const { error, run, clear } = useAction({ offline: copy.offline, failure: copy.errorText });
  const save = async (write: () => Promise<unknown>): Promise<FieldSaveResult> => {
    clear();
    if (!online) return copy.offline;
    try {
      await write();
      return null;
    } catch (failure) {
      return copy.errorText(failure);
    }
  };
  return { copy, online, error, run, save, clear };
}

/** The last refusal above the page, and inside a dialog open over it. */
export function SettingsFrame({
  error,
  onDismiss,
  children,
}: {
  error: string | null;
  onDismiss(): void;
  children: ReactNode;
}) {
  return (
    <SettingsDialogRefusal message={error} onDismiss={onDismiss}>
      {error === null ? null : (
        <p role="alert" {...stylex.props(styles.refusal)}>
          {error}
        </p>
      )}
      {children}
    </SettingsDialogRefusal>
  );
}
