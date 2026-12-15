import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { requireMemberActor, requireOwner } from "./access";

/**
 * Owner only, and a member's act (an agent is refused first). Returns the owner's own address:
 * the test email never goes to an arbitrary recipient.
 */
export function requireTestEmailRecipient(_ctx: unknown, access: Access, _input: object): string {
  requireMemberActor(access);
  requireOwner(access);
  const email = access.member.email.trim();
  if (email === "") throw appError("VALIDATION", "the owner has no email address");
  return email;
}
