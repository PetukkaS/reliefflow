import type { RoadGraph } from '../domain/road-graph';
import { loadGraph } from '../infrastructure/road-network';
import { runTask, type Item, type Task } from './simulation-task';

/** One simulation worker: holds the road graph and runs the tasks it is sent. A cancelled run is ended by terminating the worker. */
export interface SimRequest { id: number; url: string; task: Task }
export type SimReply = { id: number; item: Item } | { id: number; done: true } | { id: number; error: string };

let graph: Promise<RoadGraph> | null = null;

self.addEventListener('message', (e: MessageEvent<SimRequest>) => {
  const { id, url, task } = e.data;
  graph ??= loadGraph(url).catch((error: unknown) => { graph = null; throw error; });
  graph
    .then((g) => runTask(g, task, new AbortController().signal, (item) => self.postMessage({ id, item } satisfies SimReply)))
    .then(() => self.postMessage({ id, done: true } satisfies SimReply))
    .catch((error: unknown) => self.postMessage({ id, error: error instanceof Error ? error.message : 'simulation failed' } satisfies SimReply));
});
