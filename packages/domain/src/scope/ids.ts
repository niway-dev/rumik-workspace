import { uuidv7 } from "uuidv7";

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };
export type LogicalId = Brand<string, "LogicalId">;
export type WorkspaceId = Brand<string, "WorkspaceId">;
export type MemberId = Brand<string, "MemberId">;
export type TeamId = Brand<string, "TeamId">;
export const LOGICAL_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function newLogicalId(): LogicalId {
  return uuidv7() as LogicalId;
}
export function isLogicalId(value: string): boolean {
  return LOGICAL_ID_PATTERN.test(value);
}
