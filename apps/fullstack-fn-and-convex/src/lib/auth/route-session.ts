import { getAuthSession } from "./get-auth-session";
import { keepLastSession, readLastSession, signOutCount, type AuthSession } from "./last-session";

class NoAnswerError extends Error {}

// Marked here because a server error can arrive in the browser as a `TypeError` too.
const fetchOrNoAnswer = async (input: RequestInfo | URL, init?: RequestInit) => {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new NoAnswerError(error.message, { cause: error });
  }
};

// Offline navigation: docs/features/auth.md.
export async function getRouteSession(): Promise<AuthSession> {
  const askedAfter = signOutCount();
  try {
    const session = await getAuthSession({ fetch: fetchOrNoAnswer });
    keepLastSession(session, askedAfter);
    return session;
  } catch (error) {
    const last = readLastSession();
    if (last === null || !(error instanceof NoAnswerError)) throw error;
    return last;
  }
}
