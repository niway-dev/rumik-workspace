import type { authClient } from "./auth-client";

export type AuthSession = typeof authClient.$Infer.Session;
