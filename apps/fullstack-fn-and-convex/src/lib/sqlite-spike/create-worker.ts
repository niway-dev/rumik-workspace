// Layer 1 spike only. The one place that names the worker file, so the component can import it
// behind a build-time `import.meta.env.SSR` guard and the `workerd` server bundle never sees it.
export function createSpikeWorker(): Worker {
  return new Worker(new URL("./spike.worker.ts", import.meta.url), { type: "module" });
}
