import { hasControlCharacters } from "@rumik/domain/deployment";

/** True when `value` has a C0 control character or DEL (newlines, NUL, escapes). */
export const hasControlChars = hasControlCharacters;
