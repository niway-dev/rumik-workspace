import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { SettingsPage, type SettingsPageId } from "@rumik/web-ui";

import { pageText } from "@/lib/settings/settings-text";

/**
 * A Settings page of the web app: the shared frame, the registry's title and description, and the
 * setting the address points at. A new history entry lights the same setting again.
 */
export function WebSettingsPage({
  page,
  description,
  action,
  team,
  children,
}: {
  page: SettingsPageId;
  /** Instead of the registry's description. */
  description?: string;
  action?: ReactNode;
  /** The team a team page belongs to: named above the title and in every group's scope. */
  team?: string;
  children: ReactNode;
}) {
  const hash = useLocation({ select: (location) => location.hash });
  const key = useLocation({ select: (location) => location.state.__TSR_key });
  const text = pageText(page);
  return (
    <SettingsPage
      title={text.title}
      description={description ?? text.description}
      action={action}
      {...(team === undefined ? {} : { crumb: ["Teams", team], teamName: team })}
      target={hash === "" ? null : hash}
      targetKey={key}
    >
      {children}
    </SettingsPage>
  );
}
