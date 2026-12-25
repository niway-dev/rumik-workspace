import { describe, expect, it } from "vitest";
import { CAPABILITY_ROLES, CAPABILITY_ROLE_LABELS, ROLE_CAPABILITIES } from "@rumik/domain/access";
import { DEFAULT_LOCALE, messages } from "@rumik/i18n";
import { CONDITION_KEYS, membersCapabilities } from "./members-copy";

const conditions = ROLE_CAPABILITIES.flatMap((row) =>
  CAPABILITY_ROLES.flatMap((role) => {
    const cell = row.cells[role];
    return cell.can && cell.condition !== undefined ? [cell.condition] : [];
  }),
);

/** The catalog repeats the domain's table, so the two must not drift. */
describe("the Members capability table's words", () => {
  it("words the English table as the domain does", () => {
    const table = membersCapabilities(DEFAULT_LOCALE);
    expect(table.rows).toEqual(ROLE_CAPABILITIES);
    expect(table.roles).toEqual(
      CAPABILITY_ROLES.map((id) => ({ id, label: CAPABILITY_ROLE_LABELS[id] })),
    );
  });

  it("has a catalog entry for every row and condition of the domain", () => {
    const catalog = messages.en.membersSettings.capabilities;
    expect(Object.keys(catalog.rows)).toEqual(ROLE_CAPABILITIES.map((row) => row.id));
    for (const condition of conditions) {
      expect(Object.keys(CONDITION_KEYS)).toContain(condition);
    }
    expect(Object.keys(catalog.conditions).sort()).toEqual(Object.values(CONDITION_KEYS).sort());
  });

  it("leaves no English in the Spanish table", () => {
    const table = membersCapabilities("es");
    for (const [index, row] of table.rows.entries()) {
      const source = ROLE_CAPABILITIES[index]!;
      expect(row.action).not.toBe(source.action);
      for (const role of CAPABILITY_ROLES) {
        const cell = row.cells[role]!;
        const original = source.cells[role];
        if (cell.can && original.can && original.condition !== undefined) {
          expect(cell.condition).not.toBe(original.condition);
        }
      }
    }
  });
});
