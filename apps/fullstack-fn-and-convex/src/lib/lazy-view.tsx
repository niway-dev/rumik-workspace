// docs/features/web-ui-and-tokens.md
import { useEffect, useRef, useSyncExternalStore, type ComponentType } from "react";
import { toast } from "sonner";

export const LOAD_FAILED_TITLE = "Could not load part of Rumik";

function reportLoadFailure(): void {
  const online = window.navigator.onLine;
  toast.error(LOAD_FAILED_TITLE, {
    id: "rumik-load-failed",
    description: online
      ? "Try again. If it keeps failing, reload the page."
      : "You are offline. Try again when your connection is back.",
    action: online ? { label: "Reload", onClick: () => window.location.reload() } : undefined,
  });
}

export type LazyViewProps = { needed?: boolean; onLoadError?: () => void };

export function lazyView<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | null = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const preload = (): Promise<void> => {
    pending ??= load().then(
      (component) => {
        loaded = component;
        for (const listener of listeners) listener();
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    );
    return pending;
  };

  function View({ needed = true, onLoadError, ...props }: Props & LazyViewProps) {
    const Component = useSyncExternalStore(
      subscribe,
      () => loaded,
      () => null,
    );
    const onError = useRef(onLoadError);
    onError.current = onLoadError;
    useEffect(() => {
      if (!needed || Component !== null) return;
      let current = true;
      preload().catch(() => {
        reportLoadFailure();
        if (current) onError.current?.();
      });
      return () => {
        current = false;
      };
    }, [needed, Component]);
    return Component === null ? null : <Component {...(props as unknown as Props)} />;
  }

  return { View, preload };
}
