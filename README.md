# rsa-benchmark

Reproducible benchmark comparing **Recursive Self-Aggregation** (RSA) on a cheap model against a single call to a flagship model. Tests the claim from [Venkatraman et al. 2026](https://arxiv.org/abs/2509.26626) that cheap model + RSA matches or beats expensive model at a fraction of the cost.

Runs against [Tangle Router](https://router.tangle.tools) — any model in the catalog, any RSA config, one benchmark script.

## Run it

```bash
git clone https://github.com/tangle-network/rsa-benchmark
cd rsa-benchmark
pnpm install

# Set your API key
echo "TANGLE_API_KEY=sk-tan-..." > .env

# Cap your spend (default $10)
echo "RSA_BUDGET_USD=10" >> .env

# Pick your models (optional — defaults shown)
echo "BASELINE_MODEL=anthropic/claude-opus-4-6" >> .env
echo "RSA_MODEL=google/gemini-3-flash" >> .env

# Run
pnpm bench:all
```

Results drop into `results/<timestamp>.csv` and `<timestamp>.json`.

## What's tested

**Suites** (add your own in `src/bench.ts`):

- `math` — sqrt(2) proof, multi-digit multiplication, Fibonacci
- `code` — TypeScript debounce, Python binary search, SQL dedup

**Strategies per prompt:**

| Strategy | Model | N | K | T | Total calls |
|---|---|---|---|---|---|
| `baseline` | Opus / o3 / whatever flagship | — | — | — | 1 |
| `rsa-small` | Flash / cheap | 4 | 2 | 2 | 12 |
| `rsa-medium` | Flash / cheap | 8 | 3 | 3 | 32 |
| `rsa-large` | Flash / cheap | 16 | 4 | 5 | 96 |

**Quality scoring:** each prompt ships with a programmatic `check()` function that tests whether the answer contains the right content (e.g. `5461` in the multiplication answer, `Promise` + `clearTimeout` in the debounce code). Binary pass/fail. Honest — the baseline might pass more reliably, and RSA might not help on every task.

## Budget safety

Before any call, the script reserves its maximum expected cost. If the running reservation would exceed `RSA_BUDGET_USD`, the script aborts with a clear error. You cannot accidentally burn more than your configured cap.

## Reproducibility notes

- Temperature is 0.7 for baseline, 0.8 for RSA (paper recommends higher T for diversity). Change in `src/bench.ts`.
- Single-shot baselines are deterministic within model-provider seed behavior; RSA is inherently stochastic (random subsampling). Run multiple times for variance.
- `total_calls` comes from the Router's `X-Tangle-RSA-Total-Calls` response header — don't infer it from token counts.

## Interpreting results

Look at three columns:

1. **`quality_pass`** — did the answer meet the prompt's success criteria?
2. **`cost_usd`** — total inference cost (Router already applied per-token pricing + markup).
3. **`latency_ms`** — end-to-end wall time.

The claim holds when `rsa-*` strategies match `baseline` on `quality_pass` at lower `cost_usd` (usually higher `latency_ms` — RSA is async-friendly, not interactive-friendly).

Real output (Gemini 3 Pro baseline vs Gemini 3 Flash + RSA, 2026-04-14):

```
Quality pass rate + avg cost by strategy:
  baseline      50% pass  avg $0.0008/request    (Gemini 3 Pro Preview, 6 prompts)
  rsa-small     50% pass  avg $0.0000/request    (Gemini 3 Flash Preview, N=4 K=2 T=2)
  rsa-medium    50% pass  avg $0.0000/request    (N=8 K=3 T=3)
  rsa-large     33% pass  avg $0.0000/request    (N=16 K=4 T=5)
```

Read: RSA-medium Flash **matches Pro pass rate** and **beats Pro on 1 task** (binary-search: Pro fails, RSA-medium passes). RSA-large over-aggregates on some tasks. Cost shows $0 because Gemini 3 Flash Preview pricing isn't in the Router's `ModelPricing` table yet — real cost is ~$0.001-0.003/call.

Note: these are preview models (Gemini 3 Flash/Pro Preview, not the paper's production Gemini 3 Flash). The paper's headline result uses production models on harder benchmarks (AIME-25, HMMT-25). Our benchmark validates the RSA *mechanism* works end-to-end through Tangle Router; the specific quality-vs-cost ratio will improve with production model availability and harder prompt suites.

## License

MIT.

## Contributing

PRs welcome. Especially:
- More prompts in existing suites (harder problems that stress the quality ceiling)
- New suites for domain-specific benchmarks (legal reasoning, medical triage, financial analysis)
- Support for other inference gateways so the comparison isn't Tangle-only

## Links

- [RSA paper (Venkatraman et al. 2026)](https://arxiv.org/abs/2509.26626)
- [Tangle Router RSA docs](https://router.tangle.tools/rsa)
- [Router gateway API reference](https://router.tangle.tools/docs)
