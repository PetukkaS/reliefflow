import type { RoadGraph } from '../domain/road-graph';
import { answer, loadGraph, type WorkerMessage, type WorkerReply } from './road-network';

/** One graph per file, at most two kept: switching region loads on demand, going back is free. */
const graphs = new Map<string, Promise<RoadGraph>>();
const MAX_GRAPHS = 2;

self.addEventListener('message', (e: MessageEvent<WorkerMessage>) => {
  const { id, url, req } = e.data;
  const reply = (r: WorkerReply): void => self.postMessage(r);
  // one download per file and session; a failed one is retried on the next request
  let graph = graphs.get(url);
  if (!graph) {
    if (graphs.size >= MAX_GRAPHS) graphs.delete(graphs.keys().next().value as string);
    graph = loadGraph(url).catch((error: unknown) => { graphs.delete(url); throw error; });
    graphs.set(url, graph);
  }
  graph.then((g) => reply({ id, ok: true, value: answer(g, req) }))
    .catch((error: unknown) => reply({ id, ok: false, error: error instanceof Error ? error.message : 'road network error' }));
});
