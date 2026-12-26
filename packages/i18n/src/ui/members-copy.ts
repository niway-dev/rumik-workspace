import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { messages } from "..";
import { isLocale, type Locale } from "../config";
import { useLocale } from "../provider";
import { errorData, type ErrorCode } from "@rumik/convex-api/convex/lib/errors";
import { CAPABILITY_ROLES, ROLE_CAPABILITIES, type CapabilityCell } from "@rumik/domain/access";
import type { MembersSettingsCopy, MembersSettingsProps } from "@rumik/web-ui";

/**
 * The domain words a capability's condition in English; this names each one in the catalog.
 * The desktop `members-copy.test.ts` fails when the domain gains one that is not here.
 */
export const CONDITION_KEYS = {
  "every team": "everyTeam",
  "teams they joined": "joinedTeams",
  "teams its key reaches": "keyTeams",
  "after joining": "afterJoining",
  "as drafts, in teams its key reaches": "draftsInKeyTeams",
  "their own team": "ownTeam",
  "themselves only": "themselves",
  "as members, not admins": "asMembers",
  "not on an owner": "notOnOwner",
  "never the last owner; change role before removing": "neverLastOwner",
  "only drafts it creates, in its delegator's": "ownDrafts",
} as const;

const ERROR_KEYS = {
  UNAUTHENTICATED: "errors.unauthenticated",
  MEMBER_REVOKED: "errors.memberRevoked",
  FORBIDDEN: "errors.forbidden",
  NOT_FOUND: "errors.notFound",
  CONFLICT: "errors.conflict",
  VALIDATION: "errors.validation",
  LAST_OWNER: "errors.lastOwner",
  ALREADY_MEMBER: "errors.alreadyMember",
  RATE_LIMITED: "errors.rateLimited",
} as const satisfies Partial<Record<ErrorCode, string>>;

/** The "What each role can do" table of one language. */
export function membersCapabilities(locale: Locale): MembersSettingsProps["capabilities"] {
  const { roles, capabilities } = messages[locale].membersSettings;
  const rows = capabilities.rows as Record<string, string>;
  const conditions = capabilities.conditions as Record<string, string>;
  const conditionKeys: Record<string, string> = CONDITION_KEYS;
  const cellOf = (cell: CapabilityCell): CapabilityCell => {
    if (!cell.can || cell.condition === undefined) return cell;
    const key = conditionKeys[cell.condition];
    return { can: true, condition: (key && conditions[key]) || cell.condition };
  };
  return {
    rows: ROLE_CAPABILITIES.map((row) => ({
      id: row.id,
      action: rows[row.id] ?? row.action,
      cells: Object.fromEntries(CAPABILITY_ROLES.map((role) => [role, cellOf(row.cells[role])])),
    })),
    roles: CAPABILITY_ROLES.map((id) => ({ id, label: roles[id] })),
    title: capabilities.title,
    note: capabilities.note,
    copy: {
      action: capabilities.action,
      yes: capabilities.yes,
      no: capabilities.no,
      show: capabilities.show,
      hide: capabilities.hide,
    },
  };
}

/** The role table in the app's language, for the Members and Workspace screens. */
export function useMembersCapabilities(): MembersSettingsProps["capabilities"] {
  const locale = useLocale();
  return useMemo(() => membersCapabilities(isLocale(locale) ? locale : "en"), [locale]);
}

/**
 * Every word of the shared Members screen in the app's language, including the refusals it shows:
 * the server's own messages are English, so they are named by their code.
 */
export function useMembersCopy() {
  const t = useTranslations("membersSettings");
  const capabilities = useMembersCapabilities();

  return useMemo(() => {
    const copy: MembersSettingsCopy = {
      title: t("title"),
      description: (people, agents) => t("description", { people, agents: agents ?? 0 }),
      invite: t("invite"),
      peopleTitle: t("peopleTitle"),
      pendingTitle: t("pendingTitle"),
      scopeWorkspace: t("scopeWorkspace"),
      nameColumn: t("nameColumn"),
      roleColumn: t("roleColumn"),
      teamsColumn: t("teamsColumn"),
      statusColumn: t("statusColumn"),
      actionsColumn: t("actionsColumn"),
      noTeams: t("noTeams"),
      active: t("active"),
      suspended: t("suspended"),
      invitedTeams: (keys) => t("invitedTeams", { teams: keys.join(", ") }),
      expired: t("expired"),
      copyLink: t("copyLink"),
      revoke: t("revoke"),
      offline: t("offline"),
      loading: t("loading"),
      loadError: t("loadError"),
      none: t("none"),
      roles: { owner: t("roles.owner"), admin: t("roles.admin"), member: t("roles.member") },
      you: t("you"),
      roleOf: (name) => t("roleOf", { name }),
      actionsFor: (name) => t("actionsFor", { name }),
      restore: t("restore"),
      suspend: t("suspend"),
      remove: t("remove"),
      removeOwnerFirst: t("removeOwnerFirst"),
      cancel: t("cancel"),
      confirm: t("confirm"),
      removeTitle: (name) => t("removeTitle", { name }),
      removeBody: t("removeBody"),
      removeConfirm: t("removeConfirm"),
      suspendTitle: (name) => t("suspendTitle", { name }),
      suspendBody: t("suspendBody"),
      demoteTitle: (name, role) => t("demoteTitle", { name, role }),
      demoteOwnerBody: t("demoteOwnerBody"),
      demoteBody: t("demoteBody"),
      demoteConfirm: t("demoteConfirm"),
      revocation: (count, adminOnly) => {
        if (count === undefined) {
          return t(adminOnly ? "revocationUnknownAdmin" : "revocationUnknown");
        }
        return t(adminOnly ? "revocationAdmin" : "revocation", { count });
      },
      inviteTitle: t("inviteTitle"),
      email: t("email"),
      teamsToJoin: t("teamsToJoin"),
      sendInvite: t("sendInvite"),
      sending: t("sending"),
      inviteRefused: t("inviteRefused"),
      close: t("close"),
    };

    const errorText = (failure: unknown): string => {
      const data = errorData(failure);
      if (data === null) return t("errors.generic");
      if (data.code === "CONFLICT" && data.reason === "demoteFirst") return t("errors.demoteFirst");
      if (data.code === "TRIAL_LIMIT_REACHED") {
        return data.limit === undefined
          ? t("errors.memberLimit")
          : t("errors.memberLimitCount", { limit: data.limit });
      }
      const keys: Partial<Record<string, (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS]>> =
        ERROR_KEYS;
      return t(keys[data.code] ?? "errors.generic");
    };

    return {
      copy,
      capabilities,
      errorText,
      offlineError: t("errors.offline"),
      expiresIn: (days: number) => t("expiresIn", { days }),
    };
  }, [t, capabilities]);
}
