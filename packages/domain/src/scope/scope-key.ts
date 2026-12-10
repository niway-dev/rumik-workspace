import { z } from "zod";
import { isLogicalId } from "./ids";

export type ScopeKey = "ws" | `team:${string}` | `user:${string}`;
export type ParsedScope =
  | { kind: "ws" }
  | { kind: "team"; teamId: string }
  | { kind: "user"; memberId: string };
export class ScopeKeyError extends Error {
  readonly value: string;
  constructor(value: string) {
    super(`Invalid scope key: ${value}`);
    this.name = "ScopeKeyError";
    this.value = value;
  }
}
export const scopeKey = {
  ws(): "ws" {
    return "ws";
  },
  team(teamId: string): `team:${string}` {
    const key = `team:${teamId}` as const;
    if (!isLogicalId(teamId)) throw new ScopeKeyError(key);
    return key;
  },
  user(memberId: string): `user:${string}` {
    const key = `user:${memberId}` as const;
    if (!isLogicalId(memberId)) throw new ScopeKeyError(key);
    return key;
  },
};

export function parseScopeKey(value: string): ParsedScope {
  if (value === "ws") return { kind: "ws" };
  if (value.startsWith("team:")) {
    const teamId = value.slice("team:".length);
    if (isLogicalId(teamId)) return { kind: "team", teamId };
  } else if (value.startsWith("user:")) {
    const memberId = value.slice("user:".length);
    if (isLogicalId(memberId)) return { kind: "user", memberId };
  }
  throw new ScopeKeyError(value);
}

export function isScopeKey(value: string): value is ScopeKey {
  try {
    parseScopeKey(value);
    return true;
  } catch {
    return false;
  }
}

// No type annotation: zod narrows the output type to ScopeKey from the type guard.
export const scopeKeySchema = z.string().refine(isScopeKey, { message: "Invalid scope key" });
