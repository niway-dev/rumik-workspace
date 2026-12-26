import { isProjectIconId } from "@rumik/domain/constants";
import { validateBranchTemplate } from "@rumik/domain/git";
import { appError } from "../lib/errors";

const SLUG = /^[a-z0-9-]{3,32}$/;
const UPPERCASE_KEY = /^[A-Z]{2,5}$/;
const MAX_NAME_LENGTH = 80;

/** A workspace or team name, or a member display name: 1 to 80 characters after trim. Returns the trimmed value. */
export function validateName(value: string, field: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    throw appError("VALIDATION", `${field} must be 1 to ${MAX_NAME_LENGTH} characters`, { field });
  }
  return name;
}

export const MAX_DESCRIPTION_LENGTH = 500;

/**
 * A workspace or team description: plain text, trimmed, at most 500 characters. Returns the trimmed
 * value, `null` for an empty one (the field is cleared). Never parsed: clients render it as text.
 */
export function validateDescription(value: string): string | null {
  const description = value.trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw appError(
      "VALIDATION",
      `description must be at most ${MAX_DESCRIPTION_LENGTH} characters`,
      { field: "description" },
    );
  }
  return description === "" ? null : description;
}

export function validateSlug(value: string): string {
  if (!SLUG.test(value)) {
    throw appError("VALIDATION", "slug must be 3 to 32 characters of a-z, 0-9 and -", {
      field: "slug",
    });
  }
  return value;
}

/** An issue prefix or a team key: two to five capital letters. */
export function validateUppercaseKey(value: string, field: string): string {
  if (!UPPERCASE_KEY.test(value)) {
    throw appError("VALIDATION", `${field} must be 2 to 5 capital letters`, { field });
  }
  return value;
}

/** `DOC-N` keys belong to the docs bank, so no issue prefix may be `DOC`. */
export const RESERVED_ISSUE_PREFIXES: readonly string[] = ["DOC"];

export function validateIssuePrefix(value: string, field: string): string {
  const prefix = validateUppercaseKey(value, field);
  if (RESERVED_ISSUE_PREFIXES.includes(prefix)) {
    throw appError("VALIDATION", `${field} "${prefix}" is reserved for documents`, { field });
  }
  return prefix;
}

/** An unknown IANA zone makes `Intl.DateTimeFormat` throw a `RangeError`. */
export function validateTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch (error) {
    if (error instanceof RangeError) {
      throw appError("VALIDATION", "timezone is not a known time zone", { field: "timezone" });
    }
    throw error;
  }
  return value;
}

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A label or project color: `#rrggbb`. */
export function validateColor(value: string, field = "color"): string {
  if (!HEX_COLOR.test(value)) {
    throw appError("VALIDATION", `${field} must be a #rrggbb color`, { field });
  }
  return value;
}

/** A project icon: one of `PROJECT_ICON_IDS`. */
export function validateProjectIcon(value: string, field = "icon"): string {
  if (!isProjectIconId(value)) {
    throw appError("VALIDATION", `${field} must be a known project icon`, { field });
  }
  return value;
}

/** A real calendar date `YYYY-MM-DD`. */
export function validateDate(value: string, field: string): string {
  if (!ISO_DATE.test(value)) {
    throw appError("VALIDATION", `${field} must be a YYYY-MM-DD date`, { field });
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw appError("VALIDATION", `${field} is not a real calendar date`, { field });
  }
  return value;
}

/** `start` and `end` are ISO dates, so string order is date order. */
export function validateDateOrder(
  start: string | undefined,
  end: string | undefined,
  startField: string,
  endField: string,
): void {
  if (start !== undefined && end !== undefined && start > end) {
    throw appError("VALIDATION", `${startField} must not be after ${endField}`, {
      field: startField,
    });
  }
}

/** A branch name template: it must hold `{key}` or `{KEY}` and produce a valid git branch name. */
export function validateBranchNameTemplate(value: string): string {
  const check = validateBranchTemplate(value);
  if (!check.ok) {
    throw appError("VALIDATION", `branchNameTemplate: ${check.reason}`, {
      field: "branchNameTemplate",
    });
  }
  return value;
}
