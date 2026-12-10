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
