import { useTranslations } from "@rumik/i18n";
import { ByocError } from "@rumik/application/byoc";
import { useMembersCopy as useSharedMembersCopy } from "@rumik/i18n/ui";

export { CONDITION_KEYS, membersCapabilities, useMembersCapabilities } from "@rumik/i18n/ui";

/** The shared Members words, plus the refusal only the desktop can get: a bad server link. */
export function useMembersCopy() {
  const shared = useSharedMembersCopy();
  const t = useTranslations("membersSettings");
  return {
    ...shared,
    errorText: (failure: unknown): string =>
      failure instanceof ByocError ? t("errors.link") : shared.errorText(failure),
  };
}
