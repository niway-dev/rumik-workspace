import { describe, expect, it } from "vitest";
import {
  CAPABILITY_ROLES,
  ROLE_CAPABILITIES,
  capabilityRow,
  describeCell,
} from "../role-capabilities";

describe("ROLE_CAPABILITIES", () => {
  it("has one unique id per row and a cell for every role", () => {
    const ids = ROLE_CAPABILITIES.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of ROLE_CAPABILITIES) {
      expect(Object.keys(row.cells).sort()).toEqual([...CAPABILITY_ROLES].sort());
    }
  });

  it("only a yes carries a condition, and a condition is never empty", () => {
    for (const row of ROLE_CAPABILITIES) {
      for (const cell of Object.values(row.cells)) {
        if (!cell.can) expect(cell).toEqual({ can: false });
        else if (cell.condition !== undefined) expect(cell.condition.trim()).not.toBe("");
      }
    }
  });

  it("names the rows the Workspace page must explain", () => {
    for (const id of [
      "read-team-work",
      "write-in-team",
      "change-team-config",
      "manage-team-members",
      "leave-team",
      "invite",
      "suspend-remove-members",
      "act-on-owner",
      "change-roles",
      "connect-github",
      "read-private",
    ]) {
      expect(capabilityRow(id).id).toBe(id);
    }
    expect(() => capabilityRow("nope")).toThrow();
  });

  it("tells an admin outside a team that writing there comes after joining", () => {
    const cell = capabilityRow("write-in-team").cells.admin;
    expect(cell).toEqual({ can: true, condition: "after joining" });
  });

  it("describes a cell as one line", () => {
    expect(describeCell({ can: false })).toBe("No");
    expect(describeCell({ can: true })).toBe("Yes");
    expect(describeCell({ can: true, condition: "after joining" })).toBe("Yes, after joining");
  });
});
