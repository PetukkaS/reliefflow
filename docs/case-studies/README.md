# Case studies

Three fictional exercises on real road networks, each with a reproducible experiment. The roads come from OpenStreetMap (ODbL, see [../ROAD_DATA.md](../ROAD_DATA.md)); every disruption, demand, fleet, cost and storage figure is invented for the exercise. Findings are reported only where the experiment supports them, including the ones that went against the hypothesis. None of this is validated for operational use.

| Case | Document | Result file | What the run found |
|---|---|---|---|
| A. Southeast Finland (winter outage) | [finland.md](finland.md) | [results/finland.json](results/finland.json) | The allocation rule decides whether hubs help; the optimizer's fleet split did not beat the centralized plan |
| B. Nepal (earthquake) | [nepal.md](nepal.md) | [results/nepal.json](results/nepal.json) | Hubs did not help; the central depot was best on every robust measure |
| C. Mozambique (cyclone, flooding) | [mozambique.md](mozambique.md) | [results/mozambique.json](results/mozambique.json) | Two hubs raised the delivered share and cut unmet units under disruption; final delivery time was not significantly different |

Run them (each case is one process; allow 12 to 25 minutes on 4 cores):

```
npm ci
CASE=finland npm run experiment
CASE=nepal npm run experiment
CASE=mozambique npm run experiment
npm run benchmark                         # runtime and memory per case
npx vitest run --config experiments/vitest.config.ts experiments/generate-scenarios.exp.ts   # regenerate the Nepal and Mozambique scenario files
```

Each result file records the seeds, the engine version and commit, the disruption model and every number quoted in the documents. The documents' tables were generated from those files. Results depend on the seed, the number of realizations and the set of arms in the run (candidate links are taken from the routes of all arms).

## Benchmarks

Measured with `npm run benchmark` (single process, 4-core cloud container, Node 22, one design run of stage 1 plus up to 12 detailed plans; resident memory is cumulative over the cases in run order). Raw data: [results/benchmark.json](results/benchmark.json).

| Scenario | Sites | Vehicles | Graph parse | Design run | Per detailed plan | Memory (RSS) |
|---|---|---|---|---|---|---|
| southeast-finland | 20 | 28 | 138 ms | 7 s | about 1.16 s | 209 MB |
| nepal-earthquake-intro | 12 | 13 | 64 ms | 2.7 s | about 0.54 s | 194 MB |
| nepal-earthquake | 37 | 32 | 31 ms | 10.7 s | about 1.79 s | 252 MB |
| mozambique-cyclone-intro | 12 | 16 | 53 ms | 8.3 s | about 1.39 s | 302 MB |
| mozambique-cyclone | 33 | 40 | 65 ms | 23.3 s | about 3.88 s | 336 MB |

Full experiment runs (including the matched Monte Carlo of 60 to 100 realizations over 4 to 6 arms) took 730 to 1,440 s per case in one process (the three cases ran in parallel on 4 cores, so each had less than a full core); the in-browser worker pool runs plans in parallel (at most 4 workers), so the same experiment is faster in the application.
