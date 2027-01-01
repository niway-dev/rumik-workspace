import { createServerFn } from "@tanstack/react-start";
import { getToken } from "./auth-server";
import type { AuthSession } from "./last-session";
import { userIdFromToken } from "./token-subject";

/**
 * The server-held session. `userId` lets the first client render open the member's replica
 * without waiting for `authClient.getSession()`; it is `null` whenever `token` is.
 */
export const getAuthSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthSession> => {
    const token = (await getToken()) ?? null;
    return { token, userId: userIdFromToken(token) };
  },
);
