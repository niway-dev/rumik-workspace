import { messages } from "@rumik/i18n";
import { describe, expect, it } from "vitest";
import { issueActionReasons } from "../issue-action-rules";

type Translate = Parameters<typeof issueActionReasons>[0];

function englishTranslator(): Translate {
  const catalog = messages.en.issuePeek as unknown as Record<string, unknown>;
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
    const t = englishTranslator();
    expect(issueActionReasons(t, { ...base, unsynced: true }).properties).toBeNull();
    expect(issueActionReasons(t, { ...base, unsynced: true, draftMode: true }).properties).toBe(
      "This issue is still syncing.",
    );
  });

  it("refuses properties with the read-only reason without write access", () => {
    expect(
      issueActionReasons(englishTranslator(), {
        ...base,
        canWrite: false,
        readOnlyReason: "You can view this team but not edit it",
      }).properties,
    ).toBe("You can view this team but not edit it");
  });

  it("refuses a missing row that is not a draft with the syncing reason", () => {
    expect(issueActionReasons(englishTranslator(), { ...base, missing: true }).properties).toBe(
      "This issue is still syncing.",
    );
  });
});
