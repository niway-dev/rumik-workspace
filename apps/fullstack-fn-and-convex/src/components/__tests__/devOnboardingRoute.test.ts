import { describe, expect, it } from "vitest";

import { devOnboardingExitTarget, parseDevOnboardingSearch } from "@/lib/dev/onboarding-route";
import { Route } from "@/routes/dev/onboarding";

describe("the dev onboarding search", () => {
  const validate = Route.options.validateSearch as (search: Record<string, unknown>) => {
    from?: string;
  };

  it("keeps a valid workspace slug", () => {
    expect(validate({ from: "acme" })).toEqual({ from: "acme" });
    expect(validate({ from: "acme-labs-2" })).toEqual({ from: "acme-labs-2" });
  });

  it("drops a malformed slug and a missing from", () => {
    for (const from of ["Bad Slug", "ab", "x".repeat(33), "acme_", "", 42, null, undefined]) {
      expect(validate({ from })).toEqual({});
      expect(parseDevOnboardingSearch({ from })).toEqual({});
    }
    expect(validate({})).toEqual({});
    expect(parseDevOnboardingSearch({})).toEqual({});
  });

  it("returns to the Developer settings page when from is set, else home", () => {
    expect(devOnboardingExitTarget("acme")).toEqual({
      to: "/w/$slug/settings/developer",
      params: { slug: "acme" },
    });
    expect(devOnboardingExitTarget()).toEqual({ to: "/" });
  });
});
