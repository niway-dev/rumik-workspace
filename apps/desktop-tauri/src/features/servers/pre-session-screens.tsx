import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import {
  WorkspaceChooserCard,
  WorkspaceInviteCard,
  WorkspaceJoinCard,
  type ChooserWorkspaceEntry,
  type JoinLookupResult,
} from "@rumik/web-ui";
import { BootSplash } from "@/features/boot/boot-splash";
import { GoogleHandoffNotice } from "@/features/account/google-handoff";
import { openExternalUrl } from "@/lib/open-external-url";
import { serverHost } from "@/lib/server-profile";
import { profileDisplayMode } from "./pre-session-state";
import { useServers, type ServersApi } from "./servers-context";

const DOCS_URL = "https://rumik.dev/docs/deployment";

const styles = stylex.create({
  notice: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
});

function chooserEntries(servers: ServersApi): ChooserWorkspaceEntry[] {
  return servers.profiles.map((profile) => ({
    id: profile.id,
    name: profile.label,
    logoUrl: profile.logoUrl ?? null,
    deploymentOrigin: profile.convexSiteUrl,
    displayMode: profileDisplayMode(profile, servers.trustedCloudOrigin),
    host: serverHost(profile),
    lastEmail: profile.lastEmail ?? null,
    signedIn: servers.sessionStatus[profile.id] === true,
    unsyncedCount: servers.unsyncedCounts[profile.id] ?? 1,
  }));
}

/**
 * Maps the provider's pre-session state to the shared `@rumik/web-ui` cards. The sign-in state is
 * rendered by `AccountGate` through `SignInScreen`, which shares the same auth session hooks as
 * the signed-in gate.
 */
export function PreSessionScreens() {
  const servers = useServers();
  if (servers === null) return null;
  const state = servers.preSession;

  if (state.screen === "choose") {
    return (
      <WorkspaceChooserCard
        entries={chooserEntries(servers)}
        onSelect={(id) => servers.selectProfile(id)}
        onCopyAddress={(id) => void servers.copyWorkspaceAddress(id)}
        onRemove={(id) => void servers.removeProfile(id)}
        onAdd={() => servers.openJoin()}
        onCreateCloudWorkspace={() => servers.createCloudWorkspace()}
      />
    );
  }

  const canGoBack = servers.profiles.length > 0;
  const onBack = canGoBack ? () => servers.backToPrevious() : undefined;

  if (state.screen === "signin") {
    if (canGoBack) return null;
    return (
      <WorkspaceJoinCard
        result={{ status: "idle" }}
        onFind={(raw) => void servers.findJoin(raw)}
        onContinue={() => servers.continueJoin()}
        onOpenDocs={() => openExternalUrl(DOCS_URL)}
      />
    );
  }

  if (state.screen === "join") {
    const result: JoinLookupResult = state.lookup;
    return (
      <WorkspaceJoinCard
        result={result}
        onFind={(raw) => void servers.findJoin(raw)}
        onContinue={() => servers.continueJoin()}
        onBack={onBack}
        onOpenDocs={() => openExternalUrl(DOCS_URL)}
      />
    );
  }

  if (state.screen === "invite") {
    const { invite } = state;
    if (invite.phase === "loading") return <BootSplash />;
    if (invite.phase === "unreachable" || invite.identity === null) {
      return (
        <WorkspaceJoinCard
          initialValue={invite.request.host}
          result={{ status: "not-found" }}
          onFind={(raw) => void servers.findJoin(raw)}
          onContinue={() => servers.continueJoin()}
          onBack={onBack}
          onOpenDocs={() => openExternalUrl(DOCS_URL)}
        />
      );
    }
    const handoff =
      servers.googleHandoff !== null &&
      servers.googleHandoff.profileId === (invite.targetProfileId ?? servers.activeServerId)
        ? servers.googleHandoff
        : null;
    const failure =
      servers.googleFailure !== null &&
      servers.googleFailure.profileId === (invite.targetProfileId ?? servers.activeServerId)
        ? `${servers.googleFailure.title}. ${servers.googleFailure.body}`
        : null;
    const error = [invite.error, failure].filter((part): part is string => Boolean(part)).join(" ");
    const notice =
      handoff !== null ? (
        <GoogleHandoffNotice
          authUrl={handoff.authUrl}
          busy={invite.busy}
          onFinishFromLink={(raw) => servers.completeSignInFromLink(raw)}
        />
      ) : invite.notice !== null ? (
        <p role="status" {...stylex.props(styles.notice)}>
          {invite.notice}
        </p>
      ) : undefined;
    return (
      <WorkspaceInviteCard
        identity={invite.identity}
        deploymentOrigin={invite.request.serverOrigin}
        displayMode={invite.displayMode}
        host={invite.request.host}
        preview={invite.preview}
        signedInEmail={invite.signedInEmail}
        openedFromTarget={invite.request.openedFromTarget}
        notice={notice}
        error={error === "" ? null : error}
        busy={invite.busy}
        onGoogleSignIn={() => void servers.inviteGoogleSignIn()}
        onCreateAccount={(input) => void servers.inviteCreateAccount(input)}
        onAccept={() => void servers.inviteAccept()}
        onSignOutAndSwitch={() => void servers.inviteSignOutAndSwitch()}
        onSignIn={() => servers.inviteSignIn()}
        onBack={onBack}
        onGoToRumik={() => servers.goToRumik()}
      />
    );
  }

  return null;
}
