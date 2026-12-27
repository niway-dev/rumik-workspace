import { messages } from "@rumik/i18n";
import { describe, expect, it } from "vitest";
import { issueActionReasons } from "../issue-action-rules";

type Translate = Parameters<typeof issueActionReasons>[0];

function translatorOf(locale: "en" | "es"): Translate {
  const catalog = messages[locale].issuePeek as unknown as Record<string, unknown>;
  return ((key: string) =>
    key
      .split(".")
      .reduce<unknown>(
        (node, part) =>
          typeof node === "object" && node !== null
            ? (node as Record<string, unknown>)[part]
            : undefined,
        catalog,
      )) as Translate;
}

const base = {
  draftMode: false,
  unsynced: false,
  workspaceId: "w1",
  online: true,
  canWrite: true,
};

describe("issueActionReasons", () => {
  it("allows properties on an unsynced issue live and refuses them in Draft mode", () => {
    const t = translatorOf("en");
    expect(issueActionReasons(t, { ...base, unsynced: true }).properties).toBeNull();
    expect(issueActionReasons(t, { ...base, unsynced: true, draftMode: true }).properties).toBe(
      "This issue is still syncing.",
    );
  });

  it("refuses properties with the read-only reason without write access, in English and Spanish", () => {
    expect(
      issueActionReasons(translatorOf("en"), {
        ...base,
        canWrite: false,
        readOnlyReason: "You can view this team but not edit it",
      }).properties,
    ).toBe("You can view this team but not edit it");
    expect(
      issueActionReasons(translatorOf("es"), {
        ...base,
        canWrite: false,
        readOnlyReason: "Puedes ver este equipo, pero no editarlo",
      }).properties,
    ).toBe("Puedes ver este equipo, pero no editarlo");
  });

  it("refuses a missing row that is not a draft with the syncing reason", () => {
    expect(issueActionReasons(translatorOf("en"), { ...base, missing: true }).properties).toBe(
      "This issue is still syncing.",
    );
  });
});
