import { createContext, useContext } from "react";
import type { HomePin } from "@rumik/sync-react";

export type HomeShell = {
  teams: readonly { id: string; key: string; name: string }[];
  pins: readonly HomePin[];
  resetToken: number;
  newIssueRequest: { teamId: string; seq: number } | null;
  openNewMenu(): void;
  openPin(pinId: string): void;
};

export const HomeShellContext = createContext<HomeShell>({
  teams: [],
  pins: [],
  resetToken: 0,
  newIssueRequest: null,
  openNewMenu: () => {},
  openPin: () => {},
});

export const useHomeShell = () => useContext(HomeShellContext);
