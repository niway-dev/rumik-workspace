import type { DesktopLocation } from "@/features/tabs/desktop-location";

/**
 * What the pages read from the signed-in workspace. Signed out there is none: only the pages that
 * belong to this device render.
 */
export type SettingsShell = {
  /** The replica is still loading: device pages work, workspace pages wait. */
  syncing: boolean;
  workspaceId: string | null;
  workspace: {
    name?: string;
    slug?: string;
    timezone?: string;
    issuePrefix?: string;
    branchNameTemplate?: string;
  };
  teams: readonly {
    id: string;
    key: string;
    name: string;
    description?: string;
    memberCount: number;
  }[];
  /** The server's web app; empty when it has none. */
  webUrl: string;
  /** The deployment's Convex site origin, the target of an invite link. */
  siteUrl: string;
  open(location: DesktopLocation): void;
};
