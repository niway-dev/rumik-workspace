import { useLocation } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { useEffect, useState } from "react";
import { useSyncStatus } from "@rumik/sync-react";
import { SessionEndedBar } from "@rumik/web-ui";

/**
 * Longer than a handover takes: when only this tab lost its identity, another one starts syncing
 * for it before this runs out, and the member never hears about it.
 */
export const NOTICE_DELAY_MS = 15_000;

/**
 * Asks the member to sign in again, and only when that is what is missing: this tab has no
 * identity, and neither has the tab that syncs for all of them.
 */
export function SessionEndedNotice() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { errorCode, pending } = useSyncStatus();
  const href = useLocation({ select: (location) => location.href });
  const ended = !isAuthenticated && !isLoading && errorCode === "UNAUTHENTICATED";
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => setDue(true), NOTICE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setDue(false);
    };
  }, [ended]);

  if (!ended || !due) return null;
  return (
    <SessionEndedBar
      pending={pending}
      signInHref={`/auth/login?redirect=${encodeURIComponent(href)}`}
    />
  );
}
