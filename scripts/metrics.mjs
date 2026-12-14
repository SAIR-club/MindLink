#!/usr/bin/env node
/**
 * The four numbers the competition asks for, read from reports `scripts/evaluate.mjs` already wrote. Nothing here calls
 * a model or reruns anything, so a number can always be traced back to the raw runs it came from.
 *
 *   node scripts/metrics.mjs docs/research/evaluation/results/round-3.json [more.json ...] [--out metrics.json]
 *
 * A metric a report did not measure is reported as not measured, never as zero. A report made on the simulated model is
 * marked as such, because canned answers are not a result.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  options: { out: { type: 'string' } },
  allowPositionals: true,
})
if (positionals.length === 0) {
  process.stderr.write('usage: node scripts/metrics.mjs <report.json> [...] [--out metrics.json]\n')
  process.exit(2)
}

const share = (hits, total) => (total === 0 ? null : Number((hits / total).toFixed(3)))

function percentile(list, at) {
  if (list.length === 0) return null
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))]
}

const ANSWERABLE = ['direct', 'paraphrase', 'cross', 'heldout']

/** 引用准确率: of the questions the material answers, how often a citation on the right file holds the answer. */
function citationAccuracy(result) {
  const rows = result.runs.filter((run) => ANSWERABLE.includes(run.kind) && run.error === undefined)
  const citations = rows.reduce((sum, run) => sum + run.score.citations, 0)
  return {
    n: rows.length,
    citedTheAnswer: share(rows.filter((run) => run.score.citedGold).length, rows.length),
    citationsOnTheRightFile: share(
      rows.reduce((sum, run) => sum + run.score.citationsOnSource, 0),
      citations,
    ),
  }
}

/** 首字延迟: from sending the question to the first visible words, for a system that streams. */
function firstText(result) {
  const times = result.runs.flatMap((run) =>
    typeof run.answer?.firstTextMs === 'number' ? [run.answer.firstTextMs] : [],
  )
  if (times.length === 0) return { measured: false }
  return {
    measured: true,
    n: times.length,
    p50Ms: percentile(times, 0.5),
    p95Ms: percentile(times, 0.95),
  }
}

/** 检索召回率: whether the passage holding the answer comes back, at a few depths, with no model involved. */
function retrievalRecall(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return { measured: false }
  const gold = rows.filter((row) => 'goldRank' in row)
  const within = (k) =>
    share(gold.filter((row) => row.goldRank !== null && row.goldRank <= k).length, gold.length)
  return {
    measured: true,
    n: gold.length,
    at1: within(1),
    at3: within(3),
    at6: within(6),
    passedGate: share(gold.filter((row) => row.goldPassedGate).length, gold.length),
  }
}

/** 候选提炼准确率: what the model picked from a conversation against what the person said. */
function candidateAccuracy(candidates, simulated) {
  if (candidates === undefined || candidates === null) return { measured: false }
  // The simulated model declines to distil a whole conversation, so its zeros would say nothing.
  if (simulated) return { measured: false, why: 'simulated model' }
  return { measured: true, model: candidates.model, ...candidates.summary }
}

const reports = positionals.map((path) => ({
  path,
  report: JSON.parse(readFileSync(path, 'utf8')),
}))
const metrics = reports.map(({ path, report }) => ({
  report: path,
  simulated: report.simulated === true,
  finishedAt: report.finishedAt ?? null,
  questionSet: report.questionSet ?? null,
  systems: (report.results ?? []).map((result) => ({
    system: result.system,
    model: result.model,
    citationAccuracy: citationAccuracy(result),
    firstText: firstText(result),
  })),
  retrievalRecall: retrievalRecall(report.retrieval),
  candidateAccuracy: candidateAccuracy(report.candidates, report.simulated === true),
}))

const text = `${JSON.stringify(metrics.length === 1 ? metrics[0] : metrics, null, 2)}\n`
if (values.out !== undefined) writeFileSync(values.out, text)
process.stdout.write(text)
