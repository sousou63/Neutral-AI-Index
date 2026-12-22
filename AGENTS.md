# Neutral AI Index

A small site that ranks the best AI models using public neutral benchmarks I trust.
Vanilla HTML/CSS/JS, no backend, no API keys, no data to maintain by hand.

## Benchmarks

The list, what we found on each one and why some are out are in (BENCHMARKS.md).

- Read it before adding or removing a benchmark, and write down what you find and the reason, even if we don't keep it.
- Don't add back a benchmark that was removed or rejected there without asking me.
- A new source must be public, reputable, update itself and work with CORS.

## How the index works

- All benchmarks weigh the same. The index is the plain average of a model's points on the benchmarks it took. No weighting, no aggregates of aggregates.
- A missing benchmark doesn't count: not as 0, not as a guess. Show "—".
- Only the finishing order matters, never the score gaps (no min-max, no z-score).
- Points (0 to 100): 1st place on a benchmark gets the overall level of the strongest participant, 2nd place gets the level of the second strongest, and so on. Ties share the average.
- A model's overall level is its percentile in the index. Points and levels are recalculated together until they settle. That way, skipping an easy or hard benchmark doesn't help or hurt anyone.
- To be ranked, a model needs more than half of the benchmarks by default (5 out of 9), or all the active ones if fewer are available. The user can change this minimum. The others are left out of the calculation completely.

## Data

- No hardcoded scores, except the fallback snapshot, which is dated.
- Everything comes from public endpoints that update themselves (JSON, CSV, YAML or static HTML) and support CORS. If a benchmark changes, the site follows on the next visit.
- Model names are normalized with the aliases in `app.js`.
- The last successful fetch is kept in `localStorage`: show it right away, refresh in the background.
- If a source is down, show the rest, with a status for each source. The page should never be empty.

- When a live fetch fails, the most recent data wins: the last successful fetch, or the dated snapshot if it is newer.

Arena is read from Hugging Face's `/rows` endpoint (all categories, filtered in the page), with `/filter` and then a dated snapshot as fallback. `/filter` alone often answers 503.

Five sources go through the `r.jina.ai` relay, with a dated snapshot as fallback:
- ARC-AGI (they don't send CORS headers): `arcprize.org/media/data/leaderboard/<version>.json`, e.g. `v3.json`. The site checks once a day for a newer version (`v4`, `v5`...), so there's nothing to change when ARC-AGI-4 comes out.
- MathArena: the "ArXivMath Overall" table, `matharena.ai/competition_tables/overall--arxivmath`. "N/A" means the model didn't take the benchmark.
- SWE-sweep: the table on `swesweep.com`. The relay needs the `X-Return-Format: html` header, otherwise it only returns the top 10.
- CritPt v2 and Chess Puzzles: Epoch AI's CSV files, `epoch.ai/data/external_benchmarks/critpt_v2.csv` and `epoch.ai/data/benchmark_runs/chess-puzzles.csv`. Same header needed, otherwise the line breaks are lost.

Terminal-Bench-Science is read directly from the data embedded in the Vals AI page (they allow CORS), with a dated snapshot as fallback.

## Prices

- They only come from OpenRouter (`/api/v1/models`), with a cache and a dated snapshot like everything else.
- In USD per million tokens, input and output. The chart uses a 3:1 blended price (input:output) on a log scale.
- Prices never count in the index.
- Pareto line: the models where nothing cheaper has a better index.

## Sorting

- Four orders: Intelligence (the index, by default), Intelligence + speed, Value, Value + speed. They never change the index itself.
- Intelligence + speed is the plain average of the index and the speed rank. Value is the plain average of the index and the price rank. Value + speed also averages in the speed rank. Ranks go from 0 to 100 among the ranked models, so gaps don't count.
- A model without a price or a speed gets no score in that order and goes last. Never 0, never a guess.
- Speed is the output speed in tokens per second from Artificial Analysis (`artificialanalysis.ai/leaderboards/models`, median over the reasoning efforts), read directly, then through the relay, with a cache and a dated snapshot. They drop older models, so some have none.

## UI

- Three views: table, price × index chart with the Pareto line, bars.
- Always visible (on narrow screens the table scrolls sideways): raw score per benchmark, coverage (n/N), last update date, link to each leaderboard.
- Simple, centered, readable, responsive. System font, no framework, no external fonts or images, no tracking.
