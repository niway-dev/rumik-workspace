import { env } from "@/env/client";
import { authClient } from "@/lib/auth/auth-client";
import { forgetLastSession, readLastSession } from "@/lib/auth/last-session";
import { wipeMemberReplicas } from "@/lib/sync/open-web-replica";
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

async function signedInUserId(): Promise<string | undefined> {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error(error.message ?? "Sign out failed");
  return data?.user.id ?? readLastSession()?.userId ?? undefined;
}

// `beforeLeaving` replaces the default erase: docs/features/scoped-sync.md (Decisions).
export const useSignOut = (beforeLeaving?: () => Promise<void>, options?: SignOutOptions) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();

  return useMutation({
    mutationFn: async () => {
      const userId = beforeLeaving === undefined ? await signedInUserId() : undefined;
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
      } else if (userId !== undefined) {
        await wipeMemberReplicas({ deploymentUrl: env.VITE_CONVEX_URL, userId });
      }
    },
    onSuccess: async () => {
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
