import { BaseTextAdapter } from "@tanstack/ai/adapters";
import {
  chat,
  EventType,
  type DefaultMessageMetadataByModality,
  type StreamChunk,
  type TextOptions,
} from "@tanstack/ai";
import { commands, events, type AiStreamChunk, type ProviderView } from "@/bindings";
import type { NoteAiRun, NoteAiRunOptions } from "./note-ai-session";

/**
 * The seam between the `@tanstack/ai` adapter and the Rust core. The Rust side owns the HTTP
 * call, the OS keychain and the key: the webview only names a provider and sends a prompt, and
 * receives text chunks. No key and no URL ever cross this seam toward the webview.
 */
export type AiStreamApi = {
  start(requestId: string, providerId: string, prompt: string): Promise<void>;
  cancel(requestId: string): Promise<void>;
  /** Subscribes to every chunk of every request; the adapter filters by request id. */
  listen(handler: (chunk: AiStreamChunk) => void): Promise<() => void>;
};

export function createTauriAiStreamApi(): AiStreamApi {
  return {
    start: async (requestId, providerId, prompt) => {
      await commands.aiStreamStart(requestId, providerId, prompt);
    },
    cancel: async (requestId) => {
      await commands.aiStreamCancel(requestId);
    },
    listen: (handler) => events.aiStreamChunk.listen((entry) => handler(entry.payload)),
  };
}

/** What the member can run a note request with, besides the CLI. */
export type AiProvidersApi = {
  list(): Promise<ProviderView[]>;
};

export function createTauriAiProvidersApi(): AiProvidersApi {
  return { list: () => commands.aiProvidersList() };
}

const textOf = (content: unknown): string | null => (typeof content === "string" ? content : null);

/**
 * A `@tanstack/ai` text adapter whose "network" is the Rust core. `model` carries the provider
 * id: the Rust core resolves it to the provider's own model, base URL and stored key.
 */
export class TauriTextAdapter extends BaseTextAdapter<
  string,
  Record<string, never>,
  readonly ["text"],
  DefaultMessageMetadataByModality,
  readonly []
> {
  readonly name = "rumik-byok";

  constructor(
    private readonly streams: AiStreamApi,
    providerId: string,
    private readonly newRequestId: () => string = () => crypto.randomUUID(),
  ) {
    super({}, providerId);
  }

  async *chatStream(options: TextOptions<Record<string, never>>): AsyncGenerator<StreamChunk> {
    // The model must not write or call anything: a note request is one prompt in, text out.
    if ((options.tools ?? []).length > 0) throw new Error("Tools are not supported.");
    if ((options.systemPrompts ?? []).length > 0) {
      throw new Error("System prompts are not supported; the prompt carries its own rules.");
    }
    if (options.messages.length !== 1 || options.messages[0]?.role !== "user") {
      throw new Error("A note request is exactly one user message.");
    }
    const prompt = textOf(options.messages[0].content);
    if (prompt === null) throw new Error("A note request is plain text.");

    const signal = options.abortController?.signal ?? options.request?.signal;
    const model = this.model;
    const requestId = this.newRequestId();
    const runId = `byok-${requestId}`;
    const threadId = options.threadId ?? runId;
    const messageId = `${runId}-text`;

    // Chunks are consumed in `seq` order; a replayed or late one is dropped.
    const pending = new Map<number, AiStreamChunk>();
    let next = 0;
    let wake: (() => void) | null = null;
    let aborted = signal?.aborted ?? false;
    let startError: string | null = null;
    // The start command can wait on the OS keychain. A cancel that reaches Rust before it has
    // registered the request finds nothing to stop, so a cancel is repeated once start returns.
    let starting: Promise<void> | null = null;
    let startSettled = false;
    const poke = () => {
      const fn = wake;
      wake = null;
      fn?.();
    };
    const onAbort = () => {
      aborted = true;
      poke();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const unlisten = await this.streams.listen((chunk) => {
      if (chunk.requestId !== requestId || chunk.seq < next) return;
      pending.set(chunk.seq, chunk);
      poke();
    });
    let finished = false;
    try {
      if (aborted) return;
      yield {
        type: EventType.RUN_STARTED,
        runId,
        threadId,
        model,
        timestamp: Date.now(),
      } as StreamChunk;
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
        model,
        timestamp: Date.now(),
      } as StreamChunk;

      starting = this.streams.start(requestId, model, prompt);
      starting.then(
        () => {
          startSettled = true;
        },
        (error: unknown) => {
          startSettled = true;
          startError = messageOf(error);
          poke();
        },
      );

      for (;;) {
        if (aborted) return;
        const chunk = pending.get(next);
        if (chunk === undefined) {
          if (startError !== null) {
            finished = true;
            yield runError(startError, model);
            return;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        pending.delete(next);
        next += 1;
        const payload = chunk.payload;
        if (payload.type === "delta") {
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta: payload.text,
            model,
            timestamp: Date.now(),
          } as StreamChunk;
        } else if (payload.type === "done") {
          finished = true;
          yield {
            type: EventType.TEXT_MESSAGE_END,
            messageId,
            model,
            timestamp: Date.now(),
          } as StreamChunk;
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            model,
            timestamp: Date.now(),
            finishReason: "stop",
          } as StreamChunk;
          return;
        } else if (payload.type === "error") {
          finished = true;
          yield runError(payload.message, model);
          return;
        } else {
          // Cancelled from the Rust side (not by this stream): end it as an error the panel shows.
          finished = true;
          yield runError("The request was cancelled.", model);
          return;
        }
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      unlisten();
      // The consumer left (abort or `break`) before the provider finished: drop the connection.
      if (!finished) {
        const cancel = () => void this.streams.cancel(requestId).catch(() => {});
        cancel();
        if (starting !== null && !startSettled) void starting.then(cancel, () => {});
      }
    }
  }

  // The structured-output path of `@tanstack/ai` is not used: Layer 5 validates the answer with
  // its own Zod shapes and codec.
  structuredOutput(): Promise<never> {
    return Promise.reject(new Error("Structured output is not supported."));
  }
}

function messageOf(error: unknown): string {
  if (typeof error === "string" && error !== "") return error;
  if (error instanceof Error && error.message !== "") return error.message;
  return "The AI request failed.";
}

function runError(message: string, model: string): StreamChunk {
  return {
    type: EventType.RUN_ERROR,
    model,
    timestamp: Date.now(),
    message,
    error: { message },
  } as StreamChunk;
}

/**
 * A {@link NoteAiRun} that sends the prompt to a bring-your-own-key provider through the Rust
 * core, streaming. It reports the accumulated text on every delta and returns the full answer;
 * the answer then goes through the same Zod validation and propose, compare, apply flow as the
 * CLI runner. Aborting `options.signal` cancels the request in the Rust core.
 */
export function createByokRun(api: AiStreamApi, providerId: string): NoteAiRun {
  return async (prompt, _task, options?: NoteAiRunOptions) => {
    const abortController = new AbortController();
    const forward = () => abortController.abort();
    if (options?.signal?.aborted) abortController.abort();
    options?.signal?.addEventListener("abort", forward, { once: true });
    try {
      const stream = chat({
        adapter: new TauriTextAdapter(api, providerId),
        messages: [{ role: "user", content: prompt }],
        // `chat()` wants a thread id; a note request is a one-shot thread of its own.
        threadId: crypto.randomUUID(),
        abortController,
      });
      let text = "";
      let failure: string | null = null;
      for await (const chunk of stream) {
        if (chunk.type === EventType.TEXT_MESSAGE_CONTENT) {
          text += chunk.delta;
          options?.onDelta?.(text);
        } else if (chunk.type === EventType.RUN_ERROR) {
          failure = chunk.message;
        }
      }
      if (options?.signal?.aborted) throw new Error("The request was cancelled.");
      if (failure !== null) throw new Error(failure);
      return text;
    } finally {
      options?.signal?.removeEventListener("abort", forward);
    }
  };
}
