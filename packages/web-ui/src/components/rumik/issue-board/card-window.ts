import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

// See "The board builds only the cards near the screen" in docs/features/issues.md
const BUILD_ALL_UP_TO = 30;
const MARGIN_PX = 800;
const STEP_CARDS = 4;
const USUAL_HEIGHT = 106;

const ALL = null;

const cardsIn = (scroller: HTMLElement) =>
  scroller.querySelectorAll<HTMLElement>("[data-board-card]");

/** The index of the first card, in order from top to bottom, that `reached` accepts. */
export function firstCard(count: number, reached: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reached(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

export class CardWindow {
  private near: ReadonlySet<string> | typeof ALL;
  private heights = new Map<string, number>();
  private listeners = new Set<() => void>();

  constructor(count: number) {
    this.near = count > BUILD_ALL_UP_TO ? new Set() : ALL;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  isNear = (id: string): boolean => this.near === ALL || this.near.has(id);

  heightOf = (id: string): number => this.heights.get(id) ?? USUAL_HEIGHT;

  /** Works out which cards are near the visible part of `scroller`, from the boxes on the page. */
  measure(scroller: HTMLElement): void {
    const cards = cardsIn(scroller);
    const { overflowY } = getComputedStyle(scroller);
    if (cards.length <= BUILD_ALL_UP_TO || (overflowY !== "auto" && overflowY !== "scroll")) {
      this.show(ALL);
      return;
    }
    const view = scroller.getBoundingClientRect();
    if (view.height === 0) return;
    const box = (index: number) => cards[index]!.getBoundingClientRect();
    const first = firstCard(cards.length, (index) => box(index).bottom > view.top - MARGIN_PX);
    const end = firstCard(cards.length, (index) => box(index).top > view.bottom + MARGIN_PX);
    const from = Math.floor(first / STEP_CARDS) * STEP_CARDS;
    const to = Math.min(Math.ceil(end / STEP_CARDS) * STEP_CARDS, cards.length);
    const next = new Set<string>();
    for (let index = from; index < to; index++) next.add(cards[index]!.dataset.boardCard!);
    for (const card of cards) {
      const id = card.dataset.boardCard!;
      if (this.isNear(id) && !next.has(id))
        this.heights.set(id, card.getBoundingClientRect().height);
    }
    this.show(next);
  }

  /** `measure` for a scroll: the cards are there in the same frame and what is on screen stays put. */
  follow(scroller: HTMLElement): void {
    // Ask the page again after the cards change: one that gets its menu is a new element.
    const topOf = (index: number) => cardsIn(scroller)[index]?.getBoundingClientRect().top ?? 0;
    const cards = cardsIn(scroller);
    const { top } = scroller.getBoundingClientRect();
    const onTop = firstCard(
      cards.length,
      (index) => cards[index]!.getBoundingClientRect().bottom > top,
    );
    const before = topOf(onTop);
    const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 1;
    flushSync(() => this.measure(scroller));
    if (atEnd) {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const moved = topOf(onTop) - before;
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
  }

  private show(next: ReadonlySet<string> | typeof ALL): void {
    const now = this.near;
    const same =
      now === next ||
      (now !== ALL &&
        next !== ALL &&
        now.size === next.size &&
        [...next].every((id) => now.has(id)));
    if (same) return;
    this.near = next;
    for (const listener of this.listeners) listener();
  }
}

/** The window of one column's cards; `scroller` is `null` while the column is a strip. */
export function useCardWindow(
  count: number,
  strip: boolean,
  scroller: RefObject<HTMLElement | null>,
): CardWindow {
  const [cards] = useState(() => new CardWindow(count));

  // Keep this on every commit: docs/features/issues.md
  useLayoutEffect(() => {
    if (scroller.current !== null) cards.measure(scroller.current);
  });

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const onScroll = () => cards.follow(element);
    element.addEventListener("scroll", onScroll, { passive: true });
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => cards.measure(element));
    resized?.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      resized?.disconnect();
    };
  }, [cards, strip, scroller]);

  return cards;
}

const everyCard = new CardWindow(0);

export const CardWindowContext = createContext<CardWindow>(everyCard);

/** The height to keep for a card that is far from the screen, or `null` when it is built. */
export function useFarHeight(id: string, keep: boolean): number | null {
  const cards = useContext(CardWindowContext);
  const near = () => cards.isNear(id);
  const isNear = useSyncExternalStore(cards.subscribe, near, near);
  return isNear || keep ? null : cards.heightOf(id);
}
