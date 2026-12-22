import { describe, expect, it } from "vitest";
import type { DeploymentIdentity } from "@rumik/domain/deployment";
import { createServerProfile } from "@/lib/server-profile";
import {
  INITIAL_PRE_SESSION_STATE,
  initialScreen,
  preSessionReducer,
  profileDisplayMode,
  signInHasWorkspace,
  type InviteRequest,
  type PreSessionState,
} from "../pre-session-state";

const identity: DeploymentIdentity = {
  name: "Acme",
  logoUrl: null,
  mode: "self-hosted",
  authMethods: ["password", "google"],
  signup: "open",
};

const request: InviteRequest = {
  serverOrigin: "https://acme.convex.site",
  host: "acme.convex.site",
  inviteToken: "A".repeat(43),
  derivedConvexUrl: "https://acme.convex.cloud",
  openedFromTarget: "acme",
};

describe("initialScreen", () => {
  const a = { id: "a" };
  const b = { id: "b" };

  it("opens sign-in when no workspace is stored", () => {
    expect(initialScreen([], () => false)).toBe("signin");
  });

  it("opens sign-in for one stored workspace, signed in or not", () => {
    expect(initialScreen([a], () => false)).toBe("signin");
    expect(initialScreen([a], () => true)).toBe("signin");
  });

  it("opens the chooser only when several are stored and none has a valid session", () => {
    expect(initialScreen([a, b], () => false)).toBe("choose");
    expect(initialScreen([a, b], (id) => id === "b")).toBe("signin");
  });
});

describe("profileDisplayMode", () => {
  it("uses the resolved mode and never trusts an untrusted cloud answer", () => {
    const selfHosted = createServerProfile({
      id: "acme",
      convexUrl: "https://acme.convex.cloud",
      convexSiteUrl: "https://acme.convex.site",
      kind: "self-hosted",
      mode: "cloud",
    });
    expect(profileDisplayMode(selfHosted, "https://cloud.convex.site")).toBe("self-hosted");
    const cloud = createServerProfile({
      id: "default",
      convexUrl: "https://cloud.convex.cloud",
      convexSiteUrl: "https://cloud.convex.site",
      kind: "trial",
      mode: "cloud",
    });
    expect(profileDisplayMode(cloud, "https://cloud.convex.site")).toBe("cloud");
  });

  it("falls back from a legacy kind when mode was not stored", () => {
    const legacy = createServerProfile({
      id: "old",
      convexUrl: "https://old.convex.cloud",
      convexSiteUrl: "https://old.convex.site",
      kind: "self-hosted",
    });
    expect(profileDisplayMode(legacy, "https://cloud.convex.site")).toBe("self-hosted");
  });
});

describe("signInHasWorkspace", () => {
  it("is false for the uncustomized single Cloud default and true for a selected workspace", () => {
    expect(signInHasWorkspace(null, 0)).toBe(false);
    expect(signInHasWorkspace({ id: "default" }, 1)).toBe(false);
    expect(signInHasWorkspace({ id: "acme" }, 1)).toBe(true);
    expect(signInHasWorkspace({ id: "default" }, 2)).toBe(true);
  });
});

describe("preSessionReducer", () => {
  it("moves between sign-in, chooser and join and back to the previous screen", () => {
    let state: PreSessionState = INITIAL_PRE_SESSION_STATE;
    state = preSessionReducer(state, { type: "showChoose" });
    expect(state).toEqual({ screen: "choose" });
    state = preSessionReducer(state, {
      type: "showJoin",
      returnTo: { screen: "choose" },
    });
    expect(state.screen).toBe("join");
    state = preSessionReducer(state, { type: "joinProbe" });
    expect(state).toMatchObject({ screen: "join", lookup: { status: "probing" } });
    state = preSessionReducer(state, { type: "joinNotFound" });
    expect(state).toMatchObject({ screen: "join", lookup: { status: "not-found" } });
    state = preSessionReducer(state, { type: "back" });
    expect(state).toEqual({ screen: "choose" });

    state = preSessionReducer(
      { screen: "signin", hasWorkspace: true },
      { type: "showJoin", returnTo: { screen: "signin", hasWorkspace: true } },
    );
    state = preSessionReducer(state, { type: "back" });
    expect(state).toEqual({ screen: "signin", hasWorkspace: true });
  });

  it("stores a found lookup and a freshly resolved invite request", () => {
    const found = {
      identity,
      deploymentOrigin: "https://acme.convex.site",
      displayMode: "self-hosted" as const,
      host: "acme.convex.site",
    };
    let state = preSessionReducer(INITIAL_PRE_SESSION_STATE, {
      type: "showJoin",
      returnTo: { screen: "signin", hasWorkspace: false },
    });
    state = preSessionReducer(state, { type: "joinFound", result: found });
    expect(state).toMatchObject({ screen: "join", lookup: { status: "found", ...found } });

    state = preSessionReducer(INITIAL_PRE_SESSION_STATE, {
      type: "inviteStarted",
      request,
      returnTo: { screen: "signin", hasWorkspace: false },
      targetProfileId: null,
    });
    expect(state).toMatchObject({ screen: "invite", invite: { phase: "loading" } });
    state = preSessionReducer(state, {
      type: "inviteIdentityLoaded",
      identity,
      displayMode: "self-hosted",
    });
    state = preSessionReducer(state, {
      type: "invitePreviewLoaded",
      preview: {
        workspaceName: "Rumik Core",
        role: "member",
        invitedByName: "Cristian",
        emailHint: "a***@example.com",
        expired: false,
        teamNames: ["Engineering"],
      },
    });
    state = preSessionReducer(state, { type: "inviteSignedInEmail", email: "ada@example.com" });
    state = preSessionReducer(state, { type: "inviteBusy", busy: true });
    state = preSessionReducer(state, { type: "inviteError", message: "Wrong password" });
    expect(state).toMatchObject({
      screen: "invite",
      invite: {
        phase: "ready",
        identity,
        signedInEmail: "ada@example.com",
        busy: true,
        error: "Wrong password",
        preview: { workspaceName: "Rumik Core" },
      },
    });
    state = preSessionReducer(state, { type: "inviteUnreachable" });
    expect(state).toMatchObject({ screen: "invite", invite: { phase: "unreachable" } });
    state = preSessionReducer(state, { type: "back" });
    expect(state).toEqual({ screen: "signin", hasWorkspace: false });
  });

  it("ignores actions for another screen and for an unknown action", () => {
    expect(preSessionReducer({ screen: "choose" }, { type: "inviteBusy", busy: true })).toEqual({
      screen: "choose",
    });
    expect(preSessionReducer(INITIAL_PRE_SESSION_STATE, { type: "unknown" } as never)).toEqual(
      INITIAL_PRE_SESSION_STATE,
    );
    expect(
      preSessionReducer(
        { screen: "choose" },
        {
          type: "joinFound",
          result: {
            identity,
            deploymentOrigin: "https://acme.convex.site",
            displayMode: "self-hosted",
            host: "acme.convex.site",
          },
        },
      ),
    ).toEqual({ screen: "choose" });
    expect(preSessionReducer(INITIAL_PRE_SESSION_STATE, { type: "back" })).toEqual(
      INITIAL_PRE_SESSION_STATE,
    );
  });
});
