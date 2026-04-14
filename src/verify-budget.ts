/**
 * Dry-run budget estimate. Doesn't hit the API — just prints the max
 * spend if you ran the full suite. Pure math, no external deps.
 *
 * Useful before running `pnpm bench:all` on a fresh account.
 */

const RSA_CONFIGS = [
  { label: 'rsa-small', n: 4, k: 2, t: 2 },
  { label: 'rsa-medium', n: 8, k: 3, t: 3 },
  { label: 'rsa-large', n: 16, k: 4, t: 5 },
]

const PROMPTS_PER_SUITE = 3
const SUITES = 2
const TOTAL_PROMPTS = PROMPTS_PER_SUITE * SUITES

const BASELINE_COST_PER_CALL = 0.50 // Opus ceiling
const RSA_COST_PER_CALL = 0.002 // Flash ceiling

console.log('=== RSA benchmark — budget dry run ===\n')

let total = 0

// Baseline: 1 call per prompt
const baselineCost = TOTAL_PROMPTS * BASELINE_COST_PER_CALL
console.log(`Baseline: ${TOTAL_PROMPTS} calls × $${BASELINE_COST_PER_CALL} = $${baselineCost.toFixed(2)}`)
total += baselineCost

// Each RSA config: N+N*T calls per prompt
for (const cfg of RSA_CONFIGS) {
  const callsPerPrompt = cfg.n + cfg.n * cfg.t
  const suiteCost = TOTAL_PROMPTS * callsPerPrompt * RSA_COST_PER_CALL
  console.log(`${cfg.label.padEnd(12)}: ${TOTAL_PROMPTS} prompts × ${callsPerPrompt} calls × $${RSA_COST_PER_CALL} = $${suiteCost.toFixed(2)}`)
  total += suiteCost
}

console.log(`\nMax projected spend: $${total.toFixed(2)}`)
console.log(`Set RSA_BUDGET_USD=${Math.ceil(total * 1.2)} to run with 20% headroom\n`)
