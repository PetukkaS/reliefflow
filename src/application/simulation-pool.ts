import type { RoadGraph } from '../domain/road-graph';
import { regionById } from './regions';
import type { Pool } from './simulation';
import type { SimReply, SimRequest } from './simulation.worker';
import { runTask, type Item, type Task } from './simulation-task';

/** Runs tasks in this thread (tests, and the fallback where Web Workers are missing). */
export function inlinePool(graph: RoadGraph, size = 1): Pool {
  return { size, run: (task, signal, onItem) => runTask(graph, task, signal, onItem) };
}

export const MAX_WORKERS = 4;
const TASK_TIMEOUT_MS = 10 * 60 * 1000;

/** Worker count: leave a core for the page; at most MAX_WORKERS. Results do not depend on it. */
export const defaultWorkers = (): number => Math.max(1, Math.min(MAX_WORKERS, (typeof navigator === 'undefined' ? 2 : navigator.hardwareConcurrency || 2) - 1));

/**
 * A fixed set of workers, started on first use. A cancelled or failed task terminates its worker (the next task
 * starts a fresh one); a task that never answers fails after TASK_TIMEOUT_MS.
 */
export function workerPool(size: number, start: () => Worker, url: () => string): Pool {
  const workers: (Worker | null)[] = Array.from({ length: size }, () => null);
  const busy = new Set<number>();
  const free = async (): Promise<number> => {
    for (;;) {
      const i = workers.findIndex((_, k) => !busy.has(k));
      if (i >= 0) { busy.add(i); return i; }
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  let nextId = 0;
  return {
    size,
    async run(task: Task, signal: AbortSignal, onItem: (item: Item) => void): Promise<void> {
      if (signal.aborted) throw new DOMException('Simulation cancelled', 'AbortError');
      const slot = await free();
      const w = workers[slot] ?? (workers[slot] = start());
      const id = ++nextId;
      try {
        await new Promise<void>((resolve, reject) => {
          const end = (fn: () => void): void => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); w.removeEventListener('message', onMessage); w.removeEventListener('error', onError); fn(); };
          const onAbort = (): void => end(() => { w.terminate(); workers[slot] = null; reject(new DOMException('Simulation cancelled', 'AbortError')); });
          const onError = (): void => end(() => { w.terminate(); workers[slot] = null; reject(new Error('simulation worker failed')); });
          const timer = setTimeout(() => end(() => { w.terminate(); workers[slot] = null; reject(new Error('simulation worker did not answer in time')); }), TASK_TIMEOUT_MS);
          const onMessage = (e: MessageEvent<SimReply>): void => {
            if (e.data.id !== id) return;
            if ('item' in e.data) onItem(e.data.item);
            else if ('error' in e.data) { const m = e.data.error; end(() => reject(new Error(m))); } else end(resolve);
          };
          signal.addEventListener('abort', onAbort, { once: true });
          w.addEventListener('message', onMessage);
          w.addEventListener('error', onError, { once: true });
          w.postMessage({ id, url: url(), task } satisfies SimRequest);
        });
      } finally { busy.delete(slot); }
    },
  };
}

export const browserPool = (size: number = defaultWorkers(), regionId: () => string | undefined = () => undefined): Pool => workerPool(
  size,
  () => new Worker(new URL('./simulation.worker.ts', import.meta.url), { type: 'module' }),
  () => new URL(regionById(regionId()).file, document.baseURI).href,
);
