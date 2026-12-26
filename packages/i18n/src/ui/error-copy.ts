import { useCallback, useMemo } from "react";
import { createTranslator } from "use-intl";
import { useUiLocale } from "@rumik/web-ui";
import {
  docWriteErrorMessage,
  errorCopy,
  errorData,
  errorMessage,
  sprintErrorMessage,
  uploadErrorMessage,
  type ErrorData,
} from "@rumik/convex-api/convex/lib/errors";
import {
  MAX_ATTACHMENTS_PER_ROOT,
  maxBytesFor,
  maxUploadBytes,
  type AttachmentType,
} from "@rumik/convex-api/convex/lib/attachmentFiles";
import { MAX_SPRINT_NAME_LENGTH } from "@rumik/domain/sprints";
import { messages } from "..";
import type { Locale } from "../config";

/**
 * The words for refused writes. In English each hook is the function of `convex-api`'s
 * `lib/errors`; in another language it reads the `errors` block of the catalogs by the error's
 * `code`, `field` and `reason`, never by its text.
 */

type Translate = {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
};

/**
 * The `errors` messages of the app's language, or `null` in English. It reads the language of the
 * shared components, so these hooks also work where no intl provider is mounted.
 */
function useErrorWords(): { locale: string; t: Translate } | null {
  const locale = useUiLocale();
  return useMemo(() => {
    if (locale === undefined) return null;
    const t = createTranslator({
      locale: locale as Locale,
      messages: messages[locale as Locale],
      namespace: "errors",
    }) as unknown as Translate;
    return { locale, t };
  }, [locale]);
}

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
  const words = useErrorWords();
  return useCallback(
    (error: unknown) => {
      if (words === null) return errorMessage(error);
      const { t } = words;
      const data = errorData(error);
      return data === null ? t("fallback") : codeWords(t, data);
    },
    [words],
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
  const words = useErrorWords();
  return useCallback(
    (error: unknown) => {
      if (words === null) return sprintErrorMessage(error);
      const { t } = words;
      const data = errorData(error);
      if (data === null) return t("fallback");
      const key = sprintKey(data, error);
      if (key !== null) return t(`sprint.${key}`, { max: MAX_SPRINT_NAME_LENGTH });
      return data.code === "VALIDATION" || data.code === "CONFLICT"
        ? data.message
        : codeWords(t, data);
    },
    [words],
  );
}

/**
 * `docWriteErrorMessage` in the app's language. A mapped reason keeps its catalog copy; other
 * `VALIDATION` or `CONFLICT` refusals of a doc or folder write keep the server's own sentence.
 */
export function useDocWriteErrorMessage(): (error: unknown) => string {
  const words = useErrorWords();
  return useCallback(
    (error: unknown) => {
      if (words === null) return docWriteErrorMessage(error);
      const { t } = words;
      const data = errorData(error);
      if (data === null) return t("fallback");
      if (data.code === "VALIDATION" || data.code === "CONFLICT") {
        if (data.reason !== undefined) {
          const key = `reasons.${data.code}.${data.reason}`;
          if (t.has(key)) return t(key);
        }
        return data.message.trim() !== "" ? data.message : codeWords(t, data);
      }
      return codeWords(t, data);
    },
    [words],
  );
}

/** `errorCopy` in the app's language, for a refusal that was stored as its code and message. */
export function useErrorCopy(): (code: string, message: string) => string {
  const words = useErrorWords();
  return useCallback(
    (code: string, message: string) => {
      if (words === null) return errorCopy(code, message);
      return codeWords(words.t, { code, message } as ErrorData);
    },
    [words],
  );
}

/** The refusals of `attachments.finalize` whose sentence needs no figure. */
const UPLOAD_REASONS = new Set(["missing", "duplicate", "unreserved", "mismatch", "type"]);

const MiB = 1024 * 1024;

const decimal = (bytes: number, locale: string): string => {
  const [size, unit] =
    bytes >= 1e9 ? [1e9, "GB"] : bytes >= 1e6 ? [1e6, "MB"] : bytes >= 1e3 ? [1e3, "kB"] : [1, "B"];
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / size)} ${unit}`;
};

/** The size limit of a refused file: its kind names it, and the field names the store. */
function tooLarge(t: Translate, field: string | undefined, type: string | undefined): string {
  const store = field === "attachmentId" ? "r2" : "convex";
  if (type === undefined || type === "") {
    return t("upload.tooLargeFile", { max: maxUploadBytes(store) / MiB });
  }
  const kind = type.startsWith("image/") ? "Image" : type === "application/pdf" ? "Pdf" : "Video";
  return t(`upload.tooLarge${kind}`, { max: maxBytesFor(type as AttachmentType, store) / MiB });
}

/**
 * `uploadErrorMessage` in the app's language. `file` is the one that was sent: its type says which
 * size limit a `tooLarge` refusal is about.
 */
export function useUploadErrorMessage(): (error: unknown, file?: { type: string }) => string {
  const words = useErrorWords();
  return useCallback(
    (error: unknown, file?: { type: string }) => {
      if (words === null) return uploadErrorMessage(error);
      const { t, locale } = words;
      const data = errorData(error);
      if (data === null) {
        return error instanceof Error && error.name === "ImageUploadError"
          ? error.message
          : t("fallback");
      }
      const { reason } = data;
      if (reason === "storage") {
        const { limitBytes, usedBytes } = (error as { data: Record<string, unknown> }).data;
        if (typeof limitBytes === "number" && typeof usedBytes === "number") {
          return t("upload.storage", {
            limit: decimal(limitBytes, locale),
            left: decimal(Math.max(0, limitBytes - usedBytes), locale),
          });
        }
      }
      if (data.code === "VALIDATION" && reason !== undefined) {
        if (reason === "tooLarge") return tooLarge(t, data.field, file?.type);
        if (reason === "full") return t("upload.full", { max: MAX_ATTACHMENTS_PER_ROOT });
        if (UPLOAD_REASONS.has(reason)) return t(`upload.${reason}`);
      }
      return codeWords(t, data);
    },
    [words],
  );
}
