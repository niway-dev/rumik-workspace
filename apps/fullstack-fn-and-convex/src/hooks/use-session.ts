import { env } from "@/env/client";
import { authClient } from "@/lib/auth/auth-client";
import { forgetLastSession } from "@/lib/auth/last-session";
import { hasLocalCopy, wipeMemberReplicas } from "@/lib/sync/open-web-replica";
import { UNSYNCED_COPY_WARNING } from "@/lib/sync/sign-out-warning";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";

export const sessionKeys = {
  all: ["auth"] as const,
  session: () => [...sessionKeys.all, "session"] as const,
};

export const useSession = () => {
  const {
    data: session,
    isPending,
    error,
    refetch,
  } = useQuery({
    queryKey: sessionKeys.session(),
    queryFn: async () => {
      const { data, error } = await authClient.getSession();

      if (error || !data) {
        return null;
      }

      return data;
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
    refetchOnWindowFocus: true,
  });

  return { session, isPending, error, refetch };
};

export type SignOutOptions = {
  /** Keep the user on the current route instead of redirecting to `/auth/login`. */
  stay?: boolean;
};

async function memberToErase(): Promise<{ deploymentUrl: string; userId: string } | undefined> {
  try {
    const { data, error } = await authClient.getSession();
    if (error) throw error;
    return data ? { deploymentUrl: env.VITE_CONVEX_URL, userId: data.user.id } : undefined;
  } catch (error) {
    console.warn("The session could not be read; signing out without erasing", error);
    return undefined;
  }
}

// Resolves `false` when the member cancels: docs/features/scoped-sync.md (Decisions).
export const useSignOut = (beforeLeaving?: () => Promise<void>, options?: SignOutOptions) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();

  return useMutation({
    mutationFn: async () => {
      const member = beforeLeaving === undefined ? await memberToErase() : undefined;
      if (member && (await hasLocalCopy(member)) && !window.confirm(UNSYNCED_COPY_WARNING)) {
        return false;
      }
      const result = await authClient.signOut();
      if (result && typeof result === "object" && "error" in result && result.error) {
        const message =
          typeof result.error === "object" &&
          result.error !== null &&
          "message" in result.error &&
          typeof result.error.message === "string"
            ? result.error.message
            : "Sign out failed";
        throw new Error(message);
      }
      forgetLastSession();
      if (beforeLeaving !== undefined) {
        await beforeLeaving();
      } else if (member !== undefined) {
        try {
          await wipeMemberReplicas(member);
        } catch (error) {
          console.warn("The local copy could not be erased on sign-out", error);
        }
      }
      return true;
    },
    onSuccess: async (signedOut) => {
      if (!signedOut) return;
      // Drop every cached answer: live queries hold the previous member's rows.
      queryClient.clear();
      queryClient.setQueryData(sessionKeys.session(), null);
      queryClient.invalidateQueries({ queryKey: sessionKeys.all });
      await router.invalidate();
      if (!options?.stay) {
        navigate({ to: "/auth/login" });
      }
    },
  });
};

// Helper to invalidate session (call when backend returns 401)
export const useInvalidateSession = () => {
  const queryClient = useQueryClient();

  return () => {
    queryClient.setQueryData(sessionKeys.session(), null);
    queryClient.invalidateQueries({ queryKey: sessionKeys.all });
  };
};
