import { createServerFn } from "@tanstack/react-start";
import { getToken } from "./auth-server";
import { userIdFromToken } from "./token-subject";

/**
 * The server-held session. `userId` lets the first client render open the member's replica
 * without waiting for `authClient.getSession()`; it is `null` whenever `token` is.
 */
export const getAuthSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ token: string | null; userId: string | null }> => {
    const token = (await getToken()) ?? null;
    return { token, userId: userIdFromToken(token) };
  },
);
