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

export function keepLastSession(session: AuthSession, askedAfter = signOuts): void {
  if (typeof window !== "undefined" && askedAfter === signOuts) lastSession = session;
}

export function forgetLastSession(): void {
  lastSession = null;
  signOuts += 1;
}
