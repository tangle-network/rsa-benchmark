/**
 * RSA vs single-shot benchmark.
 *
 * Runs a fixed prompt suite against:
 *   - Baseline: single call to a strong model (e.g. Opus, o3)
 *   - RSA: N parallel calls to a cheap model + K-aggregation + T rounds
 *
 * Produces a CSV + JSON output with: cost per request, quality score,
 * latency, and the RSA strategy's N/K/T config.
 *
 * Budget cap: set RSA_BUDGET_USD env var. Script aborts if projected cost exceeds cap.
 */
import 'dotenv/config'
import { writeFileSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')

// --- Config ---

const ROUTER = process.env.TANGLE_ROUTER_URL || 'https://router.tangle.tools'
const API_KEY = requireEnv('TANGLE_API_KEY')
const BUDGET_USD = parseFloat(process.env.RSA_BUDGET_USD || '10')

const BASELINE_MODEL = process.env.BASELINE_MODEL || 'anthropic/claude-opus-4-6'
const RSA_MODEL = process.env.RSA_MODEL || 'google/gemini-2.5-flash'

const RSA_CONFIGS = [
  { label: 'rsa-small', n: 4, k: 2, t: 2 },
  { label: 'rsa-medium', n: 8, k: 3, t: 3 },
  { label: 'rsa-large', n: 16, k: 4, t: 5 },
] as const

// --- Prompt suites ---

const SUITES = {
  math: [
    { id: 'sqrt2', prompt: 'Prove that sqrt(2) is irrational. Be rigorous.', check: (r: string) => /irrational|p\s*\/\s*q/.test(r) && /contradict/i.test(r) },
    { id: 'big-multiply', prompt: 'What is 127 * 43? Show your work, then give the final answer as "ANSWER: <number>".', check: (r: string) => r.includes('5461') },
    { id: 'fibonacci-20', prompt: 'What is the 20th Fibonacci number? Show your reasoning.', check: (r: string) => r.includes('6765') },
  ],
  code: [
    { id: 'debounce-ts', prompt: 'Write a TypeScript debounce function that returns the latest promise. Include types and handle cancellation of pending calls.', check: (r: string) => /async|Promise/.test(r) && /setTimeout|clearTimeout/.test(r) },
    { id: 'binary-search', prompt: 'Write a Python binary search that returns the index of the target or -1. Handle the case where the array is empty.', check: (r: string) => /def\s+\w+.*\(.*\):/.test(r) && /while|if/.test(r) },
    { id: 'sql-dedupe', prompt: 'Write a SQL query to find duplicate emails in a users table (id, email, created_at). Return the email and count.', check: (r: string) => /GROUP BY/i.test(r) && /COUNT/i.test(r) && /HAVING|WHERE/i.test(r) },
  ],
}

// --- Inference ---

interface CallResult {
  content: string
  totalCost: number
  totalCalls: number
  latencyMs: number
  inputTokens: number
  outputTokens: number
}

async function callBaseline(model: string, prompt: string): Promise<CallResult> {
  const start = Date.now()
  const res = await fetch(`${ROUTER}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
      max_tokens: 800,
      stream: false,
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`baseline ${model}: ${res.status} ${await res.text()}`)
  const data = await res.json() as any
  const latencyMs = Date.now() - start

  const priceIn = parseFloat(res.headers.get('X-Tangle-Price-Input') || '0')
  const priceOut = parseFloat(res.headers.get('X-Tangle-Price-Output') || '0')
  const inputTokens = data.usage?.prompt_tokens || 0
  const outputTokens = data.usage?.completion_tokens || 0
  const totalCost = priceIn * inputTokens + priceOut * outputTokens

  return {
    content: data.choices[0].message.content,
    totalCost,
    totalCalls: 1,
    latencyMs,
    inputTokens,
    outputTokens,
  }
}

async function callRsa(
  model: string,
  prompt: string,
  config: { n: number; k: number; t: number },
): Promise<CallResult> {
  const start = Date.now()
  const res = await fetch(`${ROUTER}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.8,
      max_tokens: 800,
      gateway: { rsa: config },
    }),
    signal: AbortSignal.timeout(300_000),
  })
  if (!res.ok) throw new Error(`rsa ${model}: ${res.status} ${await res.text()}`)
  const data = await res.json() as any
  const latencyMs = Date.now() - start

  const priceIn = parseFloat(res.headers.get('X-Tangle-Price-Input') || '0')
  const priceOut = parseFloat(res.headers.get('X-Tangle-Price-Output') || '0')
  const inputTokens = data.usage?.prompt_tokens || 0
  const outputTokens = data.usage?.completion_tokens || 0
  const totalCalls = parseInt(res.headers.get('X-Tangle-RSA-Total-Calls') || '1')
  const totalCost = priceIn * inputTokens + priceOut * outputTokens

  return {
    content: data.choices[0].message.content,
    totalCost,
    totalCalls,
    latencyMs,
    inputTokens,
    outputTokens,
  }
}

// --- Runner ---

interface BenchRow {
  suite: string
  prompt_id: string
  strategy: string
  model: string
  n: number | null
  k: number | null
  t: number | null
  total_calls: number
  input_tokens: number
  output_tokens: number
  cost_usd: number
  latency_ms: number
  quality_pass: boolean
}

async function runSuite(suiteName: keyof typeof SUITES, budget: Budget): Promise<BenchRow[]> {
  const suite = SUITES[suiteName]
  const rows: BenchRow[] = []

  for (const item of suite) {
    // Baseline
    console.log(`[${suiteName}] ${item.id} → baseline (${BASELINE_MODEL})`)
    budget.reserve(0.50) // max expected per Opus call
    try {
      const baseline = await callBaseline(BASELINE_MODEL, item.prompt)
      budget.actual(baseline.totalCost)
      rows.push({
        suite: suiteName,
        prompt_id: item.id,
        strategy: 'baseline',
        model: BASELINE_MODEL,
        n: null, k: null, t: null,
        total_calls: baseline.totalCalls,
        input_tokens: baseline.inputTokens,
        output_tokens: baseline.outputTokens,
        cost_usd: baseline.totalCost,
        latency_ms: baseline.latencyMs,
        quality_pass: item.check(baseline.content),
      })
    } catch (err) {
      console.error(`  baseline failed: ${err instanceof Error ? err.message : err}`)
    }

    // RSA configs
    for (const cfg of RSA_CONFIGS) {
      console.log(`[${suiteName}] ${item.id} → ${cfg.label} (${RSA_MODEL}, N=${cfg.n} K=${cfg.k} T=${cfg.t})`)
      const maxCost = 0.002 * (cfg.n + cfg.n * cfg.t) // Flash estimate
      budget.reserve(maxCost)
      try {
        const rsa = await callRsa(RSA_MODEL, item.prompt, cfg)
        budget.actual(rsa.totalCost)
        rows.push({
          suite: suiteName,
          prompt_id: item.id,
          strategy: cfg.label,
          model: RSA_MODEL,
          n: cfg.n, k: cfg.k, t: cfg.t,
          total_calls: rsa.totalCalls,
          input_tokens: rsa.inputTokens,
          output_tokens: rsa.outputTokens,
          cost_usd: rsa.totalCost,
          latency_ms: rsa.latencyMs,
          quality_pass: item.check(rsa.content),
        })
      } catch (err) {
        console.error(`  ${cfg.label} failed: ${err instanceof Error ? err.message : err}`)
      }
    }
  }
  return rows
}

class Budget {
  private reserved = 0
  private spent = 0
  constructor(private cap: number) {}
  reserve(amount: number): void {
    if (this.reserved + amount > this.cap) {
      throw new Error(`Budget cap ($${this.cap}) would be exceeded. Reserved: $${this.reserved.toFixed(2)}, attempted: $${amount.toFixed(2)}`)
    }
    this.reserved += amount
  }
  actual(amount: number): void { this.spent += amount }
  get totalSpent(): number { return this.spent }
}

function toCsv(rows: BenchRow[]): string {
  if (rows.length === 0) return ''
  const headers = Object.keys(rows[0]) as (keyof BenchRow)[]
  const lines = [headers.join(',')]
  for (const r of rows) lines.push(headers.map(h => String(r[h])).join(','))
  return lines.join('\n')
}

function requireEnv(key: string): string {
  const v = process.env[key]
  if (!v) throw new Error(`Missing env: ${key}`)
  return v
}

// --- Main ---

async function main() {
  const args = process.argv.slice(2)
  const suiteIdx = args.indexOf('--suite')
  const suiteArg = suiteIdx >= 0 ? args[suiteIdx + 1] : 'all'
  const suites: (keyof typeof SUITES)[] = suiteArg === 'all' ? ['math', 'code'] : [suiteArg as keyof typeof SUITES]

  console.log(`RSA benchmark — budget cap $${BUDGET_USD}`)
  console.log(`Baseline: ${BASELINE_MODEL}`)
  console.log(`RSA: ${RSA_MODEL}`)
  console.log(`Suites: ${suites.join(', ')}\n`)

  const budget = new Budget(BUDGET_USD)
  const allRows: BenchRow[] = []

  for (const s of suites) {
    const rows = await runSuite(s, budget)
    allRows.push(...rows)
  }

  // Write results
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const csvPath = join(ROOT, 'results', `${timestamp}.csv`)
  const jsonPath = join(ROOT, 'results', `${timestamp}.json`)
  writeFileSync(csvPath, toCsv(allRows))
  writeFileSync(jsonPath, JSON.stringify(allRows, null, 2))

  // Summary
  console.log(`\n--- Summary ---`)
  console.log(`Total spent: $${budget.totalSpent.toFixed(4)}`)
  console.log(`Rows: ${allRows.length}`)
  console.log(`CSV: ${csvPath}`)
  console.log(`JSON: ${jsonPath}`)

  // Quality comparison
  const byStrategy = new Map<string, { pass: number; total: number; cost: number }>()
  for (const r of allRows) {
    const key = r.strategy
    const acc = byStrategy.get(key) || { pass: 0, total: 0, cost: 0 }
    acc.total++
    if (r.quality_pass) acc.pass++
    acc.cost += r.cost_usd
    byStrategy.set(key, acc)
  }
  console.log(`\nQuality pass rate + avg cost by strategy:`)
  for (const [strat, s] of byStrategy) {
    const rate = (s.pass / s.total * 100).toFixed(0)
    const avgCost = (s.cost / s.total).toFixed(4)
    console.log(`  ${strat.padEnd(12)}  ${rate}% pass  avg $${avgCost}/request`)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
