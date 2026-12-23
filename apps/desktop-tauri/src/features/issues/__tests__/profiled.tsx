import { Profiler, type ComponentType } from "react";

/** React commits under each watched part of the shell, by name. */
export const commits: Record<string, number> = {};

/** `Component` under a React Profiler that counts the commits of its subtree. */
export function watched<P extends object>(name: string, Component: ComponentType<P>) {
  return function Watched(props: P) {
    return (
      <Profiler id={name} onRender={() => (commits[name] = (commits[name] ?? 0) + 1)}>
        <Component {...props} />
      </Profiler>
    );
  };
}
