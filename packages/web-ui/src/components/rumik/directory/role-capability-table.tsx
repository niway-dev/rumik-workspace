import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useState } from "react";

const styles = stylex.create({
  wrap: { overflowX: "auto" },
  table: { borderCollapse: "collapse", fontSize: typeScale.small, width: "100%" },
  th: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink3,
    fontWeight: 500,
    padding: "6px 8px",
    textAlign: "left",
  },
  td: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink2,
    padding: "6px 8px",
    verticalAlign: "top",
  },
  action: { color: v5.ink },
  no: { color: v5.ink3 },
  condition: { color: v5.ink3, display: "block" },
  note: { color: v5.ink3, fontSize: typeScale.small, margin: "8px 0 0" },
  toggle: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    font: "inherit",
    fontSize: typeScale.small,
    padding: 0,
  },
});

/** One cell of the table, structurally the same as the domain's `CapabilityCell`. */
export type CapabilityCellView = { can: false } | { can: true; condition?: string };

/** One row of the table, structurally the same as the domain's `RoleCapability`. */
export type CapabilityRowView = {
  id: string;
  action: string;
  cells: Readonly<Record<string, CapabilityCellView>>;
};

export type RoleCapabilityTableProps = {
  rows: readonly CapabilityRowView[];
  /** The columns, in order: the key into each row's `cells` and the label to draw. */
  roles: readonly { id: string; label: string }[];
  /** Whether the table can be collapsed. The Workspace page collapses it, the Invite dialog does not. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  title?: string;
  /** The note under the table. */
  note?: string;
  /** The table's own words; a missing one stays English. */
  copy?: Partial<RoleCapabilityTableCopy>;
};

export type RoleCapabilityTableCopy = {
  action: string;
  yes: string;
  no: string;
  /** The toggle of a collapsible table. */
  show: string;
  hide: string;
};

/** "What each role can do": a table of actions by role, driven by the domain's capability table. */
export function RoleCapabilityTable({
  rows,
  roles,
  collapsible = false,
  defaultOpen = true,
  title = "What each role can do",
  note = "An agent column covers content only, never governance.",
  copy,
}: RoleCapabilityTableProps) {
  const words: RoleCapabilityTableCopy = {
    action: "Action",
    yes: "Yes",
    no: "No",
    show: `Show ${title.toLowerCase()}`,
    hide: `Hide ${title.toLowerCase()}`,
    ...copy,
  };
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;
  return (
    <div>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          {...stylex.props(styles.toggle)}
        >
          {open ? words.hide : words.show}
        </button>
      ) : null}
      {shown ? (
        <>
          <div {...stylex.props(styles.wrap)}>
            <table aria-label={title} {...stylex.props(styles.table)}>
              <thead>
                <tr>
                  <th scope="col" {...stylex.props(styles.th)}>
                    {words.action}
                  </th>
                  {roles.map((role) => (
                    <th key={role.id} scope="col" {...stylex.props(styles.th)}>
                      {role.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row" {...stylex.props(styles.td, styles.action)}>
                      {row.action}
                    </th>
                    {roles.map((role) => {
                      const cell = row.cells[role.id];
                      if (cell === undefined || !cell.can) {
                        return (
                          <td key={role.id} {...stylex.props(styles.td, styles.no)}>
                            {words.no}
                          </td>
                        );
                      }
                      return (
                        <td key={role.id} {...stylex.props(styles.td)}>
                          {words.yes}
                          {cell.condition === undefined ? null : (
                            <span {...stylex.props(styles.condition)}>{cell.condition}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p {...stylex.props(styles.note)}>{note}</p>
        </>
      ) : null}
    </div>
  );
}
