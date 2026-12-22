# Benchmarks

What we found on each benchmark, and why it's in or out.

I look for benchmarks that are reputable, hard to game, fairly neutral, kept up to date, with a good selection of models, and no two measuring the same thing.

## In use

### [Arena Agent Index](https://arena.ai/leaderboard/agent) (formerly LMArena)
- Measures: agentic work.
- Why it's in: it's built from real user sessions, not a fixed set of questions.
- Good to know: we use the site's default ranking.

### [LiveBench 2.0](https://livebench.ai/)
- Measures: long reasoning / agentic.
- Why it's in: new questions every month, so models can't have trained on them.
- Good to know: we use their official "Overall" score, which has its own weights between categories.

### [Terminal-Bench 4.1](https://tbench.ai/)
- Measures: working alone in a terminal.
- Why it's in: the tasks are actually executed. Made by Stanford, Harbor and Laude.

### [ARC-AGI-3](https://arcprize.org/leaderboard) (ARC Prize)
- Measures: abstract reasoning.
- Why it's in: brand new interactive games, so a model has to really generalize. Results are verified by ARC Prize.
- Good to know: we only keep the semi-private set with the standard harness, and each model's best reasoning effort. Scores are very spread out, which doesn't matter since only the order counts. There is no global score across ARC-AGI-1, 2 and 3.

### [MathArena ArXivMath](https://matharena.ai/) (ETH Zurich)
- Measures: research-level math.
- Why it's in: questions come from arXiv papers of the last three months, so very little contamination. Run by an independent university.
- Good to know: we use the "Overall" table. Models that weren't run every month are "N/A" there, so we count them as not tested.

### [SWE-sweep](https://swesweep.com/) (Meta, with Harvard, University of Washington and Stanford)
- Measures: finding and fixing bugs in real codebases, with no hint about what or where they are.
- Why it's in: it fills the coding gap left by SWE-bench Pro and is far from saturated (best score 12.9% in December 2026). Fixes are checked by hidden tests, not by a model, and every model uses the same agent (mini-SWE-agent). 100 repositories, about 4,100 bugs ([paper](https://arxiv.org/abs/2611.35250)).
- Good to know: we keep each model's best reasoning effort, but not all models were run at the same efforts.
- To watch: it's run by Meta, so check for bias if Meta models get listed (none in December 2026). The bugs come from public repos, so leaks are possible. Scores at the bottom are very close, so the order there is fragile. It's from November 2026, so we don't know yet how well it will be maintained.

### [CritPt v2](https://artificialanalysis.ai/evaluations/critpt-v2) (Argonne National Laboratory and UIUC)
- Measures: research-level physics.
- Why it's in: 70 unpublished problems written by 60+ physicists. The models are run by Artificial Analysis but graded by the authors' own server, not by a model.
- Good to know: we read Epoch AI's copy of the results and keep each model's best reasoning effort.
- To watch: saturation (best score 86% in December 2026).

### [Chess Puzzles](https://epoch.ai/benchmarks/chess-puzzles) (Epoch AI)
- Measures: planning.
- Why it's in: 100 generated positions that appear nowhere else, each with one best move according to Stockfish, so grading is an exact match. Epoch can generate harder ones.
- Good to know: only 100 questions, so a few ties.
- To watch: a lab could train specifically for chess. OpenAI funded another Epoch benchmark (FrontierMath), not this one as far as we know.

### [Terminal-Bench-Science](https://www.vals.ai/benchmarks/terminal-bench-science) (Stanford, run by Vals AI)
- Measures: real research workflows in life, physical, earth, math and engineering sciences.
- Why it's in: 70 tasks written by scientists, each checked by its own tests, far from saturated for most models (best score 81% in December 2026).
- Good to know: same family as Terminal-Bench, but on science. "Muse Wonder Full" is listed apart from "Muse Wonder", so we don't merge them.
- To watch: Vals doesn't show the reasoning effort on that page. The scores are read from the page's embedded data, so a redesign could break it (we then use the last fetch or the snapshot).

## Removed

### MCP-Atlas (December 2026)
- Graded by an AI: an LLM judge compares the final answer with a list of expected facts, Gemini 3.1 Pro by default ([source](https://github.com/scaleapi/mcp-atlas)). We don't know which judge the published leaderboard uses. We had wrongly noted that it was checked by execution.
- It barely separated models: 8 of the 10 ranked models that took it were between 80% and 90%, and none of the top 6 had taken it.
- It overlapped with the other agentic benchmarks (Arena, Terminal-Bench, part of LiveBench).

### SWE-bench Pro V2 (December 2026)
Saturated: 20 models out of 21 were between 94.9% and 99.7%. It didn't separate models anymore.

### FACTS Parametric (December 2026)
My call. It's run by Google and strongly disagreed with the other benchmarks on Claude models: 41 points below the expected level, partly because refusing to answer scores 0. I suspect a bias, but it's not proven.

## Not selected

Looked at in December 2026 to widen the index:
- ALE-Bench: tested by execution and never saturates, but GPT models run at max effort while Claude and most Gemini models run at high. Not neutral.
- MirrorCode (Epoch AI with METR): checked by hidden tests, but close to saturation (98.9%), and only 21 of our 34 ranked models.
- Mystery Game Puzzles (Epoch AI): close to saturation, best score 98%.
- NYT Connections Extended: many models, but saturated at the top (99.3%) and the original puzzles are public.
- SimpleBench: few models, no open-weight ones except Kimi among those we rank, and the relay refuses its data file.
- Vending-Bench 2: retired in December 2026, GPT-6.2 and 6.3 Astra found a loophole.
- Furniture Assembly (Epoch AI) and SimpleQA Verified: partly graded by an AI. SimpleQA Verified is also made by Google.
- Vals Index, Finance, Legal and Science: averages of several benchmarks.

Looked at to replace SWE-bench Pro:
- DeepSWE: no new models since September 2026.
- SWE Atlas: partly graded by a Claude model.
- SWE-rebench: discontinued.

## Compromised

A benchmark is compromised when a good score no longer proves the model is good. Usually the questions leaked into the training data, the answer key is wrong, or labs can game the ranking.

### SWE-bench Verified
- Leaked: the tasks come from public GitHub repos that are widely used for training. OpenAI found that several frontier models could reproduce some of the reference solutions.
- Broken tests: OpenAI audited the 27.6% of tasks that models often failed. At least 59.4% of those had tests that reject correct solutions.
- OpenAI stopped reporting it in February 2026 ([source](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/)).

### HumanEval
- Leaked: 12.2% of the problems are in The Pile and 18.9% in The Stack, two public training datasets ([source](https://arxiv.org/abs/2407.07565)).
- Models do better on problems whose solutions they saw in training ([source](https://arxiv.org/abs/2403.04811)).
- On a new, harder set of similar problems, top models score up to 43% worse. Part of that is the difficulty, not only the leak ([source](https://arxiv.org/abs/2407.07565)).

### MMLU
- Wrong answer key: about 6.5% of the questions contain errors, and 57% of the ones checked in Virology ([source](https://arxiv.org/abs/2406.04127)).
- Leaked: about 27.7% of the entries were found in a public web corpus ([source](https://arxiv.org/abs/2506.12229)).
- Saturated: top models are already around 90%, so the errors weigh more than the real gaps.

### MMLU-Pro
- Harder and cleaner than MMLU, but it leaked too: about 16.2% of the entries were found in the same kind of web corpus ([source](https://arxiv.org/abs/2506.12229)).
- This is the weakest case of the list. It's less contaminated than MMLU, not clean.

### LMArena as the only source
- Gamed: some labs could test many versions in private and publish only the best one. Meta tested 27 before Llama 4 ([source](https://arxiv.org/abs/2504.20879)).
- Unequal: closed models get more battles than open ones, and more Arena data helps a model do better on Arena.
- It ranks what people prefer, which isn't always what's correct.
- We still use their Agent Index, but as one benchmark out of nine. That study covers the chat ranking, not the Agent Index.
