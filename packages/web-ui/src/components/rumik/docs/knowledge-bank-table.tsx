import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Input } from "../../ui/input";
import { NativeSelect } from "../native-select";
import { useUiCopy, type UiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  wrap: { display: "flex", flexDirection: "column", gap: "10px", padding: "16px" },
  controls: { alignItems: "center", display: "flex", gap: "8px" },
  search: { minWidth: "240px", width: "auto" },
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

/** The status column's word for a doc status, in lower case. */
function statusName(status: string, copy: UiCopy["docs"]["bank"]): string {
  if (status === "draft") return copy.cellDraft;
  if (status === "in_review") return copy.cellInReview;
  if (status === "published") return copy.cellPublished;
  if (status === "deprecated") return copy.cellDeprecated;
  return status.replace("_", " ");
}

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
  const copy = useUiCopy().docs.bank;
  return (
    <section aria-label={copy.region} {...stylex.props(styles.wrap)}>
      <div {...stylex.props(styles.controls)}>
        <Input
          type="search"
          aria-label={copy.search}
          placeholder={copy.searchPlaceholder}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          style={styles.search}
        />
        <NativeSelect
          aria-label={copy.filter}
          value={statusFilter}
          onChange={(event) => onStatusFilterChange(event.target.value)}
        >
          <option value="">{copy.all}</option>
          <option value="draft">{copy.draft}</option>
          <option value="in_review">{copy.inReview}</option>
          <option value="published">{copy.published}</option>
          <option value="deprecated">{copy.deprecated}</option>
        </NativeSelect>
      </div>
      {rows.length === 0 ? (
        <p {...stylex.props(styles.empty)}>{copy.noMatch}</p>
      ) : (
        <table {...stylex.props(styles.table)}>
          <thead>
            <tr>
              {[
                copy.key,
                copy.title,
                copy.status,
                copy.scope,
                copy.owner,
                copy.tags,
                copy.updated,
              ].map((name) => (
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
                    {row.title === "" ? copy.untitled : row.title}
                  </button>
                </td>
                <td {...stylex.props(styles.td)}>{statusName(row.status, copy)}</td>
                <td {...stylex.props(styles.td)}>
                  {row.sharedFrom === undefined
                    ? row.scopeLabel
                    : copy.sharedFrom({ from: row.sharedFrom })}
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
