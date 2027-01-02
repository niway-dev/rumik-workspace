import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { useLocale } from "../provider";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import { PEOPLE_IMPORT_NOTICE, PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { formatMinute, type AgentsCopy } from "@rumik/web-ui";

const FIELD_KEYS = {
  agents: "errors.tooManyAgents",
  keys: "errors.tooManyKeys",
  name: "errors.name",
  teamIds: "errors.keyTeams",
  label: "errors.label",
} as const;

const CODE_KEYS = {
  NOT_FOUND: "errors.notFound",
  FORBIDDEN: "errors.forbidden",
  MEMBER_REVOKED: "errors.memberRevoked",
  UNAUTHENTICATED: "errors.unauthenticated",
} as const;

/**
 * Every word of the shared Agents page in the app's language, including the refusals it shows: the
 * server's own messages are English, so they are named by their code and field. `title` and
 * `description` come from the settings registry, which translates them already.
 */
export function useAgentsCopy(page: { title: string; description: string }) {
  const locale = useLocale();
  const t = useTranslations("agentsSettings");
  const { title, description } = page;

  return useMemo(() => {
    const copy: AgentsCopy = {
      title,
      description,
      newAgent: t("newAgent"),
      newAgentDescription: t("newAgentDescription"),
      nameLabel: t("nameLabel"),
      namePlaceholder: t("namePlaceholder"),
      create: t("create"),
      cancel: t("cancel"),
      close: t("close"),
      groupTitle: t("groupTitle"),
      groupScope: t("groupScope"),
      loading: t("loading"),
      empty: t("empty"),
      created: (date, count) => t("created", { date, count }),
      mintKey: t("mintKey"),
      actionsFor: (name) => t("actionsFor", { name }),
      archive: t("archive"),
      archived: t("archived"),
      keys: {
        tableLabel: (name) => t("keys.tableLabel", { name }),
        empty: t("keys.empty"),
        key: t("keys.key"),
        scopes: t("keys.scopes"),
        teams: t("keys.teams"),
        lastUsed: t("keys.lastUsed"),
        expires: t("keys.expires"),
        actions: t("keys.actions"),
        allTeams: t("keys.allTeams"),
        unknownTeam: t("keys.unknownTeam"),
        never: t("keys.never"),
        readsDrafts: t("keys.readsDrafts"),
        revoke: t("keys.revoke"),
        revokeKey: (prefix) => t("keys.revokeKey", { prefix }),
        revoked: t("keys.revoked"),
        expired: t("keys.expired"),
      },
      mint: {
        title: (name) => t("mint.title", { name }),
        description: t("mint.description"),
        label: t("mint.label"),
        scopes: t("mint.scopes"),
        scopeHints: {
          read: t("mint.scopeHints.read"),
          "drafts:write": t("mint.scopeHints.draftsWrite"),
          lease: t("mint.scopeHints.lease"),
          publish: t("mint.scopeHints.publish"),
          "workflow:write": t("mint.scopeHints.workflowWrite"),
          "structure:write": t("mint.scopeHints.structureWrite"),
          "people:import": t("mint.scopeHints.peopleImport"),
        },
        peopleNotice: PEOPLE_IMPORT_NOTICE[locale],
        peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
        teams: t("mint.teams"),
        allTeams: t("mint.allTeams"),
        personalScope: t("mint.personalScope"),
        personalScopeHint: t("mint.personalScopeHint"),
        expires: t("mint.expires"),
        expiryOptions: {
          "90": t("mint.expiryDefault"),
          "30": t("mint.expiryDays", { days: 30 }),
          "365": t("mint.expiryDays", { days: 365 }),
          none: t("mint.expiryNone"),
        },
        cancel: t("mint.cancel"),
        submit: t("mint.submit"),
        revealTitle: (name) => t("mint.revealTitle", { name }),
        revealDescription: t("mint.revealDescription"),
        newKey: t("mint.newKey"),
        copy: t("mint.copy"),
        copied: t("mint.copied"),
        setupMethod: t("mint.setupMethod"),
        cliHint: t("mint.cliHint"),
        mcpHint: t("mint.mcpHint"),
        done: t("mint.done"),
        discardTitle: t("mint.discardTitle"),
        discardDescription: t("mint.discardDescription"),
        goBack: t("mint.goBack"),
        closeAnyway: t("mint.closeAnyway"),
      },
      connect: {
        cliTitle: t("connect.cliTitle"),
        cliBody: t("connect.cliBody"),
        cliBlockLabel: t("connect.cliBlockLabel"),
        cliComments: {
          install: t("connect.cliComments.install"),
          connect: t("connect.cliComments.connect"),
          noDisk: t("connect.cliComments.noDisk"),
          skill: t("connect.cliComments.skill"),
        },
        mcpTitle: t("connect.mcpTitle"),
        mcpBody: t("connect.mcpBody"),
        claudeCode: t("connect.claudeCode"),
        otherClients: t("connect.otherClients"),
        mcpCommandLabel: t("connect.mcpCommandLabel"),
        mcpConfigLabel: t("connect.mcpConfigLabel"),
        copyCommands: t("connect.copyCommands"),
        copyCommand: t("connect.copyCommand"),
        copyConfig: t("connect.copyConfig"),
        copied: t("connect.copied"),
      },
      formatDate: (timestamp) => formatMinute(timestamp, locale),
    };

    const errorText = (failure: unknown): string => {
      const data = errorData(failure);
      if (data === null) return t("errors.generic");
      if (data.code === "TRIAL_LIMIT_REACHED" && data.resource === "agents")
        return t("errors.trial");
      if (data.code === "VALIDATION") {
        const fields: Partial<Record<string, (typeof FIELD_KEYS)[keyof typeof FIELD_KEYS]>> =
          FIELD_KEYS;
        return t(fields[data.field ?? ""] ?? "errors.generic");
      }
      const codes: Partial<Record<string, (typeof CODE_KEYS)[keyof typeof CODE_KEYS]>> = CODE_KEYS;
      return t(codes[data.code] ?? "errors.generic");
    };

    return {
      copy,
      errorText,
      needsConnection: t("errors.needsConnection"),
      offlineError: t("errors.offline"),
      loadFailed: t("errors.loadFailed"),
      keysLoading: t("keysLoading"),
      keysLoadFailed: t("errors.keysLoadFailed"),
    };
  }, [t, locale, title, description]);
}
