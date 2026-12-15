import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useRef } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { formatErrorMessage } from "@/lib/auth-session-store";
import { useServers } from "./servers-context";

/**
 * Accepts the invite the member trusted through the Host-Trust gate, once the session on that
 * server is signed in. Renders nothing; it is mounted only while an invite is pending.
 */
export function InviteAcceptor() {
  const servers = useServers();
  const { isAuthenticated } = useConvexAuth();
  const accept = useMutation(api.invitations.acceptInvitation);
  const running = useRef(false);

  const invite = servers?.pendingInvite ?? null;
  const onActiveServer = invite !== null && invite.profileId === servers?.activeServerId;

  useEffect(() => {
    if (!servers || invite === null || !onActiveServer || !isAuthenticated || running.current) {
      return;
    }
    running.current = true;
    void accept({ token: invite.token })
      .catch((error: unknown) => {
        servers.reportError(`Could not accept the invite: ${formatErrorMessage(error)}`);
      })
      .finally(() => {
        running.current = false;
        servers.clearPendingInvite();
      });
  }, [servers, invite, onActiveServer, isAuthenticated, accept]);

  return null;
}
