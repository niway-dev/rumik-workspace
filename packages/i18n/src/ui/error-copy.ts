import { useCallback } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  errorData,
  errorMessage,
  sprintErrorMessage,
  type ErrorData,
} from "@rumik/convex-api/convex/lib/errors";
import { MAX_SPRINT_NAME_LENGTH } from "@rumik/domain/sprints";

/**
 * The words for refused writes. In English each hook is the function of `convex-api`'s
 * `lib/errors`; in another language it reads the `errors` block of the catalogs by the error's
 * `code`, `field` and `reason`, never by its text.
 */

type Translate = {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
};

/** The catalog's words for an error that carries only codes, or its server message. */
function codeWords(t: Translate, data: ErrorData): string {
  if (data.code === "TRIAL_LIMIT_REACHED") {
    if (data.resource === "agents") return t("trialAgents");
    const counted = data.limit !== undefined && Number.isSafeInteger(data.limit) && data.limit > 0;
    const key = `${counted ? "trialLimit" : "trialReached"}.${data.resource}`;
    if (data.resource !== undefined && t.has(key)) {
      return t(key, counted ? { limit: data.limit as number } : undefined);
    }
    return data.message.trim() === "" ? t("codes.TRIAL_LIMIT_REACHED") : data.message;
  }
  for (const key of [
    data.reason === undefined ? null : `reasons.${data.code}.${data.reason}`,
    data.field === undefined ? null : `fields.${data.code}.${data.field}`,
    `codes.${data.code}`,
  ]) {
    if (key !== null && t.has(key)) return t(key);
  }
  return data.message || t("fallback");
}

/** `errorMessage` in the app's language. */
export function useErrorMessage(): (error: unknown) => string {
  const t = useTranslations("errors") as unknown as Translate;
  const locale = useLocale();
  return useCallback(
    (error: unknown) => {
      if (locale === "en") return errorMessage(error);
      const data = errorData(error);
      return data === null ? t("fallback") : codeWords(t, data);
    },
    [t, locale],
  );
}

/** Which sentence of `errors.sprint` a refusal is, from what it carries. */
function sprintKey(data: ErrorData, error: unknown): string | null {
  if (data.code === "VALIDATION") {
    if (data.field === "name") return "nameTooLong";
    if (data.reason === "overlap") return "overlap";
    if (data.reason === "invalid-date") return "invalidDate";
    if (data.reason === "end-before-start") return "endBeforeStart";
    if (data.reason === "too-long") return "tooLong";
  }
  if (data.code === "CONFLICT") {
    if (data.reason === "closed") return "closed";
    if (data.reason === "notEmpty") return "notEmpty";
    if (data.reason === "upcoming") return "upcoming";
    if (data.reason === "carryTo") {
      const { carryTo } = (error as { data: { carryTo?: unknown } }).data;
      return carryTo === "none" ? "closingNone" : "closingNext";
    }
  }
  return null;
}

/**
 * `sprintErrorMessage` in the app's language. A `VALIDATION` or `CONFLICT` refusal that carries
 * nothing to tell it apart (an archived sprint, a reused operation) keeps the server's sentence.
 */
export function useSprintErrorMessage(): (error: unknown) => string {
  const t = useTranslations("errors") as unknown as Translate;
  const locale = useLocale();
  return useCallback(
    (error: unknown) => {
      if (locale === "en") return sprintErrorMessage(error);
      const data = errorData(error);
      if (data === null) return t("fallback");
      const key = sprintKey(data, error);
      if (key !== null) return t(`sprint.${key}`, { max: MAX_SPRINT_NAME_LENGTH });
      return data.code === "VALIDATION" || data.code === "CONFLICT"
        ? data.message
        : codeWords(t, data);
    },
    [t, locale],
  );
}
