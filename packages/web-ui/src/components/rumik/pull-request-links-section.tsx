import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Chip } from "./chip";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    minWidth: 0,
  },
  number: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.mono, flexShrink: 0 },
  link: {
    color: v5.ink,
    flex: "1 1 160px",
    fontSize: typeScale.ui,
    minWidth: 0,
    overflow: "hidden",
    textDecoration: "none",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    ":hover": { textDecoration: "underline" },
  },
  plainTitle: {
    color: v5.ink,
    flex: "1 1 160px",
    fontSize: typeScale.ui,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  repo: { color: v5.ink3, fontSize: typeScale.small, flexBasis: "100%", margin: 0 },
  empty: { color: v5.ink3, fontSize: typeScale.label, margin: 0 },
  note: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
});

export type PullRequestState = "draft" | "open" | "merged" | "closed";
export type PullRequestReviewState = "none" | "requested" | "changes_requested" | "approved";

/** One pull request linked to an issue, as `github:listIssuePullRequests` returns it. */
export type PullRequestLinkItem = {
  id: string;
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  state: PullRequestState;
  reviewState: PullRequestReviewState;
  /** `false` for a fork pull request by someone outside the issue's team. */
  trusted: boolean;
};

export type PullRequestLinksLabels = {
  title: string;
  empty: string;
  /** Shown instead of the list while the device cannot reach the server. */
  offline: string;
  external: string;
  state: Record<PullRequestState, string>;
  review: Record<Exclude<PullRequestReviewState, "none">, string>;
};

/** Every label is optional, also the entries of `state` and `review`. */
export type PullRequestLinksLabelOverrides = Partial<
  Omit<PullRequestLinksLabels, "state" | "review">
> & {
  state?: Partial<PullRequestLinksLabels["state"]>;
  review?: Partial<PullRequestLinksLabels["review"]>;
};

const DEFAULT_LABELS: PullRequestLinksLabels = {
  title: "Pull requests",
  empty: "No linked pull requests.",
  offline: "Pull requests need a connection.",
  external: "External fork",
  state: { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" },
  review: {
    requested: "Review requested",
    changes_requested: "Changes requested",
    approved: "Approved",
  },
};

/**
 * A pull request link comes from GitHub's payload, so only a plain `https://github.com/...` URL
 * becomes an anchor: anything else (a `javascript:` URL, credentials in the authority, another
 * host) renders the title as text.
 */
export function isSafePullRequestUrl(url: string | undefined): boolean {
  if (url === undefined || url.length > 2048) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "github.com" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

const STATE_DOT: Record<PullRequestState, string> = {
  draft: v5.ink3,
  open: v5.prOpen,
  merged: v5.review,
  closed: v5.ink3,
};

export type PullRequestLinksSectionProps = {
  /** `undefined` while the list loads: the section then renders nothing. */
  links: PullRequestLinkItem[] | undefined;
  /** The device is offline: show the reason instead of a list that may be stale. */
  offline?: boolean;
  /** Hide the section when there is nothing to show (both peeks do; offline they keep the heading and the reason). */
  hideWhenEmpty?: boolean;
  labels?: PullRequestLinksLabelOverrides;
};

/**
 * The pull requests linked to an issue: `#number`, the title as a link, a state pill, a review pill
 * and an "External fork" badge for an untrusted fork. Read-only, shared by the web and the desktop
 * issue peeks. Rumik never writes to GitHub, so there is nothing to act on here.
 */
export function PullRequestLinksSection({
  links,
  offline = false,
  hideWhenEmpty = false,
  labels,
}: PullRequestLinksSectionProps) {
  const text = {
    ...DEFAULT_LABELS,
    ...labels,
    state: { ...DEFAULT_LABELS.state, ...labels?.state },
    review: { ...DEFAULT_LABELS.review, ...labels?.review },
  };
  if (offline && (links === undefined || links.length === 0)) {
    return (
      <section aria-label={text.title} {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.title)}>{text.title}</h2>
        <p {...stylex.props(styles.note)}>{text.offline}</p>
      </section>
    );
  }
  if (links === undefined) return null;
  if (links.length === 0 && hideWhenEmpty) return null;
  return (
    <section aria-label={text.title} {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>{text.title}</h2>
      {links.length === 0 ? (
        <p {...stylex.props(styles.empty)}>{text.empty}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {links.map((link) => (
            <li key={link.id} {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.number)}>#{link.number}</span>
              {isSafePullRequestUrl(link.url) ? (
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  {...stylex.props(styles.link)}
                >
                  {link.title}
                </a>
              ) : (
                <span {...stylex.props(styles.plainTitle)}>{link.title}</span>
              )}
              <Chip dotColor={STATE_DOT[link.state]}>{text.state[link.state]}</Chip>
              {link.reviewState === "none" ? null : <Chip>{text.review[link.reviewState]}</Chip>}
              {link.trusted ? null : <Chip>{text.external}</Chip>}
              <p {...stylex.props(styles.repo)}>{link.repoFullName}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
