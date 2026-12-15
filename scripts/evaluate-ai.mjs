import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAIService } from '../ai/connection.mjs';

const fixtureURL = new URL('../tests/fixtures/ai-evaluation.json', import.meta.url);
const verdicts = new Set(['correct', 'partial', 'incorrect', 'uncertain']);
const safeErrors = {
  AI_NOT_CONFIGURED: 'Local AI is not configured.',
  AI_UNAVAILABLE: 'The local model server could not be reached.',
  AI_PROVIDER_ERROR: 'The local model server rejected the request.',
  AI_MODEL_NOT_FOUND: 'The selected model is not installed on the configured server.',
  AI_INVALID_RESPONSE: 'The result failed schema or evidence checks.',
  AI_INVALID_INPUT: 'An input did not pass the application bounds.',
  AI_CONTEXT_LIMIT: 'The input exceeds the configured context allowance.',
  AI_TIMEOUT: 'The assessment exceeded its configured deadline.',
  AI_CANCELLED: 'The assessment was cancelled.',
  AI_ASSESSMENT_FAILED: 'The local assessment could not be completed.',
};

export function validateFixtures(document) {
  if (document?.version !== 1 || !Array.isArray(document.cases)
      || document.cases.length < 1 || document.cases.length > 50) {
    throw new Error('Invalid evaluation fixture document.');
  }
  const seen = new Set();
  for (const item of document.cases) {
    if (!/^[a-z][a-z0-9-]{1,60}$/.test(item?.id || '') || seen.has(item.id)
        || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 120
        || /[\u0000-\u001f\u007f]/u.test(item.label) || !verdicts.has(item.expected)
        || !['card', 'blurt'].includes(item.kind) || !item.input) {
      throw new Error('Invalid evaluation case metadata.');
    }
    seen.add(item.id);
    const fields = item.kind === 'card'
      ? { question: 1000, referenceAnswer: 8000, userAnswer: 15000 }
      : { source: 15000, userAnswer: 15000 };
    if (Object.keys(item.input).sort().join('|') !== Object.keys(fields).sort().join('|')) {
      throw new Error('Invalid evaluation case input fields.');
    }
    for (const [key, limit] of Object.entries(fields)) {
      if (typeof item.input[key] !== 'string' || !item.input[key].trim() || item.input[key].length > limit) {
        throw new Error('Invalid evaluation case input text.');
      }
    }
  }
  return document.cases;
}

/** Executes the app's real assessment path; no model download or cloud fallback. */
export async function runEvaluation({ ai, cases, signal, write = console.log, now = () => performance.now() }) {
  const started = now();
  let passed = 0, mismatches = 0, errors = 0, completed = 0;
  for (const item of cases) {
    if (signal?.aborted) break;
    const before = now();
    try {
      const assess = item.kind === 'card' ? ai.assessCard : ai.assessBlurt;
      const result = await assess(item.input, { signal });
      if (!verdicts.has(result?.verdict)) throw new Error('Invalid assessment verdict.');
      const matches = result.verdict === item.expected;
      if (matches) passed++; else mismatches++;
      write(`${matches ? 'PASS' : 'FAIL'} ${item.id} (${item.label}) | expected ${item.expected} | actual ${result.verdict} | ${((now() - before) / 1000).toFixed(2)}s`);
    } catch (error) {
      errors++;
      write(`ERROR ${item.id} (${item.label}) | expected ${item.expected} | actual error | ${((now() - before) / 1000).toFixed(2)}s | ${safeErrors[error?.code] || 'The evaluation could not be completed.'}`);
    }
    completed++;
  }
  const skipped = cases.length - completed;
  const seconds = ((now() - started) / 1000).toFixed(2);
  write(`Result: ${passed}/${cases.length} matched; ${mismatches} mismatches; ${errors} errors; ${skipped} not run; ${seconds}s total.`);
  return { passed, mismatches, errors, skipped, total: cases.length, ok: mismatches === 0 && errors === 0 && skipped === 0 };
}

async function main() {
  const ai = createAIService();
  const info = ai.info();
  console.log('Recall local-model sanity check');
  console.log('These short examples are a sanity check, not a validated general grading benchmark.');
  if (!info.configured) {
    console.error(info.reason);
    process.exitCode = 1;
    return;
  }
  let cases;
  try { cases = validateFixtures(JSON.parse(await readFile(fixtureURL, 'utf8'))); }
  catch {
    console.error('The evaluation fixtures could not be read or validated.');
    process.exitCode = 1;
    return;
  }
  console.log(`Provider: ${info.provider}; model: ${info.model}; cases: ${cases.length}.`);
  console.log('Each case runs sequentially through the same rubric and assessment path as the app.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const result = await runEvaluation({ ai, cases, signal: controller.signal });
    process.exitCode = controller.signal.aborted ? 130 : result.ok ? 0 : 1;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
