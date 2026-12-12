import { scopeKey } from "@rumik/domain/scope";
import type { Access } from "../lib/guard";

/**
 * The scopes a client keeps a replica of: `ws`, the caller's own `user:<memberId>` and `team:<id>`
 * for each team they belong to. An admin reads every team but only the ones they belong to are
 * warm; the rest keep using the live queries.
 */
export function warmScopes(access: Access): string[] {
  return [
    scopeKey.ws(),
    scopeKey.user(access.member.id),
    ...[...access.teamIds].sort().map((id) => scopeKey.team(id)),
  ];
}
