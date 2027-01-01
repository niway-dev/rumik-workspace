export type HomeFitCounts = {
  list: number;
  unassigned: number;
  updated: number;
  private: number;
  inbox: number;
  docs: number;
  agents?: number;
  startHere?: number;
  hasData?: boolean;
  sprintStrip?: boolean;
};

export type HomeFitInput = {
  width: number;
  height: number;
  counts: HomeFitCounts;
  rootFontSize?: number;
};

export type HomeFit = {
  layout: "stacked" | "two" | "three";
  stacked: boolean;
  tall: boolean;
  wideRow: boolean;
  scale: number;
  columns: string | null;
  rightColumnWidth: number | null;
  overlayWidth: number | null;
  rowHeight: number;
  note: { tall: boolean; height: number; boxHeight: number };
  list: { shown: number; more: number };
  startHere: { shown: number };
  unassigned: { shown: number };
  updated: { shown: number };
  agents: { shown: number };
  inbox: { shown: number };
  private: { shown: number };
  docs: { shown: number };
  used: { left: number; middle: number; right: number };
  sizes: {
    header: number;
    tabsBar: number;
    sectionHeader: number;
    inboxRow: number;
    privateRow: number;
    docRow: number;
    sprintStrip: number;
    startRow: number;
    emptyLine: number;
    listPadding: number;
  };
};

const DESIGN = {
  rowShort: 32,
  rowTall: 36,
  header: 44,
  tabsBar: 40,
  sectionHeader: 36,
  inboxRow: 46,
  privateRow: 32,
  docRow: 32,
  sprintStrip: 44,
  startRow: 60,
  emptyLine: 36,
  listPadding: 9,
  noteSmall: 56,
  noteSmallBox: 36,
  noteTall: 152,
  noteTallBox: 132,
  updatedExtra: 4,
  stackedRowCap: 5,
  docsCap: 4,
  agentsVisible: 2,
  minWidth: 800,
  minHeight: 460,
  threeWidth: 1240,
  tallHeight: 676,
  wideRowWidth: 1100,
  rightNarrow: 280,
  rightMid: 316,
  rightWide: 420,
} as const;

function fitStacked(counts: HomeFitCounts, scale: number): HomeFit {
  const rowCap = DESIGN.stackedRowCap;
  const listShown = Math.min(Math.max(0, counts.list), rowCap);
  const listMore = counts.list > listShown ? counts.list - listShown : 0;
  const docsShown = Math.min(Math.max(0, counts.docs), DESIGN.docsCap);
  const startShown = Math.min(Math.max(0, counts.startHere ?? 0), rowCap);
  const inboxShown = Math.min(Math.max(0, counts.inbox), rowCap);
  const agentsShown = Math.min(Math.max(0, counts.agents ?? 0), rowCap);
  const privateShown = Math.min(Math.max(0, counts.private), rowCap);
  const unassignedShown = Math.min(Math.max(0, counts.unassigned), rowCap);
  const updatedShown = Math.min(Math.max(0, counts.updated), rowCap);
  return {
    layout: "stacked",
    stacked: true,
    tall: false,
    wideRow: false,
    scale,
    columns: null,
    rightColumnWidth: null,
    overlayWidth: null,
    rowHeight: DESIGN.rowShort * scale,
    note: {
      tall: false,
      height: DESIGN.noteSmall * scale,
      boxHeight: DESIGN.noteSmallBox * scale,
    },
    list: { shown: listShown, more: listMore },
    startHere: { shown: startShown },
    unassigned: { shown: unassignedShown },
    updated: { shown: updatedShown },
    agents: { shown: agentsShown },
    inbox: { shown: inboxShown },
    private: { shown: privateShown },
    docs: { shown: docsShown },
    used: { left: 0, middle: 0, right: 0 },
    sizes: scaleSizes(scale),
  };
}

function scaleSizes(scale: number): HomeFit["sizes"] {
  return {
    header: DESIGN.header * scale,
    tabsBar: DESIGN.tabsBar * scale,
    sectionHeader: DESIGN.sectionHeader * scale,
    inboxRow: DESIGN.inboxRow * scale,
    privateRow: DESIGN.privateRow * scale,
    docRow: DESIGN.docRow * scale,
    sprintStrip: DESIGN.sprintStrip * scale,
    startRow: DESIGN.startRow * scale,
    emptyLine: DESIGN.emptyLine * scale,
    listPadding: DESIGN.listPadding * scale,
  };
}

export function fitOwnList(listLength: number, k: number): { shown: number; more: number } {
  const safeK = Math.max(0, Math.floor(k));
  if (listLength <= safeK) return { shown: listLength, more: 0 };
  const shown = Math.max(0, safeK - 1);
  return { shown, more: listLength - shown };
}

export function fitHome(input: HomeFitInput): HomeFit {
  const rootFontSize =
    input.rootFontSize !== undefined && input.rootFontSize > 0 ? input.rootFontSize : 16;
  const scale = rootFontSize / 16;
  const width = Math.max(0, input.width) / scale;
  const height = Math.max(0, input.height) / scale;
  const counts: HomeFitCounts = {
    ...input.counts,
    list: Math.max(0, input.counts.list),
    unassigned: Math.max(0, input.counts.unassigned),
    updated: Math.max(0, input.counts.updated),
    private: Math.max(0, input.counts.private),
    inbox: Math.max(0, input.counts.inbox),
    docs: Math.max(0, input.counts.docs),
  };

  if (width < DESIGN.minWidth || height < DESIGN.minHeight) return fitStacked(counts, scale);

  const startHereCount = Math.max(0, counts.startHere ?? 0);
  const agentsCount = Math.max(0, counts.agents ?? 0);
  const hasData =
    counts.hasData ??
    (startHereCount === 0 &&
      counts.list + counts.unassigned + counts.updated + counts.inbox + agentsCount > 0);
  const three = width >= DESIGN.threeWidth && hasData;
  const tall = height >= DESIGN.tallHeight;
  const wideRow = width >= DESIGN.wideRowWidth;
  const rowHeight = tall ? DESIGN.rowTall : DESIGN.rowShort;
  const noteTall = width >= DESIGN.threeWidth && tall;
  const noteHeight = noteTall ? DESIGN.noteTall : DESIGN.noteSmall;
  const noteBoxHeight = noteTall ? DESIGN.noteTallBox : DESIGN.noteSmallBox;
  const segmentHeader = DESIGN.sectionHeader;

  const startHereBlock = startHereCount > 0;
  let leftUsed = 0;
  let listShown = 0;
  let listMore = 0;
  let unassignedShown = 0;
  let updatedShown = 0;
  let startShown = 0;
  if (startHereBlock) {
    startShown = Math.min(startHereCount, DESIGN.stackedRowCap);
    leftUsed = DESIGN.tabsBar + (startShown > 0 ? startShown * DESIGN.startRow : DESIGN.emptyLine);
  } else {
    const showSprint = counts.sprintStrip ?? true;
    const sprintCost = showSprint ? DESIGN.sprintStrip : 0;
    let left = height - DESIGN.tabsBar - sprintCost - DESIGN.listPadding;
    const k = Math.max(0, Math.floor(left / rowHeight));
    const fitted = fitOwnList(counts.list, k);
    listShown = fitted.shown;
    listMore = fitted.more;
    const listRows = counts.list > 0 ? listShown + (listMore > 0 ? 1 : 0) : 0;
    const listCost = counts.list > 0 ? listRows * rowHeight : DESIGN.emptyLine;
    left -= listCost;
    const fitSection = (count: number, extra: number): number => {
      if (count <= 0) return 0;
      const minRows = Math.min(2, count);
      const rows = Math.floor((left - segmentHeader - extra) / rowHeight);
      if (rows < minRows) return 0;
      const n = Math.min(count, rows);
      left -= segmentHeader + extra + n * rowHeight;
      return n;
    };
    unassignedShown = fitSection(counts.unassigned, 0);
    updatedShown = fitSection(counts.updated, DESIGN.updatedExtra);
    leftUsed =
      DESIGN.tabsBar +
      DESIGN.listPadding +
      listCost +
      (unassignedShown > 0 ? segmentHeader + unassignedShown * rowHeight : 0) +
      (updatedShown > 0 ? DESIGN.updatedExtra + segmentHeader + updatedShown * rowHeight : 0) +
      sprintCost;
  }

  const agentsShown = Math.min(agentsCount, DESIGN.agentsVisible);
  const agentsExtra = agentsShown > 0 ? 6 + segmentHeader + agentsShown * DESIGN.inboxRow : 0;
  const privateEmpty = DESIGN.emptyLine;
  const privateHeader = DESIGN.tabsBar + DESIGN.listPadding;
  const privateMin =
    privateHeader + Math.max(privateEmpty, Math.min(counts.private, 3) * DESIGN.privateRow);
  const roomAboveNote = height - noteHeight;
  let inboxShown = 0;
  let privateShown = 0;
  let docsShown = 0;

  if (three) {
    const inboxCap = height - DESIGN.tabsBar - agentsExtra;
    inboxShown = Math.max(0, Math.min(counts.inbox, Math.floor(inboxCap / DESIGN.inboxRow)));
    const privateRoom = roomAboveNote - privateHeader;
    privateShown = Math.max(
      0,
      Math.min(counts.private, Math.floor(privateRoom / DESIGN.privateRow)),
    );
    const privateUsed = counts.private > 0 ? privateShown * DESIGN.privateRow : privateEmpty;
    const docsCap = Math.min(
      DESIGN.docsCap,
      Math.floor((privateRoom - privateUsed - segmentHeader) / DESIGN.docRow),
    );
    const docsNeed = Math.min(2, counts.docs);
    docsShown = docsCap >= docsNeed ? Math.min(counts.docs, Math.max(0, docsCap)) : 0;
  } else {
    const inboxCap = roomAboveNote - privateMin - DESIGN.tabsBar - agentsExtra;
    inboxShown = Math.max(0, Math.min(counts.inbox, Math.floor(inboxCap / DESIGN.inboxRow)));
    const privateRoom =
      roomAboveNote - (DESIGN.tabsBar + inboxShown * DESIGN.inboxRow + agentsExtra) - privateHeader;
    privateShown = Math.max(
      0,
      Math.min(counts.private, Math.floor(privateRoom / DESIGN.privateRow)),
    );
    const privateUsed = counts.private > 0 ? privateShown * DESIGN.privateRow : privateEmpty;
    const docsCap = Math.min(
      DESIGN.docsCap,
      Math.floor((privateRoom - privateUsed - segmentHeader) / DESIGN.docRow),
    );
    const docsNeed = Math.min(2, counts.docs);
    docsShown = docsCap >= docsNeed ? Math.min(counts.docs, Math.max(0, docsCap)) : 0;
  }

  const privateUsed = counts.private > 0 ? privateShown * DESIGN.privateRow : privateEmpty;
  const docsUsed = docsShown > 0 ? segmentHeader + docsShown * DESIGN.docRow : 0;
  const inboxUsed = DESIGN.tabsBar + inboxShown * DESIGN.inboxRow + agentsExtra;
  const rightUsed = three
    ? noteHeight + privateHeader + privateUsed + docsUsed
    : noteHeight + inboxUsed + privateHeader + privateUsed + docsUsed;
  const middleUsed = three ? inboxUsed : 0;

  const rightWidthDesign =
    width < 880
      ? DESIGN.rightNarrow
      : width >= DESIGN.threeWidth
        ? DESIGN.rightWide
        : DESIGN.rightMid;
  const overlayWidthDesign = three
    ? 520
    : width < 880
      ? 360
      : width >= DESIGN.threeWidth
        ? 520
        : 400;

  return {
    layout: three ? "three" : "two",
    stacked: false,
    tall,
    wideRow,
    scale,
    columns: three
      ? "minmax(0, 1.55fr) minmax(0, 1fr) minmax(0, 1fr)"
      : `minmax(0, 1fr) ${Math.round(rightWidthDesign * scale)}px`,
    rightColumnWidth: three ? null : rightWidthDesign * scale,
    overlayWidth: overlayWidthDesign * scale,
    rowHeight: rowHeight * scale,
    note: {
      tall: noteTall,
      height: noteHeight * scale,
      boxHeight: noteBoxHeight * scale,
    },
    list: { shown: listShown, more: listMore },
    startHere: { shown: startShown },
    unassigned: { shown: unassignedShown },
    updated: { shown: updatedShown },
    agents: { shown: agentsShown },
    inbox: { shown: inboxShown },
    private: { shown: privateShown },
    docs: { shown: docsShown },
    used: {
      left: leftUsed * scale,
      middle: middleUsed * scale,
      right: rightUsed * scale,
    },
    sizes: scaleSizes(scale),
  };
}
