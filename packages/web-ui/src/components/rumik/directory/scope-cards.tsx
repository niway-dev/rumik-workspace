import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../../lib/copy/context";
import { scopeEntries, type ScopeKind } from "../../../lib/scope-copy";

const styles = stylex.create({
  grid: {
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
  },
  card: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "10px 12px",
  },
  name: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 500 },
  count: { color: v5.ink2, fontSize: typeScale.small },
  who: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
});

/** What the viewer can count; `null` means this replica cannot say (Private is yours alone, shares need a connection). */
export type ScopeCardCounts = {
  workspaceDocs: number;
  workspaceProjects: number;
  teams: number;
  privateDrafts: number | null;
  shares: number | null;
};

export type ScopeCardsProps = { workspaceName: string; counts: ScopeCardCounts };

/** "Where things live": the four places a doc or issue can sit, each with the one line on who sees it. */
export function ScopeCards({ workspaceName, counts }: ScopeCardsProps) {
  const { scopes, cards: words } = useUiCopy().directory;
  const entries = scopeEntries(scopes);
  const cards: { kind: ScopeKind; count: string }[] = [
    {
      kind: "ws",
      count: `${words.docs({ count: counts.workspaceDocs })} · ${words.projects({ count: counts.workspaceProjects })}`,
    },
    { kind: "team", count: words.teams({ count: counts.teams }) },
    {
      kind: "private",
      count:
        counts.privateDrafts === null
          ? words.devicesOnly
          : words.drafts({ count: counts.privateDrafts }),
    },
    {
      kind: "grant",
      count:
        counts.shares === null ? words.needsConnection : words.shares({ count: counts.shares }),
    },
  ];
  return (
    <div {...stylex.props(styles.grid)}>
      {cards.map(({ kind, count }) => (
        <div key={kind} data-scope={kind} {...stylex.props(styles.card)}>
          <span {...stylex.props(styles.name)}>{entries[kind].name}</span>
          <span {...stylex.props(styles.count)}>{count}</span>
          <p {...stylex.props(styles.who)}>{entries[kind].whoSees({ workspaceName })}</p>
        </div>
      ))}
    </div>
  );
}
