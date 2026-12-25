import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { NativeSelect } from "../native-select";

const styles = stylex.create({
  wrap: { display: "flex", flexDirection: "column", gap: "10px", padding: "16px" },
  controls: { alignItems: "center", display: "flex", gap: "8px" },
  search: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    height: "32px",
    minWidth: "240px",
    paddingInline: "8px",
  },
  table: { borderCollapse: "collapse", fontSize: typeScale.ui, width: "100%" },
  th: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontWeight: 400,
    letterSpacing: "0.06em",
    paddingBlock: "6px",
    paddingInline: "8px",
    textAlign: "left",
    textTransform: "uppercase",
  },
  td: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink2,
    paddingBlock: "7px",
    paddingInline: "8px",
  },
  open: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    padding: 0,
    textAlign: "left",
  },
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.mono },
  empty: { color: v5.ink3, fontSize: typeScale.ui, margin: 0 },
});

export type KnowledgeBankRow = {
  id: string;
  key: string;
  title: string;
  status: string;
  scopeLabel: string;
  ownerName: string;
  tags: string[];
  updatedAt?: number;
  /** A doc only shared with the viewer's team (a minimal shell, online-only body). */
  sharedFrom?: string;
};

export type KnowledgeBankTableProps = {
  rows: KnowledgeBankRow[];
  query: string;
  onQueryChange(value: string): void;
  statusFilter: string;
  onStatusFilterChange(value: string): void;
  onOpen(docId: string): void;
  /** Formats `updatedAt`; the host owns the locale and zone. */
  formatDate?(timestamp: number): string;
};

/** The Knowledge bank: every doc the viewer can see, filterable by title search and status. */
export function KnowledgeBankTable({
  rows,
  query,
  onQueryChange,
  statusFilter,
  onStatusFilterChange,
  onOpen,
  formatDate = (timestamp) => new Date(timestamp).toISOString().slice(0, 10),
}: KnowledgeBankTableProps) {
  return (
    <section aria-label="Knowledge bank" {...stylex.props(styles.wrap)}>
      <div {...stylex.props(styles.controls)}>
        <input
          type="search"
          aria-label="Search the knowledge bank"
          placeholder="Search titles"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          {...stylex.props(styles.search)}
        />
        <NativeSelect
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(event) => onStatusFilterChange(event.target.value)}
        >
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="in_review">In review</option>
          <option value="published">Published</option>
          <option value="deprecated">Deprecated</option>
        </NativeSelect>
      </div>
      {rows.length === 0 ? (
        <p {...stylex.props(styles.empty)}>No docs match.</p>
      ) : (
        <table {...stylex.props(styles.table)}>
          <thead>
            <tr>
              {["Key", "Title", "Status", "Scope", "Owner", "Tags", "Updated"].map((name) => (
                <th key={name} scope="col" {...stylex.props(styles.th)}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td {...stylex.props(styles.td, styles.mono)}>{row.key}</td>
                <td {...stylex.props(styles.td)}>
                  <button
                    type="button"
                    {...stylex.props(styles.open)}
                    onClick={() => onOpen(row.id)}
                  >
                    {row.title === "" ? "Untitled" : row.title}
                  </button>
                </td>
                <td {...stylex.props(styles.td)}>{row.status.replace("_", " ")}</td>
                <td {...stylex.props(styles.td)}>
                  {row.sharedFrom === undefined ? row.scopeLabel : `${row.sharedFrom} (shared)`}
                </td>
                <td {...stylex.props(styles.td)}>{row.ownerName}</td>
                <td {...stylex.props(styles.td)}>{row.tags.join(", ")}</td>
                <td {...stylex.props(styles.td, styles.mono)}>
                  {row.updatedAt === undefined ? "" : formatDate(row.updatedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
