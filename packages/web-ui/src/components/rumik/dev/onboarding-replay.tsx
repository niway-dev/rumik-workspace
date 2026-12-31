import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useCallback, useRef, useState, type MouseEvent } from "react";

import type { AppId } from "../../../lib/navigation/areas";
import { Button } from "../../ui/button";
import {
  OnboardingFlowView,
  type OnboardingActions,
  type OnboardingTeam,
} from "../onboarding/onboarding-flow-view";

const REPLAY_ORIGIN = "https://replay.rumik.invalid";
const REPLAY_TOKEN = "r".repeat(43);
const REPLAY_LINK_NOTICE = "Links are off in the onboarding replay.";

const styles = stylex.create({
  pill: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink2,
    display: "flex",
    fontFamily: v5.fontUi,
    fontSize: typeScale.small,
    gap: "8px",
    left: "50%",
    maxWidth: "calc(100vw - 32px)",
    paddingBlock: "4px",
    paddingInline: "12px 4px",
    position: "fixed",
    top: "8px",
    transform: "translateX(-50%)",
    zIndex: layers.toast,
  },
  // Desktop draws the replay under the title-bar strip: fill that box and keep the pill inside it.
  contained: {
    height: "100%",
    position: "relative",
  },
  pillContained: {
    position: "absolute",
  },
  pillText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export type OnboardingReplayProps = {
  app?: AppId;
  host: string;
  sessionName?: string;
  email?: string;
  onNotify: (message: string) => void;
  onExit: () => void;
};

/** The real onboarding flow against an in-memory account, with no writes and no real links. */
export function OnboardingReplay({
  app = "web",
  host,
  sessionName,
  email,
  onNotify,
  onExit,
}: OnboardingReplayProps) {
  const seq = useRef(0);
  const teamsRef = useRef<OnboardingTeam[]>([]);
  const publishedTeams = useRef(false);
  const exited = useRef(false);
  const [teams, setTeams] = useState<readonly OnboardingTeam[] | undefined>(undefined);

  const nextId = (kind: string) => {
    seq.current += 1;
    return `replay-${kind}-${seq.current}`;
  };

  const actions: OnboardingActions = {
    createWorkspace: async (input) => {
      const teamId = nextId("team");
      teamsRef.current.push({
        teamId,
        name: input.firstTeam.name,
        key: input.firstTeam.key,
      });
      return { workspaceId: nextId("workspace"), slug: input.slug };
    },
    createTeam: async (input) => {
      teamsRef.current.push({
        teamId: nextId("team"),
        name: input.name,
        key: input.key,
      });
      return null;
    },
    createInvitation: async () => ({ token: REPLAY_TOKEN }),
    updateGettingStarted: async () => null,
  };

  const publishTeams = useCallback(() => {
    if (publishedTeams.current) return;
    publishedTeams.current = true;
    setTeams([...teamsRef.current]);
  }, []);

  const exit = useCallback(() => {
    if (exited.current) return;
    exited.current = true;
    onExit();
  }, [onExit]);

  const stopLink = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest("a[href]") === null) return;
    event.preventDefault();
    onNotify(REPLAY_LINK_NOTICE);
  };

  return (
    <div
      onClickCapture={stopLink}
      onAuxClickCapture={stopLink}
      {...stylex.props(app === "desktop" && styles.contained)}
    >
      <OnboardingFlowView
        app={app}
        sessionName={sessionName}
        email={email}
        host={host}
        webUrl={REPLAY_ORIGIN}
        siteUrl={REPLAY_ORIGIN}
        inviteLinkForToken={(token) => `${REPLAY_ORIGIN}/join#${token}`}
        githubSetup={{ configured: true, manifestSetupAllowed: false }}
        teams={teams}
        actions={actions}
        onNotify={onNotify}
        onNavigateStep={publishTeams}
        onComplete={exit}
      />
      <div {...stylex.props(styles.pill, app === "desktop" && styles.pillContained)}>
        <span {...stylex.props(styles.pillText)}>Onboarding replay · nothing is saved</span>
        <Button type="button" variant="ghost" size="xs" onClick={exit}>
          Exit
        </Button>
      </div>
    </div>
  );
}
