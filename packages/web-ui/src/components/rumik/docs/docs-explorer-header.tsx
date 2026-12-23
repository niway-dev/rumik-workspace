import * as stylex from "@stylexjs/stylex";
import { FilePlus, FileUp, FolderPlus, MoreHorizontal, Plus } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { DocsSort } from "@rumik/domain/docs";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";

const styles = stylex.create({
  header: {
    alignItems: "center",
    display: "flex",
    flex: "0 0 auto",
    gap: "6px",
    minHeight: "28px",
    paddingLeft: "8px",
  },
  heading: { display: "flex", flex: "0 0 auto", margin: 0 },
  title: { color: v5.ink, fontSize: "15px", fontWeight: 600, letterSpacing: "-0.01em" },
  home: {
    backgroundColor: "transparent",
    borderRadius: "6px",
    borderStyle: "none",
    cursor: "pointer",
    fontFamily: "inherit",
    padding: 0,
  },
  detail: {
    color: v5.ink3,
    flex: "1 1 0",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  spacer: { flex: "1 1 0" },
  options: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flex: "0 0 auto",
    height: "26px",
    justifyContent: "center",
    padding: 0,
    width: "26px",
  },
  new: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: "0 0 auto",
    fontFamily: "inherit",
    fontSize: "12.5px",
    gap: "5px",
    height: "28px",
    paddingBlock: 0,
    paddingInline: "10px",
  },
  menu: { width: "232px" },
  hint: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    marginInlineStart: "auto",
    overflow: "hidden",
    paddingInlineStart: "8px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

export type DocsExplorerHeaderProps = {
  title: string;
  /** Quiet text beside the title (the scope and the doc count). */
  detail?: string;
  /** `Docs` as a button to the Docs home (no doc selected). Without it the title is plain text. */
  onGoHome?(): void;
  sort: DocsSort;
  onSortChange(value: DocsSort): void;
  compact: boolean;
  canCompact: boolean;
  onCompactChange(value: boolean): void;
  /** Where `New → Doc` files, in words; absent while the host does not know yet (Doc is off). */
  docHint?: string;
  onNewDoc(): void;
  /** Absent while there is no scope to file a folder in. */
  onNewFolder?(): void;
  onImport?(): void;
};

/** The explorer's one header row: `Docs`, the sort and view options, and the New menu. */
export function DocsExplorerHeader({
  title,
  detail,
  onGoHome,
  sort,
  onSortChange,
  compact,
  canCompact,
  onCompactChange,
  docHint,
  onNewDoc,
  onNewFolder,
  onImport,
}: DocsExplorerHeaderProps) {
  return (
    <div {...stylex.props(styles.header)}>
      <h2 {...stylex.props(styles.heading)}>
        {onGoHome === undefined ? (
          <span {...stylex.props(styles.title)}>{title}</span>
        ) : (
          <button type="button" {...stylex.props(styles.home, styles.title)} onClick={onGoHome}>
            {title}
          </button>
        )}
      </h2>
      {detail === undefined ? (
        <span {...stylex.props(styles.spacer)} />
      ) : (
        <span {...stylex.props(styles.detail)}>{detail}</span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Sort and view options"
          title="Sort by updated or name"
          {...stylex.props(styles.options)}
        >
          <MoreHorizontal size={14} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            aria-label="Sort by"
            value={sort}
            onValueChange={(value) => onSortChange(value as DocsSort)}
          >
            <DropdownMenuRadioItem value="updated">Last edited</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {canCompact ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={compact}
                onCheckedChange={(checked) => onCompactChange(checked)}
              >
                Join single-folder paths
              </DropdownMenuCheckboxItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger {...stylex.props(styles.new)}>
          <Plus size={13} aria-hidden />
          New
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
          <DropdownMenuItem disabled={docHint === undefined} onClick={onNewDoc}>
            <FilePlus size={14} aria-hidden />
            Doc{" "}
            {docHint === undefined ? null : <span {...stylex.props(styles.hint)}>{docHint}</span>}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={onNewFolder === undefined} onClick={onNewFolder}>
            <FolderPlus size={14} aria-hidden />
            Folder
          </DropdownMenuItem>
          {onImport === undefined ? null : (
            <DropdownMenuItem onClick={onImport}>
              <FileUp size={14} aria-hidden />
              Import Markdown…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
