import { useEffect, useRef, useState } from "react";
import {
  CHECKLIST_ITEMS,
  checklistView,
  type ChecklistItemId,
  type ChecklistView,
  type GettingStarted,
  type GettingStartedPatch,
} from "@rumik/domain/onboarding";
import { lessonShortcuts, shortcutKeysLabel } from "@rumik/domain/shortcuts";

import { useUiCopy, type UiCopy } from "../../lib/copy/context";
import type { AppId } from "../../lib/navigation/areas";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  GettingStartedCard,
  GettingStartedChip,
  GettingStartedHidden,
  type GettingStartedRow,
} from "./getting-started";
import { onboardingShortcuts, type OnboardingShortcutId } from "./onboarding/flow-model";
import { KeysPractice } from "./onboarding/step-forms";

/** What live data already shows as done, by item; the card keeps it done from then on. */
export type GettingStartedDerived = Partial<Record<ChecklistItemId, boolean>>;

/** The items the app opens somewhere; the keys are practiced in the card itself. */
export type GettingStartedPlace = Exclude<ChecklistItemId, "keys">;

type Update = (patch: GettingStartedPatch) => Promise<void>;

export type GettingStartedPanelProps = {
  app: AppId;
  progress: GettingStarted;
  derived: GettingStartedDerived;
  update: Update;
  onOpen: (place: GettingStartedPlace) => void;
  onFailed: (error: unknown) => void;
};

type Copy = UiCopy["gettingStarted"];

function keysNote(copy: Copy, app: AppId): string {
  const [first = "", second = "", third = "", fourth = ""] = lessonShortcuts(app, "mac").map(
    ({ shortcutId }) =>
      shortcutKeysLabel(shortcutId, app, "mac", { sequenceSeparator: copy.then }) ?? "",
  );
  return copy.items.keys.note({ first, second, third, fourth });
}

type Words = Pick<GettingStartedRow, "label" | "note" | "where" | "cta">;

function wordsOf(copy: Copy, app: AppId): Record<ChecklistItemId, Words> {
  const { items } = copy;
  return {
    ...items,
    keys: { ...items.keys, note: keysNote(copy, app) },
    issue: {
      ...items.issue,
      note: items.issue.note({ key: shortcutKeysLabel("createIssue", app, "mac") ?? "" }),
    },
  };
}

function headline(copy: Copy, view: ChecklistView): string {
  const count = view.total - view.doneCount;
  if (count === 0) return copy.allDone;
  const skipped = view.rows.some((row) => row.skipped && !row.done);
  return skipped ? copy.leftWithSkipped({ count }) : copy.left({ count });
}

function stonesOf(view: ChecklistView) {
  return CHECKLIST_ITEMS.map((id) => {
    const row = view.rows.find((candidate) => candidate.id === id);
    return { done: row?.done ?? false, skipped: row?.skipped ?? false };
  });
}

/** Stores each newly derived set once, with one retry, so a refused write cannot loop. */
export function useGettingStartedLatch(view: ChecklistView | null, update: Update) {
  const key = view?.toLatch.join(",") ?? "";
  const sent = useRef("");
  const retries = useRef(0);
  useEffect(() => {
    if (key === "" || sent.current === key) return;
    sent.current = key;
    update({ done: key.split(",") as ChecklistItemId[] }).catch(() => {
      if (retries.current < 1) {
        retries.current += 1;
        sent.current = "";
      }
    });
  }, [key, update]);
}

/**
 * The Getting started card on Home, its hidden line and the Practice dialog, for both apps. The
 * app passes the member's progress, what live data shows as done, and where each item opens. See
 * the decisions in `docs/features/workspace-and-teams.md`.
 */
export function GettingStartedPanel({
  app,
  progress,
  derived,
  update,
  onOpen,
  onFailed,
}: GettingStartedPanelProps) {
  const copy = useUiCopy().gettingStarted;
  const view = checklistView(progress, derived);
  useGettingStartedLatch(view, update);
  const [practicing, setPracticing] = useState(false);

  if (progress.hidden && view.complete) return null;

  const setHidden = (hidden: boolean) => void update({ hidden }).catch(onFailed);

  if (progress.hidden) {
    return (
      <GettingStartedHidden
        text={copy.hidden}
        action={copy.showAgain}
        onShow={() => setHidden(false)}
      />
    );
  }

  const words = wordsOf(copy, app);
  return (
    <>
      <GettingStartedCard
        copy={{
          title: copy.title,
          headline: headline(copy, view),
          skippedBadge: copy.skippedBadge,
          hide: copy.hide,
          markLabel: copy.mark({ done: view.doneCount, total: view.total }),
        }}
        rows={view.rows.map((row) => ({ ...row, ...words[row.id] }))}
        stones={stonesOf(view)}
        doneCount={view.doneCount}
        total={view.total}
        onOpen={(id) => {
          const item = id as ChecklistItemId;
          if (item === "keys") setPracticing(true);
          else onOpen(item);
        }}
        onHide={() => setHidden(true)}
      />
      {practicing ? (
        <PracticeDialog
          app={app}
          done={progress.done.includes("keys")}
          onLearned={() => void update({ done: ["keys"] }).catch(onFailed)}
          onClose={() => setPracticing(false)}
        />
      ) : null}
    </>
  );
}

function PracticeDialog({
  app,
  done,
  onLearned,
  onClose,
}: {
  app: AppId;
  done: boolean;
  onLearned: () => void;
  onClose: () => void;
}) {
  const copy = useUiCopy().gettingStarted;
  const lesson = onboardingShortcuts(app);
  const [learned, setLearned] = useState<OnboardingShortcutId[]>(() =>
    done ? lesson.map((shortcut) => shortcut.id) : [],
  );
  const finished = learned.length === lesson.length;
  const onShortcut = (id: OnboardingShortcutId) => {
    if (learned.includes(id)) return;
    const next = [...learned, id];
    setLearned(next);
    if (next.length === lesson.length && !done) onLearned();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.items.keys.label}</DialogTitle>
          <DialogDescription>{copy.practice.description}</DialogDescription>
        </DialogHeader>
        <KeysPractice app={app} learned={learned} onShortcut={onShortcut} />
        <DialogFooter>
          <Button variant={finished ? "default" : "outline"} onClick={onClose}>
            {finished ? copy.practice.done : copy.practice.later}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The sidebar chip: shown while the card is hidden and the stored list has items left. */
export function GettingStartedReminder({
  progress,
  update,
  onShow,
  onFailed,
}: Pick<GettingStartedPanelProps, "progress" | "update" | "onFailed"> & { onShow: () => void }) {
  const copy = useUiCopy().gettingStarted;
  const view = checklistView(progress);
  if (!progress.hidden || view.complete) return null;
  return (
    <GettingStartedChip
      title={copy.title}
      action={copy.showOnHome}
      stones={stonesOf(view)}
      doneCount={view.doneCount}
      total={view.total}
      onShow={() => void update({ hidden: false }).then(onShow).catch(onFailed)}
    />
  );
}
