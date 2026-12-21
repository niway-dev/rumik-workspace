import { describe, expect, it } from "vitest";

import { primaryLabel } from "./flow-model";

describe("primaryLabel", () => {
  const context = { hasInvites: false, workspaceName: "Rumik" };

  it("creates the workspace on the teams step until it exists", () => {
    expect(primaryLabel("teams", context)).toBe("Create workspace");
    expect(primaryLabel("teams", { ...context, workspaceCreated: false })).toBe("Create workspace");
  });

  it("only continues when Back returns to the teams step after creation", () => {
    expect(primaryLabel("teams", { ...context, workspaceCreated: true })).toBe("Continue");
  });
});
