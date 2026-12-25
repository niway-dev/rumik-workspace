import { Link, useLocation } from "@tanstack/react-router";
import { useMemo } from "react";
import { SettingsPanel, visibleSettings, type SettingsTeam } from "@rumik/web-ui";

import { currentSettingsOf, settingsDestinationOf } from "@/lib/settings/settings-nav";

const EXACT = { exact: true, includeSearch: true, includeHash: true } as const;

/**
 * The web app's Settings sidebar, drawn in the area panel. Every row and result is a real link, so
 * "open in a new tab" works. The server still refuses what a role does not allow; this only leaves
 * out what the member could not use.
 */
export function WebSettingsPanel({
  slug,
  isAdmin,
  teams,
}: {
  slug: string;
  isAdmin: boolean;
  /** Every active team of the workspace; the registry keeps those this member can open. */
  teams: readonly SettingsTeam[];
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const hash = useLocation({ select: (location) => location.hash });
  const visible = useMemo(
    () =>
      visibleSettings({
        app: "web",
        signedIn: true,
        role: isAdmin ? "admin" : "member",
        teams,
      }),
    [isAdmin, teams],
  );
  return (
    <SettingsPanel
      visible={visible}
      current={currentSettingsOf(pathname, `/w/${slug}`, hash, teams)}
      resolve={(target) => {
        const destination = settingsDestinationOf(slug, target, teams);
        if (destination === null) return {};
        return {
          render: (
            <Link
              activeOptions={EXACT}
              {...(destination as { to: "/w/$slug"; params: { slug: string }; hash?: string })}
            />
          ),
        };
      }}
    />
  );
}
