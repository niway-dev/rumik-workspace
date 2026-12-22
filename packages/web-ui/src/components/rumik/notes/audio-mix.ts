// The stereo channel mixer and the waveform math of saved recordings, shared by the recording
// block and the desktop's note audio player.
import { useCallback, useEffect, useRef, type RefObject } from "react";

/** The largest value a stored peak takes (`0..=127`, one per 20 ms). */
export const PEAK_MAX = 127;
/** Bars drawn at most: a long recording is reduced to this many buckets. */
export const MAX_BARS = 600;

/** Reduces peaks to at most `maxBars` heights in `0..=1`, taking the maximum of each bucket. */
export function bucketPeaks(peaks: readonly number[], maxBars: number = MAX_BARS): number[] {
  const bars = Math.min(peaks.length, maxBars);
  const heights: number[] = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const from = Math.floor((bar * peaks.length) / bars);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * peaks.length) / bars));
    let max = 0;
    for (let index = from; index < to; index += 1) max = Math.max(max, peaks[index] ?? 0);
    heights.push(Math.min(1, Math.max(0, max / PEAK_MAX)));
  }
  return heights;
}

/** Which channel routing a stereo meeting player asks for. */
export type ChannelMix = "both" | "me" | "them";

/** The compact stereo channel control's order and labels. */
export const CHANNEL_MIXES: readonly ChannelMix[] = ["both", "me", "them"];

/**
 * The Web Audio graph a stereo part routes through. `Me` is the left channel and `Them` the right
 * channel. `leftTo` and `rightTo` name the merger inputs each channel feeds; a channel with an
 * empty list is disconnected and muted. Soloing sends the chosen channel to both ears.
 */
export type ChannelRouting = {
  leftGain: number;
  rightGain: number;
  leftTo: readonly number[];
  rightTo: readonly number[];
};

export function channelRouting(mix: ChannelMix): ChannelRouting {
  switch (mix) {
    case "me":
      return { leftGain: 1, rightGain: 0, leftTo: [0, 1], rightTo: [] };
    case "them":
      return { leftGain: 0, rightGain: 1, leftTo: [], rightTo: [0, 1] };
    case "both":
      return { leftGain: 1, rightGain: 1, leftTo: [0], rightTo: [1] };
  }
}

/** True when this webview exposes the Web Audio API the stereo control needs. */
export function hasAudioContext(): boolean {
  return typeof globalThis.AudioContext === "function";
}

type ChannelGraph = {
  context: AudioContext;
  source: MediaElementAudioSourceNode;
  splitter: ChannelSplitterNode;
  left: GainNode;
  right: GainNode;
  merger: ChannelMergerNode;
};

/**
 * Routes a stereo `<audio>` element through Web Audio for `mix`. Returns the resume call a user
 * gesture makes (a context starts suspended). With `enabled` false nothing is built and the plain
 * element plays both channels.
 */
export function useChannelMix(
  audioRef: RefObject<HTMLAudioElement | null>,
  enabled: boolean,
  mix: ChannelMix,
): () => void {
  const graphRef = useRef<ChannelGraph | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const audio = audioRef.current;
    if (audio === null) return;
    let graph = graphRef.current;
    if (graph === null) {
      const Ctor = globalThis.AudioContext;
      if (typeof Ctor !== "function") return;
      try {
        const context = new Ctor();
        const source = context.createMediaElementSource(audio);
        const splitter = context.createChannelSplitter(2);
        const left = context.createGain();
        const right = context.createGain();
        const merger = context.createChannelMerger(2);
        graph = { context, source, splitter, left, right, merger };
        graphRef.current = graph;
      } catch {
        // Web Audio refused the graph: keep the plain player, never break playback.
        return;
      }
    }
    const { source, splitter, left, right, merger } = graph;
    try {
      source.disconnect();
      splitter.disconnect();
      left.disconnect();
      right.disconnect();
      merger.disconnect();
    } catch {
      // A partially built graph can still be re-wired below.
    }
    source.connect(splitter);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    const routing = channelRouting(mix);
    left.gain.value = routing.leftGain;
    right.gain.value = routing.rightGain;
    for (const output of routing.leftTo) left.connect(merger, 0, output);
    for (const output of routing.rightTo) right.connect(merger, 0, output);
    merger.connect(graph.context.destination);
    if (graph.context.state === "suspended") {
      void graph.context.resume?.().catch?.(() => {});
    }
  }, [audioRef, enabled, mix]);

  useEffect(
    () => () => {
      const graph = graphRef.current;
      if (graph === null) return;
      try {
        graph.source.disconnect();
        graph.splitter.disconnect();
        graph.left.disconnect();
        graph.right.disconnect();
        graph.merger.disconnect();
      } catch {
        // Already disconnected.
      }
      // React StrictMode remounts effects: close only if this graph is still the active one.
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        if (graphRef.current !== graph) return;
        graphRef.current = null;
        void graph.context.close?.().catch?.(() => {});
      }, 0);
    },
    [],
  );

  return useCallback(() => {
    const graph = graphRef.current;
    if (graph?.context.state === "suspended") {
      void graph.context.resume?.().catch?.(() => {});
    }
  }, []);
}
