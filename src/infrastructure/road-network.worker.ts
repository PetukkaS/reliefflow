import type { RoadGraph } from '../domain/road-graph';
import { answer, loadGraph, type WorkerMessage, type WorkerReply } from './road-network';

let graph: Promise<RoadGraph> | null = null;

self.addEventListener('message', (e: MessageEvent<WorkerMessage>) => {
  const { id, url, req } = e.data;
  const reply = (r: WorkerReply): void => self.postMessage(r);
  // one download per session; a failed one is retried on the next request
  graph ??= loadGraph(url).catch((error: unknown) => { graph = null; throw error; });
  graph.then((g) => reply({ id, ok: true, value: answer(g, req) }))
    .catch((error: unknown) => reply({ id, ok: false, error: error instanceof Error ? error.message : 'road network error' }));
});
