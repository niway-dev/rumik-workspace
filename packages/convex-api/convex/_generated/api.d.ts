/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as http from "../http.js";
import type * as invitations from "../invitations.js";
import type * as joinRequests from "../joinRequests.js";
import type * as lib_authEnv from "../lib/authEnv.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_guard from "../lib/guard.js";
import type * as lib_identity from "../lib/identity.js";
import type * as lib_policy from "../lib/policy.js";
import type * as lib_publicAllowlist from "../lib/publicAllowlist.js";
import type * as lib_tokens from "../lib/tokens.js";
import type * as lib_validators from "../lib/validators.js";
import type * as members from "../members.js";
import type * as model_access from "../model/access.js";
import type * as model_invitations from "../model/invitations.js";
import type * as model_joinRequests from "../model/joinRequests.js";
import type * as model_members from "../model/members.js";
import type * as model_teams from "../model/teams.js";
import type * as model_validation from "../model/validation.js";
import type * as model_workspaces from "../model/workspaces.js";
import type * as teams from "../teams.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  http: typeof http;
  invitations: typeof invitations;
  joinRequests: typeof joinRequests;
  "lib/authEnv": typeof lib_authEnv;
  "lib/errors": typeof lib_errors;
  "lib/guard": typeof lib_guard;
  "lib/identity": typeof lib_identity;
  "lib/policy": typeof lib_policy;
  "lib/publicAllowlist": typeof lib_publicAllowlist;
  "lib/tokens": typeof lib_tokens;
  "lib/validators": typeof lib_validators;
  members: typeof members;
  "model/access": typeof model_access;
  "model/invitations": typeof model_invitations;
  "model/joinRequests": typeof model_joinRequests;
  "model/members": typeof model_members;
  "model/teams": typeof model_teams;
  "model/validation": typeof model_validation;
  "model/workspaces": typeof model_workspaces;
  teams: typeof teams;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
};
