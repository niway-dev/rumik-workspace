import {
  resolveDisplayMode,
  type DeploymentIdentity,
  type DeploymentMode,
} from "@rumik/domain/deployment";
import type { InvitePreview } from "@rumik/web-ui";
import {
  DEFAULT_SERVER_PROFILE_ID,
  legacyProfileMode,
  type ServerProfile,
} from "@/lib/server-profile";

/** The screens a signed-out desktop window can show before a session exists. */
export type PreSessionScreen = "signin" | "choose" | "join" | "invite";

/** Where a Join or Invite screen returns when the member presses Back. */
export type PreSessionReturn =
  | { readonly screen: "signin"; readonly hasWorkspace: boolean }
  | { readonly screen: "choose" };

/** What an invite link names: the target deployment, its token and whether it came from a link. */
export interface InviteRequest {
  readonly serverOrigin: string;
  readonly host: string;
  readonly inviteToken: string;
  readonly derivedConvexUrl: string | null;
  /** Host or deployment slug for the provenance line, never the token. */
  readonly openedFromTarget: string | null;
}

export interface JoinFoundState {
  readonly identity: DeploymentIdentity;
  readonly deploymentOrigin: string;
  readonly displayMode: DeploymentMode;
  readonly host: string;
}

export type JoinLookupState =
  | { readonly status: "idle" }
  | { readonly status: "probing" }
  | ({ readonly status: "found" } & JoinFoundState)
  | { readonly status: "not-found" };

export type InvitePhase = "loading" | "ready" | "unreachable";

export interface InviteState {
  readonly request: InviteRequest;
  readonly phase: InvitePhase;
  readonly identity: DeploymentIdentity | null;
  readonly displayMode: DeploymentMode;
  readonly preview: InvitePreview | null;
  readonly signedInEmail: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly targetProfileId: string | null;
  readonly returnTo: PreSessionReturn;
}

export type PreSessionState =
  | { readonly screen: "signin"; readonly hasWorkspace: boolean }
  | { readonly screen: "choose" }
  | {
      readonly screen: "join";
      readonly lookup: JoinLookupState;
      readonly returnTo: PreSessionReturn;
    }
  | { readonly screen: "invite"; readonly invite: InviteState };

export type PreSessionAction =
  | { readonly type: "showSignin"; readonly hasWorkspace: boolean }
  | { readonly type: "showChoose" }
  | { readonly type: "showJoin"; readonly returnTo: PreSessionReturn }
  | { readonly type: "joinProbe" }
  | { readonly type: "joinFound"; readonly result: JoinFoundState }
  | { readonly type: "joinNotFound" }
  | {
      readonly type: "inviteStarted";
      readonly request: InviteRequest;
      readonly returnTo: PreSessionReturn;
      readonly targetProfileId: string | null;
    }
  | {
      readonly type: "inviteIdentityLoaded";
      readonly identity: DeploymentIdentity;
      readonly displayMode: DeploymentMode;
    }
  | { readonly type: "inviteUnreachable" }
  | { readonly type: "invitePreviewLoaded"; readonly preview: InvitePreview | null }
  | { readonly type: "inviteSignedInEmail"; readonly email: string | null }
  | { readonly type: "inviteBusy"; readonly busy: boolean }
  | { readonly type: "inviteError"; readonly message: string | null }
  | { readonly type: "inviteNotice"; readonly message: string | null }
  | { readonly type: "inviteTargetProfile"; readonly profileId: string | null }
  | { readonly type: "back" };

export const INITIAL_PRE_SESSION_STATE: PreSessionState = {
  screen: "signin",
  hasWorkspace: false,
};

/** The Cloud site origin compiled into this build; only this origin can show the Cloud tag. */
export const TRUSTED_CLOUD_ORIGIN: string = import.meta.env.VITE_CONVEX_SITE_URL ?? "";

/**
 * The launch screen from the stored deployments and their keychain session status:
 * more than one stored and none signed in opens the chooser; otherwise the window opens on the
 * last active workspace's sign-in (which turns into the workspace shell when its session is valid).
 */
export function initialScreen(
  profiles: readonly Pick<ServerProfile, "id">[],
  hasSession: (profileId: string) => boolean,
): PreSessionScreen {
  if (profiles.length > 1 && !profiles.some((profile) => hasSession(profile.id))) return "choose";
  return "signin";
}

/** Resolves the mode a stored profile shows, using the client's trusted Cloud origin. */
export function profileDisplayMode(
  profile: Pick<ServerProfile, "mode" | "kind" | "convexSiteUrl">,
  cloudOrigin: string,
): DeploymentMode {
  return resolveDisplayMode(
    { mode: profile.mode ?? legacyProfileMode(profile) },
    profile.convexSiteUrl,
    [cloudOrigin],
  );
}

/** Whether the sign-in screen shows the selected-workspace identity card. */
export function signInHasWorkspace(
  profile: Pick<ServerProfile, "id"> | null,
  profileCount: number,
): boolean {
  if (profile === null) return false;
  return profileCount > 1 || profile.id !== DEFAULT_SERVER_PROFILE_ID;
}

export function preSessionReturnTarget(state: PreSessionState): PreSessionReturn {
  if (state.screen === "choose") return { screen: "choose" };
  if (state.screen === "signin") {
    return { screen: "signin", hasWorkspace: state.hasWorkspace };
  }
  if (state.screen === "join") return state.returnTo;
  return state.invite.returnTo;
}

/**
 * Pure reducer for the pre-session screens. Each search or invite keeps its request data in the
 * state, so the provider only runs effects and the rendered cards only receive props.
 */
export function preSessionReducer(
  state: PreSessionState,
  action: PreSessionAction,
): PreSessionState {
  switch (action.type) {
    case "showSignin":
      return { screen: "signin", hasWorkspace: action.hasWorkspace };
    case "showChoose":
      return { screen: "choose" };
    case "showJoin":
      return {
        screen: "join",
        lookup: { status: "idle" },
        returnTo: action.returnTo,
      };
    case "joinProbe":
      return state.screen === "join" ? { ...state, lookup: { status: "probing" } } : state;
    case "joinFound":
      return state.screen === "join"
        ? { ...state, lookup: { status: "found", ...action.result } }
        : state;
    case "joinNotFound":
      return state.screen === "join" ? { ...state, lookup: { status: "not-found" } } : state;
    case "inviteStarted":
      return {
        screen: "invite",
        invite: {
          request: action.request,
          phase: "loading",
          identity: null,
          displayMode: "self-hosted",
          preview: null,
          signedInEmail: null,
          busy: false,
          error: null,
          notice: null,
          targetProfileId: action.targetProfileId,
          returnTo: action.returnTo,
        },
      };
    case "inviteIdentityLoaded":
      return state.screen === "invite"
        ? {
            screen: "invite",
            invite: {
              ...state.invite,
              phase: "ready",
              identity: action.identity,
              displayMode: action.displayMode,
            },
          }
        : state;
    case "inviteUnreachable":
      return state.screen === "invite"
        ? { screen: "invite", invite: { ...state.invite, phase: "unreachable" } }
        : state;
    case "invitePreviewLoaded":
      return state.screen === "invite"
        ? { screen: "invite", invite: { ...state.invite, preview: action.preview } }
        : state;
    case "inviteSignedInEmail":
      return state.screen === "invite" && state.invite.signedInEmail !== action.email
        ? { screen: "invite", invite: { ...state.invite, signedInEmail: action.email } }
        : state;
    case "inviteBusy":
      return state.screen === "invite" && state.invite.busy !== action.busy
        ? { screen: "invite", invite: { ...state.invite, busy: action.busy } }
        : state;
    case "inviteError":
      return state.screen === "invite" && state.invite.error !== action.message
        ? { screen: "invite", invite: { ...state.invite, error: action.message } }
        : state;
    case "inviteNotice":
      return state.screen === "invite" && state.invite.notice !== action.message
        ? { screen: "invite", invite: { ...state.invite, notice: action.message } }
        : state;
    case "inviteTargetProfile":
      return state.screen === "invite"
        ? {
            screen: "invite",
            invite: { ...state.invite, targetProfileId: action.profileId },
          }
        : state;
    case "back": {
      if (state.screen === "join" || state.screen === "invite") {
        const returnTo = state.screen === "join" ? state.returnTo : state.invite.returnTo;
        return returnTo.screen === "choose"
          ? { screen: "choose" }
          : { screen: "signin", hasWorkspace: returnTo.hasWorkspace };
      }
      return state;
    }
    default:
      return state;
  }
}
