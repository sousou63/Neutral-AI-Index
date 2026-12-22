/* Neutral AI Index — app.js
 *
 * Fetches live benchmark scores from the official public leaderboards,
 * converts each benchmark to 0–100 points by finishing order only (score gaps
 * never count, and each benchmark is calibrated to the level of the models that
 * took it), averages with equal weights, and renders three views:
 * table, price/scatter chart with Pareto frontier, and bars.
 *
 * Prices come live from OpenRouter's public model list (USD per 1M tokens,
 * blended 3:1 input:output for the chart). They never affect the index.
 *
 * Resilience: localStorage stale-while-revalidate cache; per-source status
 * dots; dated fallback snapshots so the page is never empty.
 */

(function () {
  'use strict';

  // ---------------- configuration ----------------

  const CACHE_KEY = 'neutral-ai-index-v12';
  const SPEED_CACHE_KEY = 'neutral-ai-index-speed-v1';
  const SORT_KEY = 'neutral-ai-index-sort';
  const THEME_KEY = 'neutral-ai-index-theme'; // also read by the inline script in index.html
  const VIEW_KEY = 'neutral-ai-index-view';
  const PARETO_KEY = 'neutral-ai-index-pareto';
  const MINCOV_KEY = 'neutral-ai-index-mincov-v2' /* v2: choices made on the old scale are dropped */;
  const FETCH_TIMEOUT_MS = 15000;
  const DISPLAY_LIMIT = 100;   // rows rendered in the table / bars / chart
  const SOURCES = [
    {
      id: 'arena',
      name: 'Arena (ex-LMArena)',
      short: 'Arena',
      label: 'Arena',
      url: 'https://arena.ai/leaderboard/agent',
    },
    {
      id: 'livebench',
      name: 'LiveBench 2.0',
      short: 'LiveBench',
      label: 'LiveBench',
      url: 'https://livebench.ai/',
    },
    {
      id: 'tbench',
      name: 'Terminal-Bench 4.1',
      short: 'Terminal',
      label: 'Terminal 4.1',
      url: 'https://tbench.ai/',
    },
    {
      id: 'arc',
      name: 'ARC-AGI-3 (ARC Prize)',
      short: 'ARC-AGI-3',
      label: 'ARC-AGI-3',
      url: 'https://arcprize.org/leaderboard',
    },
    {
      id: 'matharena',
      name: 'MathArena ArXivMath (ETH Zurich)',
      short: 'MathArena',
      label: 'MathArena',
      url: 'https://matharena.ai/',
    },
    {
      id: 'swesweep',
      name: 'SWE-sweep (Meta)',
      short: 'SWE-sweep',
      label: 'SWE-sweep',
      url: 'https://swesweep.com/',
    },
    {
      id: 'critpt',
      name: 'CritPt v2 (Argonne, UIUC)',
      short: 'CritPt',
      label: 'CritPt v2',
      url: 'https://artificialanalysis.ai/evaluations/critpt-v2',
    },
    {
      id: 'chess',
      name: 'Chess Puzzles (Epoch AI)',
      short: 'Chess',
      label: 'Chess Puzzles',
      url: 'https://epoch.ai/benchmarks/chess-puzzles',
    },
    {
      id: 'tbsci',
      name: 'Terminal-Bench-Science (Stanford, run by Vals AI)',
      short: 'TB-Science',
      label: 'TB-Science',
      url: 'https://www.vals.ai/benchmarks/terminal-bench-science',
    },
  ];
  const N = SOURCES.length; // number of configured benchmarks

  // Coverage tiers, in quarters of the number of benchmarks, so they follow when
  // one is added or removed. With 9: red 1-2, orange 3-4, light green 5-6, dark
  // green 7-9. The default is the first light green.
  const COVERAGE_TIERS = ['red', 'orange', 'light-green', 'dark-green'];
  const DEFAULT_COVERAGE = Math.floor(N / 2) + 1;
  function coverageTier(k) {
    for (var i = 1; i < 4; i++) if (k <= Math.floor(N * i / 4)) return COVERAGE_TIERS[i - 1];
    return COVERAGE_TIERS[3];
  }

  // Pricing source: OpenRouter's public model list (CORS-enabled, auto-updated).
  // Base model entries only (no :free/:batch/:tee variants, no ~ routing aliases).
  const PRICE_SOURCE = {
    id: 'prices',
    name: 'OpenRouter prices',
    short: 'Prices',
    url: 'https://openrouter.ai/models',
    api: 'https://openrouter.ai/api/v1/models',
  };

  // Output speed: measured by Artificial Analysis on each model's API.
  const SPEED_SOURCE = {
    id: 'speed',
    name: 'Artificial Analysis output speed',
    short: 'Speed',
    url: 'https://artificialanalysis.ai/leaderboards/models',
  };

  // Ways to sort the ranking. The index itself never changes: "value" is the plain
  // average of the index and the price rank (0-100, cheapest = 100), "value-speed"
  // also averages in the speed rank (fastest = 100). "index-speed" leaves price out.
  const SORTS = {
    index: { label: 'Index', needs: [] },
    'index-speed': { label: 'Index + speed', needs: ['speed'] },
    value: { label: 'Value', needs: ['price'] },
    'value-speed': { label: 'Value + speed', needs: ['price', 'speed'] },
  };

  // Dated fallback snapshot for ARC-AGI-3 (v3_Semi_Private, official standard
  // harness, best reasoning effort per model, scores 0–100). The official JSON
  // lives at arcprize.org/media/data/leaderboard/v3.json and is regenerated on
  // site deployments; the origin sends no CORS headers, so live reads go through
  // the public r.jina.ai relay. Used only when the live fetch fails.
  const FALLBACK_ARC_DATE = '2026-12-21';
  const FALLBACK_ARC = [
    { model: 'GPT-6.3 Astra', score: 82.96 },
    { model: 'Claude Fable 5.2', score: 81.17 },
    { model: 'GPT-6.2 Astra', score: 70.31 },
    { model: 'Gemini 4 Carbon', score: 65.12 },
    { model: 'GPT-6 Astra', score: 62.75 },
    { model: 'GPT-6.2 Sol', score: 54.93 },
    { model: 'GPT-6.1 Sol', score: 52.73 },
    { model: 'Gemini 4 Argon', score: 49.79 },
    { model: 'Claude Opus 5', score: 30.16 },
    { model: 'Claude Sonnet 5.5', score: 24.31 },
    { model: 'Gemini 3.8 Flash', score: 10.37 },
    { model: 'GPT-5.6 Sol', score: 7.78 },
    { model: 'GPT-6 Sol', score: 4.62 },
    { model: 'Grok 4.6', score: 2.11 },
    { model: 'Grok 4.7', score: 1.82 },
    { model: 'Claude Opus 4.8', score: 1.52 },
    { model: 'DeepSeek V4.1 Flash 1214', score: 1.23 },
    { model: 'DeepSeek V4.1 Flash', score: 0.85 },
    { model: 'GPT-5.6 Terra', score: 0.8 },
    { model: 'Claude Opus 4.6', score: 0.51 },
    { model: 'Claude Haiku 5.5', score: 0.45 },
    { model: 'GPT-5.5', score: 0.43 },
    { model: 'Gemini 3.1 Pro Preview', score: 0.42 },
    { model: 'Grok 4.5', score: 0.32 },
    { model: 'Inkling 2 Small', score: 0.3 },
    { model: 'DeepSeek V4.1 Flash 1017', score: 0.22 },
    { model: 'GPT-5.4', score: 0.21 },
    { model: 'GPT-6 Luna', score: 0.19 },
    { model: 'GPT-5.6 Luna', score: 0.18 },
    { model: 'Claude Opus 4.7', score: 0.18 },
    { model: 'Muse Spark Open', score: 0.14 },
    { model: 'Mercury 3 Preview', score: 0.11 },
    { model: 'Grok 4.20', score: 0.09 },
  ];

  // Arena Agent Index (overall), best effort per model, used only when the live
  // fetch fails and nothing newer is cached.
  const FALLBACK_ARENA_DATE = '2026-12-21';
  const FALLBACK_ARENA = [
    { model: 'Claude Fable 5.2 (Max)', score: 1448.4 },
    { model: 'GPT-6.3 Astra (Max)', score: 1395.8 },
    { model: 'Claude Opus 5.5 (Max)', score: 1377.57 },
    { model: 'Gemini 4 Neon (xHigh)', score: 1342.12 },
    { model: 'Gemini 4 Carbon (High)', score: 1314.27 },
    { model: 'Claude Sonnet 5.5 (Max)', score: 1288.56 },
    { model: 'Gemini Helium (xHigh)', score: 1284.86 },
    { model: 'Gemini 4 Hydrogen (xHigh)', score: 1265.06 },
    { model: 'GPT-6 Astra (Max)', score: 1260.39 },
    { model: 'Claude Fable 5.1 (Max)', score: 1259.5 },
    { model: 'GPT-6.2 Astra (Max)', score: 1246.72 },
    { model: 'GPT-6.1 Terra (Max)', score: 1234.2 },
    { model: 'GPT-6.1 Sol (Max)', score: 1233.0 },
    { model: 'Gemini 4 Argon (High)', score: 1227.74 },
    { model: 'GPT-6.2 Sol (Max)', score: 1219.85 },
    { model: 'MiniMax-M4', score: 1211.61 },
    { model: 'Claude Opus 5 (Max)', score: 1200.65 },
    { model: 'Claude Fable 5 (High)', score: 1183.06 },
    { model: 'GPT-6 Sol (Max)', score: 1178.67 },
    { model: 'Qwen4-Max (xHigh)', score: 1165.98 },
    { model: 'Mistral 5 Flash (max)', score: 1161.96 },
    { model: 'Kimi K3.1 Pro (Max)', score: 1156.78 },
    { model: 'DeepSeek-V4.1-Flash-20261214 (Max)', score: 1155.58 },
    { model: 'Hy4', score: 1146.12 },
    { model: 'GPT-5.6 Sol (xHigh)', score: 1141.94 },
    { model: 'GLM-5.4 (Max)', score: 1135.66 },
    { model: 'Muse Wonder (Max)', score: 1117.88 },
    { model: 'Muse Spark 1.3 (Max)', score: 1115.33 },
    { model: 'Muse Ember 1.1 (Max)', score: 1112.69 },
    { model: 'Gemini 3.8 Flash (High)', score: 1106.96 },
    { model: 'MiMo-V2.6-Pro', score: 1106.53 },
    { model: 'Inkling 2 Small', score: 1102.62 },
    { model: 'DeepSeek-V4.1-Flash-20261017 (Max)', score: 1102.54 },
    { model: 'Claude Haiku 5.5 (High)', score: 1101.7 },
    { model: 'Grok 4.7 (xHigh)', score: 1101.5 },
    { model: 'Qwen3.8-Max', score: 1099.19 },
    { model: 'Kimi K3 (Max)', score: 1099.08 },
    { model: 'Muse Ember 1.0 (Max)', score: 1098.09 },
    { model: 'GLM-5.3 (Max)', score: 1098.05 },
    { model: 'Claude Sonnet 5 (High)', score: 1095.61 },
    { model: 'GPT-6 Luna (Max)', score: 1090.91 },
    { model: 'MiMo-V2.6-Flash', score: 1090.47 },
    { model: 'Qwen4-35B-A3B', score: 1089.69 },
    { model: 'GLM-5.2 (Max)', score: 1083.95 },
    { model: 'Ergo', score: 1083.24 },
    { model: 'Grok 4.6 (xHigh)', score: 1077.96 },
    { model: 'GPT-5.6 Terra (xHigh)', score: 1066.87 },
    { model: 'Mistral 5 Nano (max)', score: 1064.04 },
    { model: 'GLM-5.3-Flash', score: 1063.59 },
    { model: 'Hy4 Flash', score: 1056.94 },
    { model: 'Qwen3.8-Flash-Next', score: 1049.46 },
    { model: 'Gemini 3.7 Flash (High)', score: 1048.41 },
    { model: 'MiniMax-M3.1-Flash', score: 1045.77 },
    { model: 'Step 5 Preview', score: 1044.24 },
    { model: 'Qwen3.8-27B', score: 1037.53 },
    { model: 'Mistral Large 4', score: 1016.41 },
    { model: 'Gemini 3.1 Pro Preview', score: 1010.39 },
    { model: 'Inkling 2 Mini', score: 1003.11 },
    { model: 'Hy3', score: 1000.67 },
    { model: 'Muse Spark 1.2 (xHigh)', score: 978.37 },
    { model: 'Qwen3.7-Max', score: 971.58 },
    { model: 'Beam 1.0 501B A23B', score: 967.34 },
    { model: 'Qwen3.7-Plus', score: 961.63 },
    { model: 'MiniMax-M3', score: 948.55 },
    { model: 'Spark-X2.6', score: 936.39 },
    { model: 'Mistral Medium 3.5', score: 910.7 },
    { model: 'NVIDIA-Nemotron-3.5-Super-VL-120B-A12B (NVFP4)', score: 880.47 },
    { model: 'Nemotron 3 Ultra', score: 863.62 },
    { model: 'Solar Pro 4', score: 807.31 },
    { model: 'Inkling', score: 798.72 },
    { model: 'Inkling-Small', score: 780.77 },
  ];

  const FALLBACK_CRITPT_DATE = '2026-12-22'; // CritPt v2, best effort per model, used only when the live fetch fails
  const FALLBACK_CRITPT = [
    { model: 'Claude Fable 5.2', score: 86.29 },
    { model: 'GPT-6 Astra', score: 84 },
    { model: 'GPT-6.3 Astra', score: 84 },
    { model: 'GPT-6.2 Astra', score: 83.71 },
    { model: 'GPT-6.1 Sol', score: 82.57 },
    { model: 'Gemini 4 Carbon', score: 82.29 },
    { model: 'Claude Opus 5.5', score: 81.71 },
    { model: 'GPT-6.1 Terra', score: 81.43 },
    { model: 'GPT-6 Sol', score: 80.86 },
    { model: 'Gemini 4 Hydrogen', score: 80.57 },
    { model: 'GPT-6.2 Sol', score: 78.57 },
    { model: 'Gemini 4 Neon', score: 78 },
    { model: 'Claude Fable 5.1', score: 77.71 },
    { model: 'GPT-5.6 Sol', score: 77.14 },
    { model: 'Claude Sonnet 5.5', score: 75.71 },
    { model: 'Gemini 4 Argon', score: 72.86 },
    { model: 'Mistral 5 Flash Preview', score: 72 },
    { model: 'Claude Opus 5', score: 71.43 },
    { model: 'Muse Wonder', score: 71.14 },
    { model: 'Kimi K3.1 Pro', score: 70.57 },
    { model: 'GLM-5.4', score: 70 },
    { model: 'GPT-5.6 Terra', score: 69.71 },
    { model: 'Muse Spark 1.3', score: 68 },
    { model: 'Muse Ember 1.1', score: 68 },
    { model: 'Claude Haiku 5.5', score: 66.29 },
    { model: 'Qwen4-Max', score: 66 },
    { model: 'GPT-6 Luna', score: 65.14 },
    { model: 'Gemini 3.8 Flash', score: 65.14 },
    { model: 'Mistral 5 Nano Preview', score: 62.86 },
    { model: 'Muse Ember', score: 62.29 },
    { model: 'Grok 4.6', score: 62.29 },
    { model: 'Grok 4.7', score: 62.29 },
    { model: 'Kimi K3', score: 62 },
    { model: 'Amazon Ergo', score: 61.71 },
    { model: 'GLM-5.3', score: 57.43 },
    { model: 'MiMo-V2.6 Pro', score: 56.86 },
    { model: 'GPT-5.6 Luna', score: 56.29 },
    { model: 'Inkling 2 Small', score: 55.71 },
    { model: 'Step 5 Preview', score: 54.57 },
    { model: 'Muse Spark Open', score: 52.57 },
    { model: 'DeepSeek V4.1 Flash 1017', score: 52.29 },
    { model: 'Qwen3.8 Max (0902)', score: 51.43 },
    { model: 'DeepSeek V4 Pro 0813', score: 51.14 },
    { model: 'Mistral Large 4', score: 50.29 },
    { model: 'MiMo-V2.6 Flash', score: 50.29 },
    { model: 'GLM-5.3-Flash', score: 46.29 },
    { model: 'MiniMax-M3', score: 45.43 },
    { model: 'Beam 1.0', score: 40 },
    { model: 'Inkling-Small', score: 34 },
    { model: 'Qwen4-35B-A3B', score: 33.43 },
    { model: 'Inkling 2 Mini', score: 31.43 },
    { model: 'Inkling', score: 29.43 },
    { model: 'Nemotron 3 Ultra', score: 28.86 },
    { model: 'GPT-5', score: 28.86 },
    { model: 'Muse Glimmer', score: 24.29 },
    { model: 'Qwen 3.8 27B', score: 24 },
    { model: 'Gemini 3.5 Flash-Lite', score: 16 },
    { model: 'Gemma 4 26B A4B', score: 14.29 },
    { model: 'Gemini 3.1 Flash-Lite', score: 12 },
    { model: 'Gemma 4 31B IT', score: 11.71 },
    { model: 'gpt-oss-120b', score: 7.71 },
    { model: 'Mistral Medium 3.5', score: 4.29 },
    { model: 'Command A+', score: 4 },
    { model: 'Claude Haiku 4.5', score: 2.57 },
  ];

  const FALLBACK_CHESS_DATE = '2026-12-22'; // Epoch AI Chess Puzzles, recent models, used only when the live fetch fails
  const FALLBACK_CHESS = [
    { model: 'GPT-Ada', score: 92 },
    { model: 'GPT-6.3 Astra', score: 85 },
    { model: 'Gemini 4 Neon', score: 83 },
    { model: 'Claude Opus 5.6', score: 80 },
    { model: 'Claude Fable 5.2', score: 79 },
    { model: 'GPT-6.2 Sol', score: 78 },
    { model: 'Gemini 4 Carbon', score: 78 },
    { model: 'GPT-6.2 Astra', score: 78 },
    { model: 'Gemini Helium', score: 76 },
    { model: 'GPT-6 Astra', score: 76 },
    { model: 'GPT-5.6 Sol', score: 68 },
    { model: 'GPT-6.1 Sol', score: 68 },
    { model: 'Claude Opus 5.5', score: 67 },
    { model: 'GPT-6.1 Terra', score: 66 },
    { model: 'Gemini 3.7 Flash', score: 66 },
    { model: 'Gemini 4 Hydrogen', score: 60 },
    { model: 'Gemini 4 Argon', score: 59 },
    { model: 'Claude Sonnet 5.5', score: 59 },
    { model: 'Gemini 3.8 Flash', score: 58 },
    { model: 'Claude Sonnet 5.6', score: 57 },
    { model: 'GPT-6 Sol', score: 56 },
    { model: 'Claude Haiku 5.5', score: 55 },
    { model: 'Muse Wonder', score: 52 },
    { model: 'Claude Opus 4.8', score: 52 },
    { model: 'Tencent Hy4', score: 48 },
    { model: 'Claude Fable 5.1', score: 48 },
    { model: 'DeepSeek V4.1 Flash', score: 48 },
    { model: 'Muse Ember 1.1', score: 47 },
    { model: 'GPT-5.6 Terra', score: 47 },
    { model: 'Claude Fable 5', score: 47 },
    { model: 'DeepSeek V4.1 Flash 1017', score: 46 },
    { model: 'Qwen 3.8 Max', score: 46 },
    { model: 'DeepSeek V4 Pro 0813', score: 46 },
    { model: 'Kimi K3.1 Pro', score: 45 },
    { model: 'Gemini 3.5 Flash', score: 45 },
    { model: 'Claude Sonnet 5', score: 45 },
    { model: 'Muse Ember', score: 43 },
    { model: 'GPT-5.6 Luna', score: 43 },
    { model: 'Claude Opus 5', score: 43 },
    { model: 'Inkling 2 Mini', score: 42 },
    { model: 'Gemini 3.6 Flash', score: 42 },
    { model: 'Grok 4.7', score: 41 },
    { model: 'Muse Glimmer 1.5', score: 40 },
    { model: 'Amazon Ergo', score: 40 },
    { model: 'Doubao Seed Evolving (Nov 2026)', score: 40 },
    { model: 'GLM-5.4', score: 39 },
    { model: 'GLM-5.3', score: 37 },
    { model: 'Kimi K3', score: 37 },
    { model: 'Muse Spark 1.3', score: 37 },
    { model: 'Qwen3.8 Max (0902)', score: 37 },
    { model: 'Muse Glimmer 1.5 INT4', score: 36 },
    { model: 'Qwen4-Max', score: 36 },
    { model: 'GPT-6 Luna', score: 36 },
    { model: 'Grok 4.5', score: 35 },
    { model: 'Muse Spark 1.1', score: 34 },
    { model: 'Mistral Large 4', score: 33 },
    { model: 'Grok 4.6', score: 33 },
    { model: 'DeepSeek V4 Flash 0731', score: 32 },
    { model: 'Qwen3.7-Max', score: 27 },
    { model: 'Muse Spark 1.2', score: 27 },
    { model: 'Doubao Seed 2.1 Turbo', score: 26 },
    { model: 'GLM-5.2', score: 22 },
    { model: 'Doubao Seed 2.1 Pro', score: 21 },
    { model: 'GLM-5.3-Flash', score: 21 },
    { model: 'Gemini 3.5 Flash-Lite', score: 21 },
    { model: 'Inkling', score: 21 },
    { model: 'Qwen4-35B-A3B', score: 20 },
    { model: 'Qwen 3.8 27B', score: 18 },
    { model: 'MiniMax-M3', score: 17 },
    { model: 'Kimi K2.7 Code', score: 14 },
    { model: 'Gemma 4 31B IT QAT', score: 13 },
  ];

  const FALLBACK_TBSCI_DATE = '2026-12-22'; // Terminal-Bench-Science (Vals AI), used only when the live fetch fails
  const FALLBACK_TBSCI = [
    { model: 'gpt-6.3-astra', score: 81.43 },
    { model: 'gpt-6.2-astra', score: 81.43 },
    { model: 'claude-opus-5-6', score: 71.43 },
    { model: 'gemini-4-neon', score: 68.57 },
    { model: 'gpt-6-astra', score: 68.57 },
    { model: 'gpt-6.2-sol', score: 67.14 },
    { model: 'claude-fable-5-2', score: 60 },
    { model: 'gpt-6.1-sol', score: 57.14 },
    { model: 'claude-sonnet-5-6', score: 55.71 },
    { model: 'claude-opus-5-5', score: 50 },
    { model: 'claude-sonnet-5-5', score: 50 },
    { model: 'gemini-4-argon', score: 48.57 },
    { model: 'MiniMax-M4', score: 40 },
    { model: 'claude-fable-5-1', score: 40 },
    { model: 'muse-wonder-full', score: 38.57 },
    { model: 'kimi-k3.1-pro', score: 34.29 },
    { model: 'gpt-6-sol', score: 31.43 },
    { model: 'claude-opus-5', score: 27.14 },
    { model: 'gpt-5.6-sol', score: 24.29 },
    { model: 'muse-wonder', score: 22.86 },
    { model: 'claude-fable-5', score: 17.14 },
    { model: 'ergo-1.0', score: 15.71 },
    { model: 'ergo-1.0-2026-12-11', score: 14.29 },
    { model: 'qwen3.8-max', score: 14.29 },
    { model: 'grok-4.6', score: 12.86 },
    { model: 'grok-4.7', score: 11.43 },
    { model: 'claude-haiku-5-5', score: 11.43 },
    { model: 'gpt-5.6-terra', score: 11.43 },
    { model: 'muse_spark_1_3_max', score: 10 },
    { model: 'gemini-3.8-flash', score: 8.57 },
    { model: 'gemini-3.7-flash', score: 7.14 },
    { model: 'gemini-3.5-flash', score: 5.71 },
    { model: 'gemini-3.6-flash', score: 5.71 },
    { model: 'step-5-preview', score: 5.71 },
    { model: 'glm-5.3', score: 5.71 },
    { model: 'claude-sonnet-5', score: 5.71 },
    { model: 'ember-1', score: 5.71 },
    { model: 'muse_spark_1_3', score: 4.29 },
    { model: 'gpt-6-luna', score: 4.29 },
    { model: 'deepseek-v4-flash-0731', score: 4.29 },
    { model: 'claude-opus-4-8', score: 4.29 },
    { model: 'deepseek-v4-pro-0813', score: 4.29 },
    { model: 'mimo-v2.6-flash', score: 4.29 },
    { model: 'gemini-3.1-pro-preview', score: 2.86 },
    { model: 'inkling-2-small', score: 2.86 },
    { model: 'mimo-v2.6-pro', score: 2.86 },
    { model: 'glm-5.3-flash', score: 2.86 },
    { model: 'Beam-1.0', score: 1.43 },
    { model: 'deepseek-v4.1-flash', score: 1.43 },
    { model: 'kimi-k3', score: 1.43 },
    { model: 'mercury-2.5', score: 0 },
    { model: 'inkling-2-mini', score: 0 },
    { model: 'gpt-5.6-luna', score: 0 },
    { model: 'qwen3.8-27b', score: 0 },
  ];

  // Output speed, tokens per second (Artificial Analysis), used only when the live
  // fetch fails and nothing newer is cached.
  const FALLBACK_SPEEDS_DATE = '2026-12-22';
  const FALLBACK_SPEEDS = [
    ['Celeris-1', 756],
    ['Beam 1.0', 403],
    ['Nemotron 3.5 Super VL', 379],
    ['Mercury 2.5', 361],
    ['Amazon Ergo', 342],
    ['Gemini 3.5 Flash-Lite', 332],
    ['LFM3-VL-2B', 316],
    ['LFM3-1.7B', 315],
    ['Mistral 5 Nano', 305],
    ['Muse Ember 1.1', 296],
    ['Nemotron 3.5 Lightning', 264],
    ['Solar Mini 4.5', 251],
    ['Gemini Helium', 238],
    ['North Mini Code', 237],
    ['Nova Micro', 234],
    ['Claude Haiku 5.5', 227],
    ['SubQ Savant 1.5', 223],
    ['gpt-oss-120b', 221],
    ['Sarvam 105B', 220],
    ['DeepSeek V4 Flash Vision', 214],
    ['DeepSeek V4.1 Flash 1214', 213],
    ['ERNIE 5.5 Flash Preview', 207],
    ['Gemini 4 Hydrogen', 199],
    ['Muse Spark Open', 192],
    ['gpt-oss-20b', 184],
    ['Command A+', 182],
    ['Ministral 3 3B', 182],
    ['Ling 3.0 Tiny', 181],
    ['NVIDIA Nemotron 3 Nano 30B A3B', 181],
    ['Nova 2.0 Lite', 163],
    ['Claude Sonnet 5.6', 159],
    ['Step 5', 159],
    ['Mistral 5 Flash', 155],
    ['NVIDIA Nemotron Nano 9B V2', 151],
    ['Inkling 2 Small', 150],
    ['Reka Flash 3', 148],
    ['Quasar 1.2 358B', 143],
    ['Mistral Medium 3.5', 141],
    ['GPT-5.5 Instant (June 2026)', 141],
    ['MiniMax-M3.1-Flash', 140],
    ['Nemotron 3 Ultra 550B A55B', 139],
    ['Agnes 2.5 Pro Theta', 137],
    ['Mistral Small 4', 136],
    ['K2 Horizon 375B A23B', 133],
    ['Llama 4 Maverick', 130],
    ['GPT-6 Luna', 129],
    ['Tiny Aya Global', 128],
    ['Claude Opus 5.6', 127],
    ['Gemini 4 Neon', 127],
    ['Inkling', 125],
    ['Gemini 3.1 Pro Preview', 124],
    ['NVIDIA Nemotron Nano 12B v2 VL', 123],
    ['Solar Pro 4', 123],
    ['Qwen3 Next 80B A3B Instruct', 123],
    ['Tencent Hy4 Flash', 121],
    ['Ling 3.2 Flash', 114],
    ['Gemma 4 26B A4B', 111],
    ['Mistral Large 4', 111],
    ['Apodex 1.1', 111],
    ['Claude Fable 5.2', 108],
    ['Qwen3.5 122B A10B', 106],
    ['Qwen3.5 9B', 105],
    ['Muse Wonder', 104],
    ['Inkling 2 Mini', 99],
    ['Tencent Hy4', 99],
    ['GPT-5.3 Codex', 98],
    ['Qwen4 35B A3B', 97],
    ['Qwen3.5 Omni Plus', 96],
    ['Qwen3.8-Flash-Next', 93],
    ['Nova 2.0 Pro Preview', 93],
    ['Gemini 4 Argon', 93],
    ['Magistral Small 1.2', 93],
    ['Gemini 4 Carbon', 92],
    ['DeepSeek V4 Pro 0813', 92],
    ['GLM-5.4', 89],
    ['MiniMax-M4', 88],
    ['Ministral 3 8B', 87],
    ['Qwen4 Max', 86],
    ['Kimi K2.7 Code', 84],
    ['Qwen3 Omni 30B A3B (Reasoning)', 84],
    ['Llama 4 Scout', 84],
    ['Qwen3 Omni 30B A3B Instruct', 75],
    ['Llama 3.3 Instruct 70B', 73],
    ['Grok 4.7', 70],
    ['Ministral 3 14B', 69],
    ['GPT-6.2 Sol', 68],
    ['MiniCPM5-15B-A2.5B', 67],
    ['GLM-5.3-Flash', 63],
    ['Granite 4.2 8B', 61],
    ['Gemma 4 31B', 60],
    ['GPT-6.1 Terra', 59],
    ['Qwen3 Coder Next', 59],
    ['LongCat 2.0', 58],
    ['Qwen3.7 Plus', 57],
    ['GPT-6.3 Astra', 54],
    ['MiMo-V2.6-Pro', 49],
    ['Qwen3.8 2.4T A95B', 41],
    ['Qwen3.5 397B A17B', 41],
    ['Phi-4', 40],
    ['MiMo-V2.6-Flash', 39],
    ['Kimi K3.1 Pro', 35],
    ['Hermes 4 - Llama-3.1 405B', 35],
    ['Qwen3.5 Omni Flash', 23],
    ['Phi-4 Mini Instruct', 22],
    ['Phi-4 Multimodal Instruct', 20],
  ];

  // Dated fallback snapshot for prices: [canonical model key, input $/1M, output $/1M].
  // Mirrors OpenRouter's public list; only used when live fetch and cache both fail.
  const FALLBACK_MATH_DATE = '2026-12-21'; // MathArena ArXivMath overall, used only when the live fetch fails
  const FALLBACK_MATH = [
    { model: 'GPT-6.3 Astra', score: 97.93 },
    { model: 'GPT-6.2 Sol', score: 93.19 },
    { model: 'GPT-6.2 Astra', score: 92.56 },
    { model: 'Gemini 4 Neon', score: 92.22 },
    { model: 'Claude Fable 5.2', score: 89.81 },
    { model: 'Claude Opus 5.5', score: 79.46 },
    { model: 'DeepSeek V4.1 Flash 1214', score: 50.7 },
    { model: 'Kimi K3.1 Pro', score: 48.88 },
    { model: 'DeepSeek V4.1 Flash 1017', score: 35.34 },
  ];

  const FALLBACK_SWEEP_DATE = '2026-12-21'; // SWE-sweep, best effort per model, used only when the live fetch fails
  const FALLBACK_SWEEP = [
    { model: 'GPT-6.2 Astra', score: 12.91 },
    { model: 'Gemini 4 Neon', score: 12.29 },
    { model: 'Claude Fable 5.2', score: 11.43 },
    { model: 'Gemini 4 Carbon', score: 9.12 },
    { model: 'GPT-6 Astra', score: 8.92 },
    { model: 'GPT-6.1 Terra', score: 6.17 },
    { model: 'Claude Sonnet 5.5', score: 6.15 },
    { model: 'Gemini 4 Hydrogen', score: 5.26 },
    { model: 'GPT-5.6 Sol', score: 4.7 },
    { model: 'Claude Opus 5.5', score: 3.61 },
    { model: 'Claude Fable 5.1', score: 2.85 },
    { model: 'GPT-5.6 Luna', score: 2.53 },
    { model: 'Kimi K3.1 Pro', score: 2.51 },
    { model: 'DeepSeek V4.1 Flash', score: 1.65 },
    { model: 'GPT-5.6 Terra', score: 1.55 },
    { model: 'Claude Opus 5', score: 1.28 },
    { model: 'GLM 5.3', score: 1.01 },
    { model: 'GLM 5.3 Flash', score: 0.71 },
    { model: 'MiniMax M3.1 Flash', score: 0.66 },
    { model: 'Kimi K3', score: 0.57 },
    { model: 'GPT-5.4 Mini', score: 0.49 },
    { model: 'Gemini 3.5 Flash Lite', score: 0.12 },
  ];

  const FALLBACK_PRICES_DATE = '2026-12-21';
  const FALLBACK_PRICES = [
    ['gpt 6 3 astra', 8, 40],
    ['gemini 4 neon', 3, 15],
    ['claude opus 5 5', 4, 20],
    ['gemini 4 hydrogen', 1.5, 7.5],
    ['gemini 4 argon', 4, 20],
    ['gemini 4 carbon', 4, 20],
    ['claude sonnet 5 5', 2, 10],
    ['gpt 6 2 sol', 2, 10],
    ['claude fable 5 2', 8, 40],
    ['gemini helium', 1.5, 7.5],
    ['gpt 6 astra', 10, 50],
    ['gpt 6 2 astra', 8, 40],
    ['gemini 3 8 flash', 0.825, 4.125],
    ['gpt 6 1 terra', 1, 5],
    ['gpt 6 1 sol', 2, 10],
    ['claude opus 5', 5, 25],
    ['claude haiku 5 5', 0.1, 0.5],
    ['gemini 3 1 pro preview', 2, 12],
    ['gpt 5 6 sol', 5, 30],
    ['claude fable 5 1', 10, 50],
    ['gpt 5 6 terra', 2, 12],
    ['grok 4 7', 2, 6],
    ['ergo 1 0', 1, 3],
    ['deepseek v 4 1 flash 1017', 0.098, 0.294],
    ['deepseek v 4 1 flash 1214', 0.034, 0.6],
    ['gpt 6 luna', 0.1, 0.5],
    ['kimi k 3 1 pro', 0.2298, 8.991],
    ['claude sonnet 5', 2, 10],
    ['qwen 4 max', 1.425, 4.275],
    ['gemini 3 flash preview', 0.5, 3],
    ['glm 5 3', 0.0774, 1.554],
    ['muse wonder 1 0', 4, 20],
    ['glm 5 4', 1.4, 4.4],
    ['gemini 3 6 flash', 0.75, 3.75],
    ['muse ember 1 1', 0.07, 0.35],
    ['kimi k 3', 0.192, 15.9],
    ['gpt 6 sol', 2, 10],
    ['minimax m 4', 0.8, 3.1],
    ['glm 5 3 flash', 0.042, 0.184],
    ['mimo v 2 6 pro', 0.435, 0.87],
    ['mistral 5 flash', 0.084, 0.24],
    ['mistral large 4', 0.7, 2.1],
    ['inkling 2 small', 0.15, 0.5],
    ['hy 4', 0.417, 1.2505],
    ['gpt 5 6 luna', 0.2, 1.2],
    ['gemini 3 7 flash', 0.75, 3.75],
    ['muse spark 1 3', 1.25, 4.25],
    ['grok 4 5', 2, 6],
    ['gemini 3 5 flash lite', 0.3, 2.5],
    ['mistral 5 nano', 0.042, 0.12],
    ['grok 4 6', 2, 6],
    ['minimax m 3 1 flash', 0.15, 0.6],
    ['muse ember 1 0', 0.1, 0.5],
    ['qwen 4 35b a 3b', 0.02, 0.15],
    ['gemini 3 1 flash lite preview', 0.25, 1.5],
    ['gemma 4 31b', 0.2, 0.4],
    ['qwen 3 8 max', 2, 6],
    ['inkling 2 mini', 0.02475, 0.099],
    ['mimo v 2 6 flash', 0.14, 0.28],
    ['hy 4 flash', 0.07, 0.281],
    ['minimax m 3', 0.3, 1.2],
    ['nemotron 3 5 super vl', 0.15, 0.47],
    ['beam 1 0', 0.125, 0.4],
    ['inkling small', 0.45, 1.2],
    ['claude haiku 4 5', 1, 5],
    ['inkling', 1.2, 5],
  ];

  // Explicit cross-benchmark name aliases (source id -> { 'raw name': 'canonical name' }).
  // norm() already matches most renamings (parentheticals and hyphens are
  // stripped; version digits kept). Aliases are only needed where the brand prefix,
  // word order, or versioning differs across sources, e.g. Terminal-Bench "Opus 5"
  // == Arena "Claude Opus 5 (Max)", or "Muse Wonder" == "Muse Wonder 1.0".
  // Version differences are NOT aliased: Claude Opus 5 and Opus 5.5 are different
  // models and must not be merged.
  const ALIASES = {
    arena: {
      'Muse Wonder (Max)': 'Muse Wonder 1.0',
      'DeepSeek-V4.1-Flash-20261214 (Max)': 'DeepSeek V4.1 Flash 1214',
      'DeepSeek-V4.1-Flash-20261017 (Max)': 'DeepSeek V4.1 Flash 1017',
      'Ergo': 'Ergo 1.0',
      'Beam 1.0 501B A23B': 'Beam 1.0',
    },
    livebench: {
      'mistral-large-4-0': 'Mistral Large 4',
      'nemotron-super-vl-3.5': 'Nemotron 3.5 Super VL',
    },
    tbench: {
      'Opus 5': 'Claude Opus 5',
      'Opus 5.5': 'Claude Opus 5.5',
      'Sonnet 5': 'Claude Sonnet 5',
      'Sonnet 5.5': 'Claude Sonnet 5.5',
      'Haiku 5': 'Claude Haiku 5',
      'Haiku 5.5': 'Claude Haiku 5.5',
      'Fable 5': 'Claude Fable 5',
      'Fable 5.1': 'Claude Fable 5.1',
      'Fable 5.2': 'Claude Fable 5.2',
      'Muse Wonder': 'Muse Wonder 1.0',
      'Muse Ember': 'Muse Ember 1.0',
      'Inkling Small 2': 'Inkling 2 Small',
      'Amazon Ergo 1.0': 'Ergo 1.0',
      'Gemini 3.1 Pro': 'Gemini 3.1 Pro Preview',
    },
    matharena: {
      'Muse Wonder (max)': 'Muse Wonder 1.0',
    },
    arc: {
      'Gemini 3.1 Pro (Preview)': 'Gemini 3.1 Pro Preview',
    },
    critpt: {
      'Amazon Ergo': 'Ergo 1.0',
      'Muse Wonder': 'Muse Wonder 1.0',
      'Muse Ember': 'Muse Ember 1.0',
      'Qwen3.8 Max (0902)': 'Qwen3.8 Max 0902',
    },
    chess: {
      'Amazon Ergo': 'Ergo 1.0',
      'Muse Wonder': 'Muse Wonder 1.0',
      'Muse Ember': 'Muse Ember 1.0',
      'Qwen3.8 Max (0902)': 'Qwen3.8 Max 0902',
      'Gemini 3.1 Pro': 'Gemini 3.1 Pro Preview',
      'Tencent Hy4': 'Hy4',
    },
    speed: {
      'Amazon Ergo': 'Ergo 1.0',
      'Muse Wonder': 'Muse Wonder 1.0',
      'Muse Ember': 'Muse Ember 1.0',
      'Gemini 3.1 Pro': 'Gemini 3.1 Pro Preview',
      'Qwen3.8 Max (0902)': 'Qwen3.8 Max 0902',
    },
    tbsci: {
      'muse-wonder': 'Muse Wonder 1.0', // "muse-wonder-full" is listed apart, so it stays apart
      'muse_spark_1_3_max': 'Muse Spark 1.3',
    },
  };

  // Explicit price-name aliases (canonical benchmark key -> OpenRouter model id)
  // for the rare model whose OpenRouter slug differs from every benchmark name.
  const PRICE_ALIASES = {
    'beam 1 0': 'reflection/beam-1.0-501b-a23b',
  };

  // Pretty display names, preferring cleaner leaderboard labels over slug IDs.
  var DISPLAY = {};
  var DISPLAY_RANK = {};
  var DISPLAY_PRIORITY = { arena: 50, arc: 45, tbench: 20, livebench: 10, matharena: 5, swesweep: 4, critpt: 3, chess: 2, tbsci: 1 };

  // ---------------- helpers ----------------

  function $id(id) { return document.getElementById(id); }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function withTimeout(url, parse, headers) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
    function clear() { clearTimeout(timer); }
    return fetch(url, { signal: controller.signal, headers: headers || {} })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return parse(res);
      })
      .then(function (value) { clear(); return value; }, function (e) { clear(); throw e; });
  }

  function fetchJson(url) {
    return withTimeout(url, function (res) { return res.json(); });
  }

  function fetchText(url, headers) {
    return withTimeout(url, function (res) { return res.text(); }, headers);
  }

  // Canonicalize a model name: lowercase, strip parentheticals (reasoning
  // effort, agent), collapse punctuation. Version digits and product words are
  // kept (Claude Opus 5 != Opus 5.5, Qwen4 != Qwen4-Max).
  function norm(name) {
    var s = String(name).toLowerCase();
    s = s.replace(/\([^)]*\)/g, ' ');            // (Max), (xhigh), (Claude Code)…
    s = s.replace(/\+/g, ' plus ');
    s = s.replace(/([a-z])(\d)/g, '$1 $2');      // Qwen3.8 == Qwen 3.8
    s = s.replace(/[^a-z0-9]+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function canonicalName(sourceId, name) {
    var raw = String(name).trim();
    var am = ALIASES[sourceId];
    if (am && hasOwn(am, raw)) return norm(am[raw]);
    return norm(raw);
  }

  function cleanDisplayName(sourceId, raw) {
    var am = ALIASES[sourceId];
    var text = (am && hasOwn(am, raw)) ? am[raw] : String(raw);
    text = text.replace(/\([^)]*\)/g, ' ');
    text = text.replace(/\s+/g, ' ').trim();
    // LiveBench publishes lowercase slug IDs.
    if (sourceId === 'livebench' || /^[a-z0-9._-]+$/.test(text)) {
      text = text.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      text = text.replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
      var brands = {
        Gpt: 'GPT', Glm: 'GLM', Mimo: 'MiMo', Minimax: 'MiniMax',
        Deepseek: 'DeepSeek', Nemotron: 'Nemotron', Ai: 'AI', Vl: 'VL',
        Nvfp4: 'NVFP4', Oss: 'OSS',
      };
      text = text.split(' ').map(function (w) { return brands[w] || w; }).join(' ');
    }
    return text;
  }

  // Register a pretty display name for a canonical key.
  function noteDisplay(key, raw, sourceId) {
    raw = String(raw).trim();
    var pretty = cleanDisplayName(sourceId, raw);
    var prio = DISPLAY_PRIORITY[sourceId] || 0;
    var current = DISPLAY_RANK[key];
    if (current == null || prio > current ||
        (prio === current && pretty.length < DISPLAY[key].length)) {
      DISPLAY[key] = pretty;
      DISPLAY_RANK[key] = prio;
    }
  }

  function applyDisplay(display, ranks) {
    if (!display) return;
    Object.keys(display).forEach(function (key) {
      var prio = ranks && ranks[key] != null ? ranks[key] : 0;
      var current = DISPLAY_RANK[key];
      if (current == null || prio > current) {
        DISPLAY[key] = display[key];
        DISPLAY_RANK[key] = prio;
      }
    });
  }

  function fmtDate(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtScore(v) {
    if (v == null) return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    if (n >= 1000) return n.toFixed(0);
    if (n > 0 && n < 1) return n.toFixed(2); // keeps 0.18 and 0.21 apart
    return n.toFixed(1);
  }

  function trimZeros(s) {
    return s.indexOf('.') < 0 ? s : s.replace(/\.?0+$/, '');
  }

  // Compact USD formatting: $0.034, $0.19, $1.43, $16, $40.
  function fmtUsd(v) {
    if (v == null) return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    var a = Math.abs(n);
    if (a === 0) return '$0';
    var s;
    if (a < 1) s = a.toFixed(3);
    else if (a < 10) s = a.toFixed(2);
    else if (a < 100) s = a.toFixed(1);
    else s = a.toFixed(0);
    return (n < 0 ? '-$' : '$') + trimZeros(s);
  }

  // Axis tick labels: two decimals under $1 ($0.05, $0.50), then $1, $2, $20.
  function fmtTick(v) {
    if (v >= 1) return '$' + trimZeros(String(parseFloat(v.toFixed(2))));
    return '$' + v.toFixed(2);
  }

  // Blended price per 1M tokens, 3:1 input:output (industry convention).
  function blendedPrice(p) {
    return (3 * p.pin + p.pout) / 4;
  }

  function sourceStatus(src) {
    if (!src || !src.usable) return 'down';
    if (src.fallback) return 'snapshot';
    if (src.fromCache) return 'cached';
    if (src.missing) return 'partial';
    return src.ok ? 'live' : 'snapshot';
  }

  // Minimal RFC-4180-style CSV parser (quoted fields, commas, CRLF).
  function parseCsv(text) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    text = String(text).replace(/^\uFEFF/, '');
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else if (ch !== '\r') {
        field += ch;
      }
    }
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    return rows;
  }

  // ---------------- fetchers ----------------

  // Arena's headline leaderboard is the Agent Arena Index (real agentic
  // sessions: index_score, around 1000+): HF config "agent_capability",
  // category "overall". The /rows endpoint is read in full and filtered here,
  // because /filter needs an index that Hugging Face often has to rebuild (503).
  var ARENA_API = 'https://datasets-server.huggingface.co/';
  var ARENA_QUERY = '?dataset=lmarena-ai%2Fleaderboard-dataset&config=agent_capability&split=latest&length=100';

  function fetchArenaPages(endpoint, extra) {
    function page(offset) {
      return fetchJson(ARENA_API + endpoint + ARENA_QUERY + extra + '&offset=' + offset);
    }
    return page(0).then(function (first) {
      var total = Math.min(first.num_rows_total || 0, 2000);
      var rest = [];
      for (var offset = 100; offset < total; offset += 100) rest.push(page(offset));
      return Promise.all(rest).then(function (pages) { return [first].concat(pages); });
    }).then(function (pages) {
      var models = new Map();
      pages.forEach(function (json) {
        (json.rows || []).forEach(function (r) {
          var row = r.row;
          if (!row || row.category !== 'overall') return;
          var name = row.model_name ? String(row.model_name).trim() : '';
          var score = parseFloat(row.index_score);
          if (!name || !isFinite(score)) return;
          var key = canonicalName('arena', name);
          noteDisplay(key, name, 'arena');
          var cur = models.get(key);
          if (cur == null || score > cur) models.set(key, score);
        });
      });
      if (!models.size) throw new Error('no rows');
      return { ok: true, models: models, ts: Date.now() };
    });
  }

  function arenaFallback(error) {
    var models = new Map();
    FALLBACK_ARENA.forEach(function (entry) {
      var key = canonicalName('arena', entry.model);
      noteDisplay(key, entry.model, 'arena');
      models.set(key, entry.score);
    });
    return { ok: false, error: error, models: models, fallback: true, fallbackDate: FALLBACK_ARENA_DATE };
  }

  function fetchArena() {
    return fetchArenaPages('rows', '').catch(function () {
      return fetchArenaPages('filter', '&where=%22category%22%3D%27overall%27');
    }).catch(function () {
      return arenaFallback('live source unavailable');
    });
  }

  function buildLiveBenchWeights(categories) {
    var weights = {};
    if (!categories || typeof categories !== 'object') return weights;
    var overall = categories._overall_weights;
    Object.keys(categories).forEach(function (cat) {
      if (cat === '_overall_weights') return;
      var cols = categories[cat];
      if (!Array.isArray(cols)) return;
      var w = overall && overall[cat] != null ? Number(overall[cat]) : 1;
      if (!isFinite(w) || w <= 0) w = 1;
      cols.forEach(function (col) { weights[col] = w; });
    });
    return weights;
  }

  // Official LiveBench "Overall": weighted mean of the suites that have a
  // score, using each release's _overall_weights (suites without a weight count 1).
  function parseLiveBenchCsv(csv, weights) {
    var rows = parseCsv(csv);
    if (rows.length < 2) return new Map();
    var header = rows[0].map(function (h) { return String(h).trim(); });
    var suites = header.slice(1);
    var models = new Map();
    for (var i = 1; i < rows.length; i++) {
      var cols = rows[i];
      if (!cols || !cols.length) continue;
      var name = String(cols[0] || '').trim();
      if (!name) continue;
      var num = 0;
      var den = 0;
      for (var j = 0; j < suites.length; j++) {
        var cell = cols[1 + j];
        if (cell == null || String(cell).trim() === '') continue;
        var v = parseFloat(cell);
        if (!isFinite(v)) continue;
        var w = weights && weights[suites[j]] > 0 ? weights[suites[j]] : 1;
        num += v * w;
        den += w;
      }
      if (den === 0) continue;
      var overall = num / den;
      var canon = canonicalName('livebench', name);
      noteDisplay(canon, name, 'livebench');
      var cur = models.get(canon);
      if (cur == null || overall > cur) models.set(canon, overall);
    }
    return models;
  }

  function discoverLiveBenchRelease() {
    return fetchText('https://livebench.ai/')
      .then(function (html) {
        var m = html.match(/static\/js\/main\.([^"'/]+)\.js/);
        if (!m) throw new Error('bundle not found');
        return fetchText('https://livebench.ai/static/js/main.' + m[1] + '.js');
      })
      .then(function (js) {
        var matches = js.match(/["'](20\d{6})["']/g) || [];
        var dates = matches.map(function (d) { return d.slice(1, -1); })
          .filter(function (d, i, arr) { return arr.indexOf(d) === i; })
          .sort();
        return dates.length ? dates[dates.length - 1] : null;
      });
  }

  function fetchLiveBench() {
    var candidates = ['20261216', '20261106', '20261025', '20261014'];

    return discoverLiveBenchRelease()
      .catch(function () { return null; })
      .then(function (latest) {
        if (!latest) latest = candidates[0];
        var order = [latest].concat(candidates.filter(function (c) { return c !== latest; }));
        var lastErr = null;
        return (function tryOne(i) {
          if (i >= order.length) {
            return { ok: false, models: new Map(), ts: Date.now(), error: lastErr ? lastErr.message : 'no release available' };
          }
          var base = 'https://livebench.ai/data/' + order[i];
          return Promise.all([
            fetchText(base + '/table.csv'),
            fetchText(base + '/categories.json')
              .then(function (t) { return JSON.parse(t); })
              .catch(function () { return null; })
          ]).then(function (res) {
            try {
              var weights = buildLiveBenchWeights(res[1]);
              var models = parseLiveBenchCsv(res[0], weights);
              if (models.size > 0) {
                return { ok: true, models: models, ts: Date.now(), release: order[i] };
              }
              lastErr = new Error('empty csv');
            } catch (e) {
              lastErr = e;
            }
            return tryOne(i + 1);
          }, function (e) {
            lastErr = e;
            return tryOne(i + 1);
          });
        })(0);
      });
  }

  function fetchTbench() {
    var repo = 'harbor-framework/terminal-bench';
    var dir = 'leaderboard/submissions';
    return fetchJson('https://api.github.com/repos/' + repo + '/contents/' + dir)
      .then(function (listing) {
        if (!Array.isArray(listing)) throw new Error('unexpected GitHub response');
        var files = listing.filter(function (f) {
          return f.type === 'file' && f.name.endsWith('.json') && f.download_url;
        });
        if (!files.length) throw new Error('no submissions listed');
        var models = new Map();
        var concurrency = 8;
        var missing = 0;

        function load(f) {
          return fetchJson(f.download_url)
            .catch(function () { return fetchJson(f.download_url); }) // one retry
            .catch(function () { missing++; return null; });
        }

        return (function nextChunk(i) {
          if (i >= files.length) {
            return {
              ok: models.size > 0,
              models: models,
              ts: Date.now(),
              missing: missing,
              error: missing ? missing + ' of ' + files.length + ' result files could not be loaded'
                : models.size ? '' : 'no 4.1 submissions found',
            };
          }
          var chunk = files.slice(i, i + concurrency);
          return Promise.all(chunk.map(load)).then(function (results) {
            results.forEach(function (json) {
              if (!json || json.leaderboard !== '4-1-0') return;
              var acc = json.metrics && json.metrics.accuracy != null ? parseFloat(json.metrics.accuracy) : null;
              if (acc == null || !isFinite(acc)) return;
              var label = json.metadata && json.metadata.model_display && json.metadata.model_display.label;
              if (!label) return;
              label = String(label).trim();
              if (!label) return;
              var canon = canonicalName('tbench', label);
              noteDisplay(canon, label, 'tbench');
              var cur = models.get(canon);
              if (cur == null || acc > cur) models.set(canon, acc);
            });
            return nextChunk(i + concurrency);
          });
        })(0);
      });
  }

  // ARC-AGI (ARC Prize) — abstract reasoning in novel interactive environments.
  // ARC Prize publishes one pre-joined JSON per benchmark generation
  // (/media/data/leaderboard/<version>.json, regenerated on site deployments);
  // there is no global score across ARC-AGI-1/2/3. The files have no CORS
  // headers, so they are read through the public r.jina.ai relay (wrapper text
  // around the same JSON, no key). Only standard-harness rows on the
  // "*_Semi_Private" dataset are kept; "provider-adapter" runs are third-party
  // harnesses. Each model keeps its best reasoning-effort score, scaled 0–100.
  // To pick up a future ARC-AGI-4 without code changes, the next version
  // (v4, v5, …) is probed once a day and used instead when it exists.
  function applyArcVersionLabel(version) {
    var n = String(version || '').replace(/^v/i, '');
    if (!/^\d+$/.test(n)) return;
    SOURCES.forEach(function (s) {
      if (s.id !== 'arc') return;
      s.name = 'ARC-AGI-' + n + ' (ARC Prize)';
      s.short = 'ARC-AGI-' + n;
      s.label = 'ARC-AGI-' + n;
    });
  }

  var ARC_JSON_BASE = 'https://arcprize.org/media/data/leaderboard/';
  var ARC_RELAY_URL = 'https://r.jina.ai/';
  var ARC_BASELINE_VERSION = 'v3';
  var ARC_VERSION_KEY = 'neutral-ai-index-arc-version';
  var ARC_PROBE_TTL_MS = 24 * 60 * 60 * 1000;

  function parseArcLeaderboard(version, text) {
    var result = { models: new Map(), datasetId: '', generatedAt: '' };
    text = String(text || '');
    var start = text.indexOf('{');
    var end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return result;
    var json;
    try { json = JSON.parse(text.slice(start, end + 1)); } catch (e) { return result; }
    var rows = json && json.evaluations;
    if (!Array.isArray(rows) || !rows.length) return result;
    var datasetId = '';
    if (Array.isArray(json.datasets)) {
      for (var d = 0; d < json.datasets.length; d++) {
        var id = json.datasets[d] && json.datasets[d].id;
        if (id && /_Semi_Private$/i.test(String(id))) { datasetId = String(id); break; }
      }
    }
    if (!datasetId) datasetId = version + '_Semi_Private';
    result.datasetId = datasetId;
    result.generatedAt = json.generatedAt || '';
    rows.forEach(function (row) {
      if (!row || row.datasetId !== datasetId) return;
      if (/provider-adapter/i.test(String(row.modelId || ''))) return;
      if (typeof row.score !== 'number' || !isFinite(row.score)) return;
      var name = row.modelDisplayName ? String(row.modelDisplayName).trim() : '';
      if (!name) return;
      var score = row.score <= 1 ? row.score * 100 : row.score;
      var canon = canonicalName('arc', name);
      noteDisplay(canon, name, 'arc');
      var cur = result.models.get(canon);
      if (cur == null || score > cur) result.models.set(canon, score);
    });
    return result;
  }

  function readArcVersion() {
    try {
      var raw = localStorage.getItem(ARC_VERSION_KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (v && /^v\d+$/.test(String(v.version || ''))) return v;
    } catch (e) { /* ignore */ }
    return null;
  }

  function saveArcVersion(version) {
    try {
      localStorage.setItem(ARC_VERSION_KEY, JSON.stringify({ version: version, ts: Date.now() }));
    } catch (e) { /* ignore */ }
  }

  function nextArcVersion(version) {
    var m = /^v(\d+)$/.exec(String(version || ''));
    return m ? 'v' + (parseInt(m[1], 10) + 1) : null;
  }

  function fetchArcVersion(version) {
    return fetchText(ARC_RELAY_URL + ARC_JSON_BASE + version + '.json').then(function (text) {
      return parseArcLeaderboard(version, text);
    });
  }

  function arcFallback(error) {
    var models = new Map();
    FALLBACK_ARC.forEach(function (entry) {
      var key = canonicalName('arc', entry.model);
      noteDisplay(key, entry.model, 'arc');
      var cur = models.get(key);
      if (cur == null || entry.score > cur) models.set(key, entry.score);
    });
    return {
      ok: false,
      error: error || 'live source unavailable',
      models: models,
      fallback: true,
      fallbackDate: FALLBACK_ARC_DATE,
    };
  }

  function fetchArc() {
    var saved = readArcVersion();
    var current = saved ? saved.version : ARC_BASELINE_VERSION;
    var fresh = !!(saved && saved.ts && (Date.now() - saved.ts) < ARC_PROBE_TTL_MS);
    var probe = fresh ? null : nextArcVersion(current);
    var order = [];
    if (probe) order.push(probe);
    if (order.indexOf(current) < 0) order.push(current);
    var lastErr = null;
    return (function tryVersion(i) {
      if (i >= order.length) {
        return arcFallback(lastErr ? lastErr.message : 'live leaderboard returned no data');
      }
      var version = order[i];
      return fetchArcVersion(version).then(function (res) {
        if (res.models.size > 0) {
          if (!saved || probe || version !== current) saveArcVersion(version); // probed: wait a day
          applyArcVersionLabel(version);
          return { ok: true, models: res.models, ts: Date.now(), version: version };
        }
        lastErr = new Error('no data in ' + version + ' leaderboard');
        return tryVersion(i + 1);
      }, function (e) {
        lastErr = e;
        return tryVersion(i + 1);
      });
    })(0);
  }

  // MathArena (SRI Lab, ETH Zurich) — ArXivMath "Overall": final-answer questions
  // drawn from arXiv papers of the last three months. The official table is an
  // HTML fragment inside JSON without CORS headers, so it is read through the
  // public r.jina.ai relay, which strips the tags and keeps one cell per line:
  // rank, model, provider, accuracy. Models not run on every month are "N/A" in
  // the official ranking and stay uncovered here.
  var MATH_TABLE_URL = 'https://matharena.ai/competition_tables/overall--arxivmath';

  function parseMathArena(text) {
    var models = new Map();
    text = String(text || '');
    var start = text.indexOf('{');
    var end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return models;
    var json;
    try { json = JSON.parse(text.slice(start, end + 1)); } catch (e) { return models; }
    var cells = String((json && json.table) || '').split('\n')
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
    for (var i = 0; i + 3 < cells.length; i++) {
      var acc = /^(\d+(?:\.\d+)?)%/.exec(cells[i + 3]);
      if (!acc || !/^\d+$/.test(cells[i])) continue;
      var name = cells[i + 1];
      var score = parseFloat(acc[1]);
      var canon = canonicalName('matharena', name);
      noteDisplay(canon, name, 'matharena');
      var cur = models.get(canon);
      if (cur == null || score > cur) models.set(canon, score);
    }
    return models;
  }

  function mathFallback(error) {
    var models = new Map();
    FALLBACK_MATH.forEach(function (entry) {
      var key = canonicalName('matharena', entry.model);
      noteDisplay(key, entry.model, 'matharena');
      models.set(key, entry.score);
    });
    return {
      ok: false,
      error: error,
      models: models,
      fallback: true,
      fallbackDate: FALLBACK_MATH_DATE,
    };
  }

  function fetchMathArena() {
    return fetchText(ARC_RELAY_URL + MATH_TABLE_URL).then(function (text) {
      var models = parseMathArena(text);
      if (models.size > 0) return { ok: true, models: models, ts: Date.now() };
      return mathFallback('live leaderboard returned no data');
    }, function () {
      return mathFallback('live source unavailable (network/CORS)');
    });
  }

  // SWE-sweep (Meta, Harvard, UW, Stanford) — find and fix unreported bugs in 100
  // real repositories. The leaderboard is a static HTML table without CORS
  // headers, so it is read through the public r.jina.ai relay. The relay must
  // return raw HTML: its default text output drops the rows hidden behind
  // "Show all". Each model keeps its best reasoning-effort score, scaled 0–100.
  var SWEEP_URL = 'https://swesweep.com/';

  // SWE-sweep omits the brand: "Astra 6.2" is GPT-6.2 Astra, "Opus 5.5" is
  // Claude Opus 5.5. A rule rather than aliases, so new versions match too.
  function sweepName(raw) {
    return String(raw).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^(Astra|Sol|Terra|Luna) (\d[\d.]*)$/, 'GPT-$2 $1')
      .replace(/^(Opus|Sonnet|Haiku|Fable)\b/, 'Claude $1');
  }

  function parseSweep(text) {
    var models = new Map();
    var doc = new DOMParser().parseFromString(String(text || ''), 'text/html');
    doc.querySelectorAll('tr[data-row]').forEach(function (row) {
      var nameEl = row.querySelector('.model-name');
      var scoreEl = row.querySelector('.resolved-highlight');
      if (!nameEl || !scoreEl) return;
      var name = sweepName(nameEl.textContent);
      var score = parseFloat(scoreEl.getAttribute('data-val')) * 100; // fraction of bugs resolved
      if (!name || !isFinite(score)) return;
      var canon = canonicalName('swesweep', name);
      noteDisplay(canon, name, 'swesweep');
      var cur = models.get(canon);
      if (cur == null || score > cur) models.set(canon, score);
    });
    return models;
  }

  function sweepFallback(error) {
    var models = new Map();
    FALLBACK_SWEEP.forEach(function (entry) {
      var key = canonicalName('swesweep', entry.model);
      noteDisplay(key, entry.model, 'swesweep');
      models.set(key, entry.score);
    });
    return {
      ok: false,
      error: error,
      models: models,
      fallback: true,
      fallbackDate: FALLBACK_SWEEP_DATE,
    };
  }

  function fetchSweep() {
    return fetchText(ARC_RELAY_URL + SWEEP_URL, { 'X-Return-Format': 'html' }).then(function (text) {
      var models = parseSweep(text);
      if (models.size > 0) return { ok: true, models: models, ts: Date.now() };
      return sweepFallback('live leaderboard returned no data');
    }, function () {
      return sweepFallback('live source unavailable (network/CORS)');
    });
  }

  // Keep each model's best score. Rounding drops floating-point noise, so real
  // ties stay ties.
  function addBest(models, sourceId, name, score) {
    if (!name || !isFinite(score)) return;
    var canon = canonicalName(sourceId, name);
    var value = Math.round(score * 100) / 100;
    noteDisplay(canon, name, sourceId);
    var cur = models.get(canon);
    if (cur == null || value > cur) models.set(canon, value);
  }

  // Live scores, or the dated snapshot when the fetch or the parsing fails.
  function fetchWithSnapshot(sourceId, url, headers, parse, snapshot, date) {
    function fallback(error) {
      var models = new Map();
      snapshot.forEach(function (entry) { addBest(models, sourceId, entry.model, entry.score); });
      return { ok: false, error: error, models: models, fallback: true, fallbackDate: date };
    }
    return fetchText(url, headers).then(function (text) {
      var models = parse(text);
      if (models.size > 0) return { ok: true, models: models, ts: Date.now() };
      return fallback('live leaderboard returned no data');
    }).catch(function () {
      return fallback('live source unavailable (network/CORS)');
    });
  }

  // Epoch AI publishes one CSV per benchmark (scores 0–1) without CORS headers, so
  // it is read through the r.jina.ai relay. The relay must return HTML (the CSV
  // inside a <pre>): its other formats drop the line breaks.
  var EPOCH_DATA = 'https://epoch.ai/data/';

  function parseEpochCsv(text, sourceId, scoreColumn) {
    var models = new Map();
    var pre = new DOMParser().parseFromString(String(text || ''), 'text/html').querySelector('pre');
    var rows = parseCsv(pre ? pre.textContent : '');
    if (rows.length < 2) return models;
    var nameCol = rows[0].indexOf('Model');
    var scoreCol = rows[0].indexOf(scoreColumn);
    var statusCol = rows[0].indexOf('Status');
    if (nameCol < 0 || scoreCol < 0) return models;
    rows.slice(1).forEach(function (row) {
      if (statusCol >= 0 && row[statusCol] !== 'Success') return;
      addBest(models, sourceId, String(row[nameCol] || '').trim(), parseFloat(row[scoreCol]) * 100);
    });
    return models;
  }

  function fetchEpoch(sourceId, path, scoreColumn, snapshot, date) {
    return fetchWithSnapshot(sourceId, ARC_RELAY_URL + EPOCH_DATA + path, { 'X-Return-Format': 'html' },
      function (text) { return parseEpochCsv(text, sourceId, scoreColumn); }, snapshot, date);
  }

  // CritPt v2 (Argonne, UIUC) — unpublished research-level physics problems, run by
  // Artificial Analysis and graded by the authors' server. Read from Epoch's copy.
  function fetchCritpt() {
    return fetchEpoch('critpt', 'external_benchmarks/critpt_v2.csv', 'Accuracy', FALLBACK_CRITPT, FALLBACK_CRITPT_DATE);
  }

  // Chess Puzzles (Epoch AI) — find the single best move in generated positions.
  function fetchChess() {
    return fetchEpoch('chess', 'benchmark_runs/chess-puzzles.csv', 'Best score (across scorers)', FALLBACK_CHESS, FALLBACK_CHESS_DATE);
  }

  // Terminal-Bench-Science (Stanford) — research workflows checked by tests, run by
  // Vals AI. The scores are embedded in the page, which sends CORS headers. Values
  // are serialized as [0, value] and models as "provider/model".
  function parseTbSci(text) {
    var models = new Map();
    var decoded = String(text || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    var start = decoded.indexOf('"tasks":[0,{"overall":');
    if (start < 0) return models;
    var re = /"[\w.-]+\/([^"]+)":\[0,\{"accuracy":\[0,([\d.]+)\]/g;
    var seen = {};
    var m;
    re.lastIndex = start;
    while ((m = re.exec(decoded))) {
      if (hasOwn(seen, m[1])) break; // the overall scores come first; stop at a sub-category
      seen[m[1]] = true;
      addBest(models, 'tbsci', m[1], parseFloat(m[2]));
    }
    return models;
  }

  function fetchTbSci() {
    return fetchWithSnapshot('tbsci', 'https://www.vals.ai/benchmarks/terminal-bench-science', {},
      parseTbSci, FALLBACK_TBSCI, FALLBACK_TBSCI_DATE);
  }

  // ---------------- prices (OpenRouter public model list) ----------------

  function priceEntry(id, name, created, pin, pout) {
    return {
      id: String(id),
      name: String(name),
      created: Number(created) || 0,
      pin: Number(pin),     // USD per 1M input tokens
      pout: Number(pout),   // USD per 1M output tokens
    };
  }

  // Normalized keys under which an OpenRouter entry can be found:
  // the slug after the vendor prefix and the display name without "Vendor: ".
  function priceKeys(id, name) {
    var slug = String(id || '').split('/').slice(1).join('/') || String(id || '');
    var short = String(name || '').replace(/^[^:]+:\s*/, '');
    var out = [];
    [norm(slug), norm(short)].forEach(function (k) {
      if (k && out.indexOf(k) < 0) out.push(k);
    });
    return out;
  }

  function parseOpenRouter(json) {
    var rows = json && json.data;
    if (!Array.isArray(rows)) return [];
    var out = [];
    rows.forEach(function (m) {
      if (!m || !m.id) return;
      var id = String(m.id);
      // Skip routing aliases (~vendor/model-latest) and variants (:free, :batch, :tee, …).
      if (id.charAt(0) === '~' || id.indexOf(':') >= 0) return;
      var outs = m.architecture && m.architecture.output_modalities;
      if (Array.isArray(outs) && outs.indexOf('text') < 0) return;
      var p = parseFloat(m.pricing && m.pricing.prompt);
      var c = parseFloat(m.pricing && m.pricing.completion);
      // Negative = variable/router pricing; 0/0 = free router or per-request media model.
      if (!isFinite(p) || !isFinite(c) || p < 0 || c < 0 || (p === 0 && c === 0)) return;
      out.push(priceEntry(id, m.name || id, m.created, p * 1e6, c * 1e6));
    });
    return out;
  }

  function priceSnapshot(error) {
    var entries = FALLBACK_PRICES.map(function (row) {
      return priceEntry('snapshot/' + row[0].replace(/ /g, '-'), row[0], 0, row[1], row[2]);
    });
    return {
      ok: false,
      error: error || 'live source unavailable',
      entries: entries,
      fallback: true,
      fallbackDate: FALLBACK_PRICES_DATE,
    };
  }

  function fetchPrices() {
    return fetchJson(PRICE_SOURCE.api).then(function (json) {
      var entries = parseOpenRouter(json);
      if (entries.length) return { ok: true, entries: entries, ts: Date.now() };
      return priceSnapshot('live price list returned no usable models');
    }, function (e) {
      return priceSnapshot(e && e.message ? 'live source unavailable (' + e.message + ')' : 'live source unavailable');
    });
  }

  // ---------------- output speed (Artificial Analysis) ----------------

  function median(values) {
    var v = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  // The page embeds one record per model and reasoning effort. A model's speed is
  // the median over its efforts. Models they no longer track are simply absent.
  function parseSpeeds(text) {
    var byModel = new Map();
    String(text || '').replace(/&quot;/g, '"').replace(/\\"/g, '"').split('"release":{').slice(1).forEach(function (block) {
      var name = /^"slug":"[^"]*","name":"([^"]+)"/.exec(block);
      var speed = /"outputSpeed":([\d.]+)/.exec(block);
      if (!name || !speed || !(parseFloat(speed[1]) > 0)) return;
      var canon = canonicalName('speed', name[1]);
      if (!byModel.has(canon)) byModel.set(canon, []);
      byModel.get(canon).push(parseFloat(speed[1]));
    });
    var models = new Map();
    byModel.forEach(function (values, canon) { models.set(canon, Math.round(median(values))); });
    return models;
  }

  function speedResult(models, extra) {
    var out = { ok: true, models: models, ts: Date.now(), usable: models.size > 0 };
    Object.keys(extra || {}).forEach(function (k) { out[k] = extra[k]; });
    out.status = sourceStatus(out);
    return out;
  }

  function cachedSpeeds() {
    try {
      var c = JSON.parse(localStorage.getItem(SPEED_CACHE_KEY));
      if (c && Array.isArray(c.models) && c.models.length) {
        return speedResult(new Map(c.models), { ts: c.ts, fromCache: true });
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  // Direct read first (they usually allow CORS), then the relay, then whichever is
  // newer: the last successful fetch or the dated snapshot.
  function fetchSpeeds() {
    function read(url, headers) {
      return fetchText(url, headers).then(function (text) {
        var models = parseSpeeds(text);
        if (!models.size) throw new Error('no data');
        return models;
      });
    }
    return read(SPEED_SOURCE.url).catch(function () {
      return read(ARC_RELAY_URL + SPEED_SOURCE.url, { 'X-Return-Format': 'html' });
    }).then(function (models) {
      var live = speedResult(models);
      try {
        localStorage.setItem(SPEED_CACHE_KEY, JSON.stringify({ ts: live.ts, models: Array.from(models.entries()) }));
      } catch (e) { /* ignore */ }
      return live;
    }, function () {
      var saved = cachedSpeeds();
      var snapshotTs = Date.parse(FALLBACK_SPEEDS_DATE);
      if (saved && saved.ts >= snapshotTs) return saved;
      return speedResult(new Map(FALLBACK_SPEEDS.map(function (row) { return [canonicalName('speed', row[0]), row[1]]; })),
        { ok: false, ts: snapshotTs, fallback: true, fallbackDate: FALLBACK_SPEEDS_DATE });
    });
  }

  function buildPriceLookup(entries) {
    var byKey = new Map();
    var byId = new Map();
    (entries || []).forEach(function (e) {
      if (!e || !isFinite(e.pin) || !isFinite(e.pout)) return;
      byId.set(e.id, e);
      priceKeys(e.id, e.name).forEach(function (k) {
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(e);
      });
    });
    return { byKey: byKey, byId: byId };
  }

  function newest(hits) {
    if (!hits || !hits.length) return null;
    var best = hits[0];
    for (var i = 1; i < hits.length; i++) {
      if ((hits[i].created || 0) > (best.created || 0)) best = hits[i];
    }
    return best;
  }

  // Match a canonical benchmark name to an OpenRouter price entry:
  // exact normalized key, then trailing ".0" drop (Muse Wonder 1.0 → muse-wonder),
  // explicit alias, then a unique slug carrying a size/date qualifier.
  function lookupPrice(lookup, canon) {
    if (!lookup) return null;
    var hit = newest(lookup.byKey.get(canon));
    if (hit) return hit;
    if (canon.length > 4 && canon.slice(-4) === ' 1 0') {
      hit = newest(lookup.byKey.get(canon.slice(0, -4)));
      if (hit) return hit;
    }
    if (hasOwn(PRICE_ALIASES, canon)) {
      hit = lookup.byId.get(PRICE_ALIASES[canon]);
      if (hit) return hit;
    }
    var found = null;
    var multiple = false;
    lookup.byKey.forEach(function (hits, key) {
      if (multiple || key.indexOf(canon + ' ') !== 0) return;
      var rest = key.slice(canon.length + 1);
      if (!/^(\d+[bm](\s+a\d+b)?|\d{4,8})(\s|$)/.test(rest)) return;
      var e = newest(hits);
      if (!e) return;
      if (found && found.id !== e.id) { multiple = true; return; }
      found = e;
    });
    return multiple ? null : found;
  }

  // ---------------- aggregation ----------------

  function mean(values) {
    var sum = 0;
    values.forEach(function (v) { sum += v; });
    return sum / values.length;
  }

  // Position of v inside values, 0 (last) to 100 (first); ties share the middle.
  function percentile(values, v) {
    if (values.length < 2) return 50;
    var below = 0;
    var equal = 0;
    values.forEach(function (x) {
      if (x < v) below++;
      else if (x === v) equal++;
    });
    return (below + (equal - 1) / 2) / (values.length - 1) * 100;
  }

  // Equal-weight index from finishing orders (equipercentile equating).
  //
  // On each benchmark, the best participant earns the general level of the
  // strongest participant, the second best that of the second strongest, and so
  // on; tied scores share the average. The index is the plain mean of those
  // points, and the general level is the model's percentile in the index, so
  // both are refined together until they stop moving.
  //  - Score gaps are ignored: a very spread board (ARC-AGI-3) and a very
  //    tight one carry exactly the same weight.
  //  - A benchmark hands out the level of its own participants, no more, no
  //    less: skipping an easy or a hard one is neither a penalty nor a bonus.
  //
  // boards: one Map(canon -> raw score) per benchmark, ranked models only.
  // Returns Map(canon -> index 0–100).
  function equalWeightIndex(canons, boards) {
    var used = boards.filter(function (b) { return b.size > 0; }).map(function (b) {
      return { scores: b, order: Array.from(b.keys()).sort(function (x, y) { return b.get(y) - b.get(x); }) };
    });

    function average(points) {
      var out = new Map();
      canons.forEach(function (canon) {
        out.set(canon, mean(points.filter(function (p) { return p.has(canon); })
          .map(function (p) { return p.get(canon); })));
      });
      return out;
    }

    function award(index) {
      var all = Array.from(index.values());
      var level = new Map();
      canons.forEach(function (canon) { level.set(canon, percentile(all, index.get(canon))); });
      return used.map(function (b) {
        var levels = b.order.map(function (canon) { return level.get(canon); })
          .sort(function (x, y) { return y - x; });
        var points = new Map();
        for (var i = 0; i < b.order.length;) {
          var j = i;
          while (j < b.order.length && b.scores.get(b.order[j]) === b.scores.get(b.order[i])) j++;
          var shared = mean(levels.slice(i, j));
          for (; i < j; i++) points.set(b.order[i], shared);
        }
        return points;
      });
    }

    // Start from the plain percentile on each benchmark, then refine. Moving
    // halfway at each step keeps the loop from oscillating; it settles in ~30.
    var index = average(used.map(function (b) {
      var values = Array.from(b.scores.values());
      var points = new Map();
      b.scores.forEach(function (s, canon) { points.set(canon, percentile(values, s)); });
      return points;
    }));
    for (var step = 0; step < 400; step++) {
      var target = average(award(index));
      var shift = 0;
      var next = new Map();
      canons.forEach(function (canon) {
        var v = (index.get(canon) + target.get(canon)) / 2;
        shift = Math.max(shift, Math.abs(v - index.get(canon)));
        next.set(canon, v);
      });
      index = next;
      if (shift < 1e-6) break;
    }
    return average(award(index));
  }

  function compute(perSource, minCoverage) {
    var ids = SOURCES.map(function (s) { return s.id; });

    // Active benchmarks = sources with usable data this round (live, dated
    // fallback snapshot, or preserved cache). A source that is completely down
    // does not count in N and therefore does not penalize eligibility.
    var activeIds = ids.filter(function (id) {
      var src = perSource[id];
      return !!(src && src.usable && src.models && src.models.size > 0);
    });
    var activeN = activeIds.length;

    // Eligibility: a model must be evaluated on at least DEFAULT_COVERAGE active
    // benchmarks (or all of them if fewer sources are active). This keeps a couple
    // of strong scores from topping the index without ever treating a missing
    // benchmark as a zero. In low-coverage mode (experimental), minCoverage
    // drops to 1 so models evaluated on fewer benchmarks are included too.
    var requiredCoverage = activeN > 0 ? Math.min(activeN, DEFAULT_COVERAGE) : 0;
    var effectiveCoverage = minCoverage != null ? minCoverage : requiredCoverage;

    var names = new Set();
    ids.forEach(function (id) {
      var src = perSource[id];
      if (src && src.models) src.models.forEach(function (_, k) { names.add(k); });
    });

    var ranking = [];
    var evaluated = 0;
    names.forEach(function (canon) {
      var present = [];
      ids.forEach(function (id) {
        var src = perSource[id];
        if (src && src.usable && src.models && src.models.has(canon)) present.push(id);
      });
      if (!present.length) return;
      evaluated++;
      if (present.length < effectiveCoverage) return;

      ranking.push({
        canon: canon,
        coverage: present.length,
        present: present,
        missing: ids.filter(function (i) { return present.indexOf(i) < 0; }),
        index: 0,
      });
    });

    // Only ranked models are compared with each other, so an old or barely
    // tested model can never shift the scale. Missing benchmarks are excluded
    // (never counted as 0, never guessed) and shown as —.
    if (ranking.length) {
      var boards = activeIds.map(function (id) {
        var board = new Map();
        ranking.forEach(function (entry) {
          if (entry.present.indexOf(id) >= 0) board.set(entry.canon, perSource[id].models.get(entry.canon));
        });
        return board;
      });
      var index = equalWeightIndex(ranking.map(function (entry) { return entry.canon; }), boards);
      // Drop floating-point noise so exact ties reach the coverage tie-break.
      ranking.forEach(function (entry) { entry.index = Math.round(index.get(entry.canon) * 1e6) / 1e6; });
    }
    ranking.sort(function (a, b) {
      return b.index - a.index || b.coverage - a.coverage || a.canon.localeCompare(b.canon);
    });
    return {
      ranking: ranking,
      activeN: activeN,
      requiredCoverage: effectiveCoverage,
      evaluated: evaluated,
    };
  }

  // Compute the ranking and attach the matching price entry to each model.
  function computeState(perSource, prices) {
    // minCoverageBenchmarks is an absolute benchmark count (1 to N), clamped to
    // the number of active benchmarks this round.
    var activeCount = SOURCES.filter(function (s) {
      var src = perSource[s.id];
      return !!(src && src.usable && src.models && src.models.size > 0);
    }).length;
    var minCoverage = Math.min(minCoverageBenchmarks, activeCount);
    if (minCoverage < 1) minCoverage = 1;
    var computed = compute(perSource, minCoverage);
    var lookup = buildPriceLookup(prices && prices.usable ? prices.entries : null);
    computed.ranking.forEach(function (entry) {
      entry.price = lookupPrice(lookup, entry.canon);
    });
    return {
      perSource: perSource,
      prices: prices || null,
      ranking: computed.ranking,
      activeN: computed.activeN,
      requiredCoverage: computed.requiredCoverage,
      evaluated: computed.evaluated,
      note: '',
    };
  }

  // ---------------- cache ----------------

  function loadCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || typeof c !== 'object' || !c.perSource) return null;
      return c;
    } catch (e) { return null; }
  }

  function saveCache(perSource, prices) {
    try {
      var out = {};
      SOURCES.forEach(function (s) {
        var src = perSource[s.id];
        if (!src) return;
        out[s.id] = {
          ok: !!src.ok,
          models: src.models ? Array.from(src.models.entries()) : [],
          ts: src.ts,
          error: src.error || null,
          fallback: !!src.fallback,
          fallbackDate: src.fallbackDate || null,
          missing: src.missing || 0,
        };
      });
      var priceOut = null;
      if (prices && prices.usable && prices.entries && prices.entries.length) {
        priceOut = {
          ok: !!prices.ok,
          entries: prices.entries.map(function (e) { return [e.id, e.name, e.created || 0, e.pin, e.pout]; }),
          ts: prices.ts,
          error: prices.error || null,
          fallback: !!prices.fallback,
          fallbackDate: prices.fallbackDate || null,
        };
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        ts: Date.now(),
        perSource: out,
        prices: priceOut,
        display: DISPLAY,
        displayRank: DISPLAY_RANK,
      }));
    } catch (e) { /* ignore quota / privacy-mode errors */ }
  }

  function rebuildPerSourceFromCache(cached) {
    var perSource = {};
    SOURCES.forEach(function (s) {
      var c = cached[s.id];
      if (!c) return;
      var models = new Map();
      (c.models || []).forEach(function (e) {
        if (Array.isArray(e) && e.length >= 2 && e[0] != null && isFinite(e[1])) {
          models.set(e[0], e[1]);
        }
      });
      var usable = models.size > 0;
      var src = {
        ok: !!c.ok,
        models: models,
        ts: c.ts,
        error: c.error,
        fallback: !!c.fallback,
        fallbackDate: c.fallbackDate,
        usable: usable,
        fromCache: true,
      };
      src.status = sourceStatus(src);
      perSource[s.id] = src;
    });
    return perSource;
  }

  function rebuildPricesFromCache(cached) {
    var c = cached && cached.prices;
    if (!c || !Array.isArray(c.entries) || !c.entries.length) return null;
    var entries = [];
    c.entries.forEach(function (row) {
      if (!Array.isArray(row) || row.length < 5) return;
      var e = priceEntry(row[0], row[1], row[2], row[3], row[4]);
      if (isFinite(e.pin) && isFinite(e.pout) && e.pin >= 0 && e.pout >= 0) entries.push(e);
    });
    if (!entries.length) return null;
    var prices = {
      ok: !!c.ok,
      entries: entries,
      ts: c.ts || Date.now(),
      error: c.error || null,
      fallback: !!c.fallback,
      fallbackDate: c.fallbackDate || null,
      usable: true,
      fromCache: true,
    };
    prices.status = sourceStatus(prices);
    return prices;
  }

  // ---------------- state & view wiring ----------------

  var state = {
    perSource: {},
    prices: null,
    ranking: [],
    activeN: 0,
    requiredCoverage: 0,
    evaluated: 0,
    note: '',
  };

  function loadView() {
    try {
      var v = localStorage.getItem(VIEW_KEY);
      if (v === 'table' || v === 'chart' || v === 'bars') return v;
    } catch (e) { /* ignore */ }
    return 'table';
  }

  function loadSort() {
    try {
      var v = localStorage.getItem(SORT_KEY);
      if (v && hasOwn(SORTS, v)) return v;
    } catch (e) { /* ignore */ }
    return 'index';
  }

  function saveSort(v) {
    try { localStorage.setItem(SORT_KEY, v); } catch (e) { /* ignore */ }
  }

  function saveView(v) {
    try { localStorage.setItem(VIEW_KEY, v); } catch (e) { /* ignore */ }
  }

  function loadFlag(key, dflt) {
    try {
      var v = localStorage.getItem(key);
      if (v === '0') return false;
      if (v === '1') return true;
    } catch (e) { /* ignore */ }
    return dflt;
  }

  function saveFlag(key, val) {
    try { localStorage.setItem(key, val ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  function loadInt(key, dflt) {
    try {
      var v = parseInt(localStorage.getItem(key), 10);
      if (!isNaN(v)) return v;
    } catch (e) { /* ignore */ }
    return dflt;
  }

  function saveInt(key, val) {
    try { localStorage.setItem(key, String(val)); } catch (e) { /* ignore */ }
  }

  function eachEl(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  var view = loadView();
  var sortMode = loadSort();
  var speeds = null;
  var showPareto = loadFlag(PARETO_KEY, true);
  var minCoverageBenchmarks = loadInt(MINCOV_KEY, DEFAULT_COVERAGE);
  if (minCoverageBenchmarks < 1 || minCoverageBenchmarks > N) minCoverageBenchmarks = DEFAULT_COVERAGE;
  var resizeRaf = 0;
  var loading = false; // first visit: nothing cached, sources still coming in

  function emptyText() {
    if (loading) return 'Loading live data…';
    if (!state.activeN) return 'No benchmark data is available right now. Try Refresh in a moment.';
    return 'No model was tested on ' + state.requiredCoverage + ' or more of the ' + state.activeN +
      ' active benchmarks. Lower the minimum coverage to see more.';
  }

  // ---------------- sorting ----------------

  function speedOf(entry) {
    var v = speeds && speeds.usable ? speeds.models.get(entry.canon) : null;
    return v == null ? null : v;
  }

  // The ranked models in the chosen order, as { entry, score, parts }. Price and
  // speed count by rank among the ranked models, like the benchmarks. A model
  // without a price or a speed gets no score and goes last: never 0, never a guess.
  function sortedListing() {
    var needs = SORTS[sortMode].needs;
    var data = {
      price: state.ranking.map(function (e) { return e.price ? -blendedPrice(e.price) : null; }),
      speed: state.ranking.map(speedOf),
    };
    var rows = state.ranking.map(function (entry, i) {
      var parts = { index: entry.index };
      var complete = true;
      needs.forEach(function (k) {
        if (data[k][i] == null) { complete = false; return; }
        parts[k] = percentile(data[k].filter(function (v) { return v != null; }), data[k][i]);
      });
      var values = Object.keys(parts).map(function (k) { return parts[k]; });
      return { entry: entry, parts: parts, score: complete ? mean(values) : null };
    });
    if (needs.length) {
      rows.sort(function (a, b) {
        if (a.score == null || b.score == null) return (a.score == null) - (b.score == null) || b.entry.index - a.entry.index;
        return b.score - a.score || b.entry.index - a.entry.index;
      });
    }
    return rows;
  }

  function scoreTitle(row) {
    if (row.score == null) return 'No ' + SORTS[sortMode].needs.filter(function (k) { return row.parts[k] == null; }).join(' or ') + ' data, so not ranked in this order';
    var names = { index: 'index', price: 'price rank', speed: 'speed rank' };
    var keys = Object.keys(row.parts);
    if (keys.length < 2) return '';
    return 'Average of ' + keys.map(function (k) { return names[k] + ' ' + row.parts[k].toFixed(1); }).join(', ');
  }

  // ---------------- chrome (status chips, summary, note) ----------------

  function renderChrome() {
    var perSource = state.perSource;
    var statusEl = $id('source-status');

    function addChip(label, url, status, title) {
      var span = document.createElement('span');
      span.className = 'src';
      span.title = title;
      var dot = document.createElement('span');
      dot.className = 'dot ' + status;
      span.appendChild(dot);
      if (url) {
        var a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = label;
        span.appendChild(a);
      } else {
        span.appendChild(document.createTextNode(label));
      }
      var st = document.createElement('span');
      st.className = status === 'live' ? 'st sr-only' : 'st';
      st.textContent = status;
      span.appendChild(st);
      statusEl.appendChild(span);
    }

    statusEl.innerHTML = '';
    var bestTs = 0;
    SOURCES.forEach(function (s) {
      var src = perSource[s.id];
      var status = !src && loading ? 'loading' : sourceStatus(src);
      var detail = s.name + ' — ' + status;
      if (status === 'cached' && src && src.ts) detail += ' (from ' + fmtDate(src.ts) + ')';
      if (status === 'snapshot' && src && src.fallbackDate) detail += ' (dated ' + src.fallbackDate + ')';
      addChip(s.short, s.url, status, detail);
      if (src && src.usable && src.ts > bestTs) bestTs = src.ts;
    });
    var pr = state.prices;
    var pStatus = !pr && loading ? 'loading' : sourceStatus(pr);
    var pDetail = PRICE_SOURCE.name + ' — ' + pStatus;
    if (pStatus === 'cached' && pr && pr.ts) pDetail += ' (from ' + fmtDate(pr.ts) + ')';
    if (pStatus === 'snapshot' && pr && pr.fallbackDate) pDetail += ' (dated ' + pr.fallbackDate + ')';
    addChip(PRICE_SOURCE.short, PRICE_SOURCE.url, pStatus, pDetail);
    var sStatus = speeds ? speeds.status : 'loading';
    addChip(SPEED_SOURCE.short, SPEED_SOURCE.url, sStatus, SPEED_SOURCE.name + ' — ' + sStatus +
      (speeds && sStatus !== 'live' ? ' (from ' + fmtDate(speeds.ts) + ')' : ''));

    $id('updated').textContent = bestTs ? 'Updated ' + fmtDate(bestTs) : '';
    var summaryEl = $id('summary');
    if (state.ranking.length) {
      var evalCount = state.evaluated || state.ranking.length;
      summaryEl.textContent = state.ranking.length + ' of ' + evalCount + ' models ranked' +
        (state.activeN < N ? ' on ' + state.activeN + '/' + N + ' benchmarks' : '');
      summaryEl.title = 'Ranked models need at least ' + state.requiredCoverage + ' of ' + state.activeN +
        ' active benchmarks; missing benchmarks never count as zero.';
    } else {
      summaryEl.textContent = '';
      summaryEl.title = '';
    }

    var noteEl = $id('note');
    if (state.note) {
      noteEl.textContent = state.note;
      noteEl.hidden = false;
    } else {
      noteEl.textContent = '';
      noteEl.hidden = true;
    }
  }

  function syncViewChrome() {
    ['table', 'chart', 'bars'].forEach(function (name) {
      var el = $id('view-' + name);
      if (el) el.hidden = name !== view;
    });
    eachEl('[data-view]', function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-view') === view ? 'true' : 'false');
    });
    eachEl('[data-sort]', function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-sort') === sortMode ? 'true' : 'false');
    });
    var sortEl = $id('sort');
    if (sortEl) sortEl.hidden = view === 'chart'; // the chart already shows price against index
  }

  function render(next) {
    if (next) state = next;
    renderChrome();
    renderView();
  }

  function renderView() {
    syncViewChrome();
    if (view === 'table') renderTable();
    else if (view === 'chart') renderChart();
    else renderBars();
  }

  // ---------------- table view ----------------

  function renderTable() {
    var perSource = state.perSource;

    var head = $id('head');
    var headHtml =
      '<th class="rank" scope="col">#</th>' +
      '<th class="model" scope="col">Model</th>' +
      '<th class="index" scope="col" data-bench="index" title="' + (sortMode === 'index' ? 'Equal-weight index, 0–100' : 'Plain average of the index and the ranks on ' + SORTS[sortMode].needs.join(' and ') + ', 0–100') + '">' + SORTS[sortMode].label + '</th>' +
      '<th class="price" scope="col" title="Input / output price, USD per 1M tokens (OpenRouter)">$/1M</th>' +
      '<th class="speed" scope="col" title="Output speed, tokens per second (Artificial Analysis)">Tok/s</th>';
    SOURCES.forEach(function (s) {
      headHtml += '<th scope="col" data-bench="' + s.id + '" title="' + s.name + '">' + (s.label || s.name) + '</th>';
    });
    headHtml += '<th class="cov" scope="col" title="Benchmarks covered">Cov.</th>';
    head.innerHTML = headHtml;

    var rows = $id('rows');
    rows.innerHTML = '';
    var listing = sortedListing().slice(0, DISPLAY_LIMIT);
    if (!listing.length && loading) {
      for (var sk = 0; sk < 10; sk++) {
        var trSk = document.createElement('tr');
        trSk.className = 'skeleton';
        trSk.innerHTML = '<td class="rank"></td><td class="model"><i></i></td><td><i></i></td>' +
          '<td colspan="' + (3 + SOURCES.length) + '"><i></i></td>';
        rows.appendChild(trSk);
      }
      return;
    }
    if (!listing.length) {
      var trEmpty = document.createElement('tr');
      var tdEmpty = document.createElement('td');
      tdEmpty.colSpan = 6 + SOURCES.length;
      tdEmpty.className = 'empty';
      tdEmpty.textContent = emptyText();
      trEmpty.appendChild(tdEmpty);
      rows.appendChild(trEmpty);
      return;
    }

    // Best score of each benchmark among the ranked models, shown in bold.
    var top = {};
    SOURCES.forEach(function (s) {
      var src = perSource[s.id];
      if (!src || !src.usable) return;
      state.ranking.forEach(function (e) {
        var v = src.models.get(e.canon);
        if (v != null && (top[s.id] == null || v > top[s.id])) top[s.id] = v;
      });
    });

    listing.forEach(function (row, i) {
      var entry = row.entry;
      var tr = document.createElement('tr');

      var rankTd = document.createElement('td');
      rankTd.className = 'rank' + (i < 3 && row.score != null ? ' top' : '');
      rankTd.textContent = row.score == null ? '—' : i + 1;
      tr.appendChild(rankTd);

      var missingNames = entry.missing.map(function (id) {
        var s = SOURCES.find(function (x) { return x.id === id; });
        return s ? s.name : id;
      });

      var modelTd = document.createElement('td');
      modelTd.className = 'model';
      modelTd.title = DISPLAY[entry.canon] || entry.canon;
      var nameSpan = document.createElement('span');
      nameSpan.className = 'm-name';
      nameSpan.textContent = DISPLAY[entry.canon] || entry.canon;
      modelTd.appendChild(nameSpan);
      tr.appendChild(modelTd);

      var indexTd = document.createElement('td');
      indexTd.className = 'index';
      indexTd.setAttribute('data-bench', 'index');
      var pct = Math.max(0, Math.min(100, row.score || 0));
      indexTd.title = scoreTitle(row);
      var vSpan = document.createElement('span');
      vSpan.className = 'v';
      vSpan.textContent = row.score == null ? '—' : row.score.toFixed(1);
      if (sortMode !== 'index') {
        var sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = 'index ' + entry.index.toFixed(1);
      }
      var bar = document.createElement('div');
      bar.className = 'bar';
      var fill = document.createElement('i');
      fill.style.width = pct.toFixed(1) + '%';
      bar.appendChild(fill);
      indexTd.appendChild(vSpan);
      if (sub) indexTd.appendChild(sub);
      indexTd.appendChild(bar);
      tr.appendChild(indexTd);

      var priceTd = document.createElement('td');
      priceTd.className = 'price';
      if (entry.price) {
        var pv = document.createElement('span');
        pv.className = 'v';
        pv.textContent = fmtUsd(entry.price.pin) + ' / ' + fmtUsd(entry.price.pout);
        priceTd.appendChild(pv);
        priceTd.title = 'Input ' + fmtUsd(entry.price.pin) + ' · Output ' + fmtUsd(entry.price.pout) +
          ' per 1M tokens — blended ' + fmtUsd(blendedPrice(entry.price)) + ' (3:1)';
      } else {
        priceTd.className = 'price miss';
        priceTd.textContent = '—';
        priceTd.title = (state.prices && state.prices.usable) ? 'No price found on OpenRouter' : 'Pricing unavailable';
      }
      tr.appendChild(priceTd);

      var speed = speedOf(entry);
      var speedTd = document.createElement('td');
      speedTd.className = speed == null ? 'speed miss' : 'speed';
      speedTd.textContent = speed == null ? '—' : String(speed);
      if (speed == null) speedTd.title = 'No speed published by Artificial Analysis';
      tr.appendChild(speedTd);

      // per-benchmark raw scores
      SOURCES.forEach(function (s) {
        var td = document.createElement('td');
        td.setAttribute('data-bench', s.id);
        var src = perSource[s.id];
        var v = (src && src.usable && src.models && src.models.has(entry.canon)) ? src.models.get(entry.canon) : null;
        if (v == null) {
          td.className = 'miss';
          td.textContent = '—';
        } else {
          if (v === top[s.id]) { td.className = 'best'; td.title = 'Best score on ' + s.name; }
          td.innerHTML = '<span class="v">' + fmtScore(v) + '</span>';
        }
        tr.appendChild(td);
      });

      var covTd = document.createElement('td');
      covTd.className = 'cov';
      covTd.textContent = entry.coverage + '/' + N;
      covTd.title = missingNames.length ? 'Missing: ' + missingNames.join(', ') : 'All benchmarks covered';
      tr.appendChild(covTd);

      rows.appendChild(tr);
    });
  }

  // ---------------- bars view ----------------

  function renderBars() {
    var list = $id('bars');
    list.innerHTML = '';
    var listing = sortedListing().slice(0, DISPLAY_LIMIT);
    if (!listing.length) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = emptyText();
      list.appendChild(empty);
      return;
    }
    listing.forEach(function (row, i) {
      var entry = row.entry;
      var name = DISPLAY[entry.canon] || entry.canon;
      var li = document.createElement('li');

      var rank = document.createElement('span');
      rank.className = 'b-rank';
      rank.textContent = row.score == null ? '—' : i + 1;

      var nm = document.createElement('span');
      nm.className = 'b-name';
      nm.textContent = name;

      var track = document.createElement('span');
      track.className = 'b-track';
      var fill = document.createElement('i');
      fill.className = 'b-fill';
      fill.style.width = Math.max(0, Math.min(100, row.score || 0)).toFixed(1) + '%';
      track.appendChild(fill);

      var val = document.createElement('span');
      val.className = 'b-val';
      val.textContent = row.score == null ? '—' : row.score.toFixed(1);

      li.appendChild(rank);
      li.appendChild(nm);
      li.appendChild(track);
      li.appendChild(val);

      var parts = ['Index ' + entry.index.toFixed(1), entry.coverage + '/' + N + ' benchmarks'];
      if (entry.price) parts.push(fmtUsd(blendedPrice(entry.price)) + '/1M blended');
      if (speedOf(entry) != null) parts.push(speedOf(entry) + ' tokens/s');
      if (scoreTitle(row)) parts.push(scoreTitle(row));
      li.title = name + ' — ' + parts.join(' · ');
      list.appendChild(li);
    });
  }

  // ---------------- chart view (price × index, Pareto frontier) ----------------

  var SVG_NS = 'http://www.w3.org/2000/svg';

  function svgNode(name, attrs, text) {
    var el = document.createElementNS(SVG_NS, name);
    if (attrs) Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (text != null) el.textContent = text;
    return el;
  }

  function overlaps(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function niceStep(target) {
    var steps = [5, 10, 20, 25, 50];
    for (var i = 0; i < steps.length; i++) if (steps[i] >= target) return steps[i];
    return 100;
  }

  function logTicks(min, max, sparse) {
    var full = [];
    var out = [];
    var e0 = Math.floor(Math.log10(min));
    var e1 = Math.ceil(Math.log10(max));
    for (var e = e0; e <= e1; e++) {
      [1, 2, 5].forEach(function (k) {
        var v = parseFloat((k * Math.pow(10, e)).toPrecision(4));
        if (v >= min * 0.999 && v <= max * 1.001) {
          full.push(v);
          if (k !== 1) out.push(v);
        }
      });
    }
    // Narrow screens: drop the ×1 ticks (0.1, 1, 10…) unless that leaves too few.
    return (sparse && out.length >= 2) ? out : full;
  }

  function renderChart() {
    var wrap = $id('chart');
    wrap.innerHTML = '';
    var legend = $id('chart-legend');
    if (legend) legend.hidden = !showPareto;

    var pts = [];
    var listed = state.ranking.slice(0, DISPLAY_LIMIT);
    listed.forEach(function (e, i) {
      if (!e.price) return;
      pts.push({
        canon: e.canon,
        name: DISPLAY[e.canon] || e.canon,
        rank: i + 1,
        index: e.index,
        price: blendedPrice(e.price),
        entry: e.price,
        coverage: e.coverage,
        present: e.present,
        frontier: false,
      });
    });

    var covEl = $id('chart-coverage');
    if (covEl) {
      covEl.textContent = (pts.length && pts.length < listed.length)
        ? 'Showing ' + pts.length + ' of ' + listed.length + ' ranked models with a price. '
        : '';
    }

    if (!pts.length) {
      wrap.classList.remove('compact');
      var msg = document.createElement('p');
      msg.className = 'empty';
      msg.textContent = !listed.length ? emptyText() : 'Pricing data is unavailable — the price chart needs OpenRouter prices.';
      wrap.appendChild(msg);
      return;
    }

    var W = Math.round(wrap.clientWidth || 860);
    if (W < 240) W = 860;
    var compact = W < 560;
    wrap.classList.toggle('compact', compact);
    var H = compact ? 350 : 500;
    var m = compact ? { l: 30, r: 10, t: 20, b: 42 } : { l: 42, r: 18, t: 26, b: 50 };
    var iw = W - m.l - m.r;
    var ih = H - m.t - m.b;

    // Pareto frontier: sweep by ascending blended price, keep strictly better index.
    var sweep = pts.slice().sort(function (a, b) {
      return a.price - b.price || b.index - a.index;
    });
    var best = -Infinity;
    sweep.forEach(function (p) {
      if (p.index > best + 1e-9) {
        p.frontier = true;
        best = p.index;
      }
    });
    var frontierPts = sweep.filter(function (p) { return p.frontier; }); // ascending price & index

    // Scales: x = log10(price) with breathing room, y = 0..nice max.
    var prices = pts.map(function (p) { return p.price; });
    var minP = Math.min.apply(null, prices);
    var maxP = Math.max.apply(null, prices);
    var xmin = minP / 1.25;
    var xmax = maxP * 1.2;
    if (xmax / xmin < 4) { xmin /= 2; xmax *= 2; }
    var lx0 = Math.log10(xmin);
    var lx1 = Math.log10(xmax);
    function sx(v) { return m.l + (Math.log10(v) - lx0) / (lx1 - lx0) * iw; }

    var maxIdx = Math.max.apply(null, pts.map(function (p) { return p.index; }));
    var ystep = niceStep(maxIdx / 4);
    var ymax = Math.max(ystep, Math.ceil(maxIdx / ystep) * ystep);
    function sy(v) { return m.t + ih - (v / ymax) * ih; }

    var svg = svgNode('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      width: W,
      height: H,
      role: 'group',
      'aria-label': 'Scatter plot of index score against blended price per million tokens' +
        (showPareto ? ', with the Pareto frontier line' : ''),
    });

    // Grid + ticks
    var gGrid = svgNode('g', { class: 'grid' });
    for (var yv = 0; yv <= ymax + 1e-9; yv += ystep) {
      var yy = sy(yv);
      gGrid.appendChild(svgNode('line', { x1: m.l, x2: W - m.r, y1: yy.toFixed(1), y2: yy.toFixed(1) }));
      svg.appendChild(svgNode('text', {
        class: 'tick', x: m.l - 7, y: (yy + 3.5).toFixed(1), 'text-anchor': 'end',
      }, String(Math.round(yv))));
    }
    logTicks(xmin, xmax, compact).forEach(function (tv) {
      var xx = sx(tv);
      gGrid.appendChild(svgNode('line', { x1: xx.toFixed(1), x2: xx.toFixed(1), y1: m.t, y2: m.t + ih }));
      svg.appendChild(svgNode('text', {
        class: 'tick', x: xx.toFixed(1), y: m.t + ih + 16, 'text-anchor': 'middle',
      }, fmtTick(tv)));
    });
    svg.appendChild(gGrid);

    // Axis titles
    svg.appendChild(svgNode('text', {
      class: 'axis-title', x: m.l - 7, y: m.t - 9, 'text-anchor': 'start',
    }, 'Index'));
    svg.appendChild(svgNode('text', {
      class: 'axis-title', x: m.l + iw / 2, y: H - 7, 'text-anchor': 'middle',
    }, compact ? 'Blended price · USD / 1M tokens (log)' : 'Blended price · USD per 1M tokens — log scale, 3:1 input:output'));

    // Pareto line
    if (showPareto && frontierPts.length > 1) {
      var d = frontierPts.map(function (p, i) {
        return (i ? 'L' : 'M') + sx(p.price).toFixed(1) + ' ' + sy(p.index).toFixed(1);
      }).join(' ');
      svg.appendChild(svgNode('path', { class: 'pareto-line', d: d }));
    }

    // Tooltip element (positioned inside the chart wrapper)
    var tip = document.createElement('div');
    tip.className = 'tt';
    tip.hidden = true;
    wrap.appendChild(tip);

    function hideTip() { tip.hidden = true; }

    function showTip(p, x, y, isFront) {
      tip.innerHTML = '';

      var head = document.createElement('div');
      head.className = 'tt-name';
      head.textContent = p.name;
      if (isFront) {
        var tag = document.createElement('span');
        tag.className = 'tt-tag';
        tag.textContent = 'Pareto';
        head.appendChild(tag);
      }
      tip.appendChild(head);

      var l1 = document.createElement('div');
      l1.className = 'tt-row';
      l1.textContent = 'Index ' + p.index.toFixed(1) + ' · ' + p.coverage + '/' + N + ' benchmarks';
      tip.appendChild(l1);

      var l2 = document.createElement('div');
      l2.className = 'tt-row';
      l2.textContent = fmtUsd(p.price) + '/1M blended · in ' + fmtUsd(p.entry.pin) + ' / out ' + fmtUsd(p.entry.pout);
      tip.appendChild(l2);

      var rawParts = [];
      SOURCES.forEach(function (s) {
        if (p.present.indexOf(s.id) < 0) return;
        var src = state.perSource[s.id];
        var val = src && src.models ? src.models.get(p.canon) : null;
        if (val != null) rawParts.push(s.short + ' ' + fmtScore(val));
      });
      if (rawParts.length) {
        var l3 = document.createElement('div');
        l3.className = 'tt-row tt-raw';
        l3.textContent = rawParts.join(' · ');
        tip.appendChild(l3);
      }

      tip.hidden = false;
      var tw = tip.offsetWidth;
      var th = tip.offsetHeight;
      var left = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, x));
      var below = y - 14 - th < 0;
      tip.classList.toggle('below', below);
      tip.style.left = left.toFixed(1) + 'px';
      tip.style.top = (below ? y + 14 : y - 14).toFixed(1) + 'px';
    }

    // Points: other models first, frontier on top.
    var gPts = svgNode('g');
    var ordered = pts.slice().sort(function (a, b) {
      return (a.frontier ? 1 : 0) - (b.frontier ? 1 : 0);
    });
    ordered.forEach(function (p) {
      var isFront = showPareto && p.frontier;
      var px = sx(p.price);
      var py = sy(p.index);
      var g = svgNode('g', {
        class: 'pt ' + (isFront ? 'front' : 'other'),
        tabindex: '0',
        role: 'button',
        'aria-label': p.name + ', index ' + p.index.toFixed(1) + ', ' + fmtUsd(p.price) +
          ' per million tokens' + (isFront ? ', on the Pareto frontier' : ''),
      });
      g.appendChild(svgNode('circle', { cx: px.toFixed(1), cy: py.toFixed(1), r: isFront ? 5.2 : 4.2 }));
      gPts.appendChild(g);
      g.addEventListener('pointerenter', function () { showTip(p, px, py, isFront); });
      g.addEventListener('pointerleave', hideTip);
      g.addEventListener('focus', function () { showTip(p, px, py, isFront); });
      g.addEventListener('blur', hideTip);
      g.addEventListener('click', function (ev) {
        ev.stopPropagation();
        showTip(p, px, py, isFront);
      });
    });
    svg.appendChild(gPts);

    // Frontier labels, greedily placed to avoid overlaps with labels and points.
    if (showPareto) {
      var gLabels = svgNode('g');
      svg.appendChild(gLabels);
      var placed = [];
      var blocks = pts.map(function (p) {
        return { x: sx(p.price) - 6, y: sy(p.index) - 6, w: 12, h: 12 };
      });
      frontierPts.forEach(function (p) {
        var px = sx(p.price);
        var py = sy(p.index);
        var nearRight = px > m.l + iw * 0.72;
        var cands = nearRight
          ? [
              { dx: -8, dy: -8, a: 'end' }, { dx: -9, dy: 4, a: 'end' }, { dx: -8, dy: 16, a: 'end' },
              { dx: 0, dy: -11, a: 'middle' }, { dx: 0, dy: 19, a: 'middle' }, { dx: 9, dy: 4, a: 'start' },
            ]
          : [
              { dx: 8, dy: 15, a: 'start' }, { dx: -8, dy: -8, a: 'end' }, { dx: 9, dy: 4, a: 'start' },
              { dx: 0, dy: 19, a: 'middle' }, { dx: 0, dy: -11, a: 'middle' }, { dx: -9, dy: 4, a: 'end' },
            ];
        for (var ci = 0; ci < cands.length; ci++) {
          var c = cands[ci];
          var tx = px + c.dx;
          var ty = py + c.dy;
          var t = svgNode('text', {
            class: 'pt-label', x: tx.toFixed(1), y: ty.toFixed(1), 'text-anchor': c.a,
          }, p.name);
          gLabels.appendChild(t);
          var w = 0;
          try { w = t.getComputedTextLength(); } catch (e) { w = 0; }
          if (!w) w = p.name.length * 6;
          var x0 = c.a === 'start' ? tx : c.a === 'end' ? tx - w : tx - w / 2;
          var rect = { x: x0 - 2, y: ty - 10.5, w: w + 4, h: 13 };
          // Keep labels inside the plot area so they never collide with axis ticks or titles.
          if (rect.x < 1 || rect.x + rect.w > W - 1 || rect.y < 2 || rect.y + rect.h > m.t + ih + 2) {
            gLabels.removeChild(t);
            continue;
          }
          var hit = false;
          for (var ri = 0; ri < placed.length && !hit; ri++) if (overlaps(rect, placed[ri])) hit = true;
          for (var bi = 0; bi < blocks.length && !hit; bi++) if (overlaps(rect, blocks[bi])) hit = true;
          if (hit) {
            gLabels.removeChild(t);
            continue;
          }
          placed.push(rect);
          break;
        }
      });
    }

    wrap.appendChild(svg);
  }

  // ---------------- main flow ----------------

  var FETCHERS = {
    arena: fetchArena,
    livebench: fetchLiveBench,
    tbench: fetchTbench,
    arc: fetchArc,
    matharena: fetchMathArena,
    swesweep: fetchSweep,
    critpt: fetchCritpt,
    chess: fetchChess,
    tbsci: fetchTbSci,
  };

  function finalizePriceResult(r) {
    r = r || {};
    r.entries = Array.isArray(r.entries) ? r.entries : [];
    r.usable = r.entries.length > 0;
    r.ts = r.fallback ? Date.parse(r.fallbackDate) : (r.ts || Date.now());
    r.status = sourceStatus(r);
    return r;
  }

  // On a first visit, show the ranking as soon as 3 benchmarks are in instead of
  // waiting for the slowest source.
  function showProgress(partial) {
    if (!loading) return;
    var usable = SOURCES.filter(function (s) { return partial.perSource[s.id] && partial.perSource[s.id].usable; });
    if (usable.length >= 3) render(computeState(partial.perSource, partial.prices));
    else { state.perSource = partial.perSource; state.prices = partial.prices; renderChrome(); }
  }

  function run() {
    var partial = { perSource: {}, prices: null };
    var tasks = SOURCES.map(function (s) {
      var fn = FETCHERS[s.id];
      var p = fn ? Promise.resolve().then(fn) : Promise.reject(new Error('unknown source'));
      return p.then(function (result) {
        result = result || {};
        if (!result.models) result.models = new Map();
        result.ts = result.fallback ? Date.parse(result.fallbackDate) : (result.ts || Date.now());
        result.id = s.id;
        result.usable = result.models.size > 0;
        if (result.ok && !result.usable) {
          result.ok = false;
          result.error = result.error || 'no data';
        }
        result.status = sourceStatus(result);
        return result;
      }, function (e) {
        return {
          id: s.id,
          ok: false,
          models: new Map(),
          error: e && e.message ? e.message : String(e),
          ts: Date.now(),
          status: 'down',
          usable: false,
        };
      }).then(function (result) {
        partial.perSource[s.id] = result;
        showProgress(partial);
        return result;
      });
    });

    var priceTask = Promise.resolve().then(fetchPrices).catch(function (e) {
      return priceSnapshot(e && e.message ? e.message : String(e));
    }).then(finalizePriceResult).then(function (result) {
      partial.prices = result;
      showProgress(partial);
      return result;
    });

    // Speed only affects one sort order, so it loads on its own and never holds up
    // the ranking.
    var speedTask = fetchSpeeds().then(function (result) {
      speeds = result;
      render();
    });

    return Promise.all(tasks.concat([priceTask])).then(function (results) {
      var perSource = {};
      results.slice(0, SOURCES.length).forEach(function (r) { perSource[r.id] = r; });
      finish(perSource, results[SOURCES.length]);
      return speedTask;
    });
  }

  function finish(perSource, priceResult) {
    // When a source failed (or came back incomplete), the last successful fetch
    // wins, unless the built-in snapshot is more recent.
    var oldCache = loadCache();
    var oldPerSource = oldCache && oldCache.perSource ? oldCache.perSource : null;
    if (oldCache) applyDisplay(oldCache.display, oldCache.displayRank);

    SOURCES.forEach(function (s) {
      var src = perSource[s.id];
      if (!src || (src.ok && !src.missing)) return;
      var old = oldPerSource && oldPerSource[s.id];
      var oldWins = old && old.models && old.models.length > 0 && !old.missing &&
        (!src.fallback || (!old.fallback && old.ts >= src.ts));
      if (oldWins) {
        var m = new Map();
        old.models.forEach(function (e) { m.set(e[0], e[1]); });
        var merged = {
          ok: !!old.ok,
          models: m,
          ts: old.ts,
          error: src.error || old.error,
          fallback: !!old.fallback,
          fallbackDate: old.fallbackDate || null,
          usable: true,
          fromCache: true,
        };
        merged.status = sourceStatus(merged);
        perSource[s.id] = merged;
      }
    });

    // Prices: prefer live, then cached prices, then the dated fallback snapshot.
    var prices = priceResult;
    if (!prices || !prices.ok) {
      var oldPrices = oldCache && oldCache.prices;
      var cachedEntries = [];
      if (oldPrices && Array.isArray(oldPrices.entries)) {
        oldPrices.entries.forEach(function (row) {
          if (!Array.isArray(row) || row.length < 5) return;
          var e = priceEntry(row[0], row[1], row[2], row[3], row[4]);
          if (isFinite(e.pin) && isFinite(e.pout) && e.pin >= 0 && e.pout >= 0) cachedEntries.push(e);
        });
      }
      if (cachedEntries.length && (!prices || !prices.fallback || (!oldPrices.fallback && oldPrices.ts >= prices.ts))) {
        prices = {
          ok: !!oldPrices.ok,
          entries: cachedEntries,
          ts: oldPrices.ts || Date.now(),
          error: (prices && prices.error) || oldPrices.error || null,
          fallback: !!oldPrices.fallback,
          fallbackDate: oldPrices.fallbackDate || null,
          fromCache: true,
          usable: true,
        };
        prices.status = sourceStatus(prices);
      }
    }
    if (!prices) {
      prices = finalizePriceResult(priceSnapshot('no pricing data'));
    }

    // The ARC snapshot is ARC-AGI-3, whatever version was seen before.
    if (perSource.arc && perSource.arc.fallback) applyArcVersionLabel(ARC_BASELINE_VERSION);

    loading = false;
    var next = computeState(perSource, prices);
    next.note = buildNote(next);
    render(next);

    saveCache(perSource, prices);
    return perSource;
  }

  // Build the status/experimental note shown under the source chips. Shared by
  // finish() and the low-coverage toggle (which recomputes without refetching).
  function buildNote(state) {
    var perSource = state.perSource;
    var prices = state.prices;
    var notes = [];
    var stale = [];
    function check(label, src) {
      if (!src || !src.usable) stale.push(label + ' unavailable');
      else if (src.fallback) stale.push(label + ' (snapshot from ' + src.fallbackDate + ')');
      else if (src.fromCache) stale.push(label + ' (saved ' + fmtDate(src.ts) + ')');
      else if (src.missing) stale.push(label + ' incomplete (' + src.error + ')');
    }
    SOURCES.forEach(function (s) { check(s.short, perSource[s.id]); });
    check(PRICE_SOURCE.short, prices);
    if (stale.length) notes.push('Not live right now: ' + stale.join(', ') + '.');
    if (state.ranking.length > DISPLAY_LIMIT) {
      notes.push('Top ' + DISPLAY_LIMIT + ' shown of ' + state.ranking.length + ' eligible models.');
    }
    return notes.join(' ');
  }

  // ---------------- UI wiring & startup ----------------

  var refreshBtn = $id('refresh');
  var refreshLabel = refreshBtn ? refreshBtn.querySelector('.lbl') : null;
  var busy = false;

  function setBusy(on) {
    busy = on;
    if (!refreshBtn) return;
    refreshBtn.disabled = on;
    refreshBtn.classList.toggle('busy', on);
    if (refreshLabel) refreshLabel.textContent = on ? 'Refreshing…' : 'Refresh';
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      if (busy) return;
      setBusy(true);
      run().then(function () { setBusy(false); }, function () { setBusy(false); });
    });
  }

  // Theme: light, dark, or system (no attribute, the CSS follows the device).
  function syncTheme() {
    var current = document.documentElement.getAttribute('data-theme') || 'system';
    eachEl('[data-theme-choice]', function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-theme-choice') === current ? 'true' : 'false');
    });
  }
  eachEl('[data-theme-choice]', function (btn) {
    btn.addEventListener('click', function () {
      var choice = btn.getAttribute('data-theme-choice');
      if (choice === 'system') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', choice);
      try {
        if (choice === 'system') localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, choice);
      } catch (e) { /* ignore */ }
      syncTheme();
    });
  });
  syncTheme();

  var mincovSelect = $id('mincov');
  if (mincovSelect) {
    for (var k = 1; k <= N; k++) {
      var opt = document.createElement('option');
      opt.value = String(k);
      opt.textContent = k + ' / ' + N + ' benchmarks';
      opt.className = 'cov-' + coverageTier(k);
      mincovSelect.appendChild(opt);
    }
    mincovSelect.title = 'Minimum number of benchmarks a model needs to be ranked (default: ' + DEFAULT_COVERAGE + ')';
    mincovSelect.value = String(minCoverageBenchmarks);
    mincovSelect.setAttribute('data-tier', coverageTier(minCoverageBenchmarks));
    mincovSelect.addEventListener('change', function () {
      minCoverageBenchmarks = parseInt(mincovSelect.value, 10) || DEFAULT_COVERAGE;
      mincovSelect.setAttribute('data-tier', coverageTier(minCoverageBenchmarks));
      saveInt(MINCOV_KEY, minCoverageBenchmarks);
      // Recalculate the index live from the data already in memory: nothing
      // is refetched, only the coverage threshold changes.
      var perSource = state.perSource;
      var prices = state.prices;
      var next = computeState(perSource, prices);
      next.note = buildNote(next);
      render(next);
    });
  }

  eachEl('[data-sort]', function (btn) {
    btn.addEventListener('click', function () {
      var v = btn.getAttribute('data-sort');
      if (v === sortMode || !hasOwn(SORTS, v)) return;
      sortMode = v;
      saveSort(v);
      renderView();
    });
  });

  eachEl('[data-view]', function (btn) {
    btn.addEventListener('click', function () {
      var v = btn.getAttribute('data-view');
      if (v === view || (v !== 'table' && v !== 'chart' && v !== 'bars')) return;
      view = v;
      saveView(v);
      renderView();
    });
  });

  var chartWrap = $id('chart');
  if (chartWrap) {
    chartWrap.addEventListener('click', function () {
      var t = chartWrap.querySelector('.tt');
      if (t) t.hidden = true;
    });
  }

  var paretoBox = $id('pareto');
  if (paretoBox) {
    paretoBox.checked = showPareto;
    paretoBox.addEventListener('change', function () {
      showPareto = paretoBox.checked;
      saveFlag(PARETO_KEY, showPareto);
      if (view === 'chart') renderChart();
    });
  }

  window.addEventListener('resize', function () {
    if (view !== 'chart' || resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      if (view === 'chart') renderChart();
    });
  });

  // Kick off: show cached data instantly (stale-while-revalidate), then live.
  var savedArcVersion = readArcVersion();
  if (savedArcVersion) applyArcVersionLabel(savedArcVersion.version);
  speeds = cachedSpeeds();
  var cached = loadCache();
  if (cached && cached.perSource) {
    applyDisplay(cached.display, cached.displayRank);
    var cachedPerSource = rebuildPerSourceFromCache(cached.perSource);
    var cachedPrices = rebuildPricesFromCache(cached);
    var s0 = computeState(cachedPerSource, cachedPrices);
    render(s0);
  } else {
    loading = true;
    render();
  }
  setBusy(true);
  run().then(function () { setBusy(false); }, function () { setBusy(false); });

})();
