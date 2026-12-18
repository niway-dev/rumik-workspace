import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { Route } from "@/routes/_authenticated/w/$slug/teams";

describe("/w/$slug/teams (AC12)", () => {
  it("redirects to the Teams section of the Workspace page", () => {
    let thrown: unknown;
    try {
      (Route.options.beforeLoad as (ctx: unknown) => void)({ params: { slug: "acme" } });
    } catch (error) {
      thrown = error;
    }
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as { options: unknown }).options).toMatchObject({
      to: "/w/$slug/workspace",
      params: { slug: "acme" },
      hash: "teams",
    });
  });
});
