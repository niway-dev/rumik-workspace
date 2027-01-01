export type AuthSession = { token: string | null; userId: string | null };

// Browser only, and why it exists: docs/features/auth.md.
let lastSession: AuthSession | null = null;
let signOuts = 0;

export function readLastSession(): AuthSession | null {
  return lastSession;
}

export function signOutCount(): number {
  return signOuts;
}

export function keepLastSession(session: AuthSession, askedAfter: number): void {
  if (typeof window !== "undefined" && askedAfter === signOuts) lastSession = session;
}

/** The session the server rendered the page with: older than any sign-out of this tab. */
export function seedLastSession(session: AuthSession): void {
  if (lastSession === null) keepLastSession(session, 0);
}

export function forgetLastSession(): void {
  lastSession = null;
  signOuts += 1;
}
