'use strict';
/*
 * Automatic marking of SQL answers. The student's query and the question's correct query each run
 * on a fresh in-memory SQLite copy of the question's tables, and the two results are compared
 * (column names do not matter; row order only when the question says so). No AI is involved.
 *
 * Queries run in a separate, locked-down Node process (like the web-project checker): no
 * environment variables, read access only to the files it needs, limited memory, and it is killed
 * when a query runs too long (for example an endless recursive query).
 */
const path = require('path');
const { spawn } = require('child_process');

const BACKEND_DIR = path.resolve(__dirname, '..', '..');
const WORKER_PATH = path.join(__dirname, 'sqlGraderWorker.js');
const TOOLS_PATH = path.resolve(BACKEND_DIR, '..', 'data-tools.cjs');
const NODE_MODULES_DIR = path.join(BACKEND_DIR, 'node_modules');
const MAX_CONCURRENT = Math.max(1, Number(process.env.SQL_GRADER_CONCURRENCY) || 4);
const TIMEOUT_MS = 10000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const tools = require(TOOLS_PATH);

function permissionFlag() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13) ? '--permission' : '--experimental-permission';
}

let running = 0;
const waiting = [];
function acquire() {
  if (running < MAX_CONCURRENT) { running += 1; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push(resolve)).then(() => { running += 1; });
}
function release() {
  running -= 1;
  const next = waiting.shift();
  if (next) next();
}

function runWorker(tables, jobs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      permissionFlag(),
      `--allow-fs-read=${WORKER_PATH}`,
      `--allow-fs-read=${TOOLS_PATH}`,
      `--allow-fs-read=${NODE_MODULES_DIR}`,
      `--allow-fs-read=${path.join(NODE_MODULES_DIR, '*')}`,
      '--max-old-space-size=256',
      WORKER_PATH,
      TOOLS_PATH,
    ], {
      cwd: NODE_MODULES_DIR,
      env: { NODE_ENV: 'production', SystemRoot: process.env.SystemRoot || '' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let errors = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ error: 'Your query took too long (over 10 seconds). Check for endless recursive queries or huge joins.', timeout: true });
    }, TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > MAX_OUTPUT_BYTES) { child.kill('SIGKILL'); finish({ error: 'Your query returned too much data.' }); }
    });
    child.stderr.on('data', (chunk) => { if (errors.length < 4000) errors += chunk; });
    child.on('error', (error) => finish({ error: `The SQL checker could not start: ${error.message}` }));
    child.on('close', () => {
      try {
        if (!output) throw new Error('no output');
        finish(JSON.parse(output));
      } catch {
        if (errors) console.error('[sqlGrader] worker error:', errors.slice(0, 1000));
        finish({ error: 'The SQL checker stopped unexpectedly (the query may use too much memory).' });
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ tables, jobs }));
  });
}

async function runJobs(tables, jobs) {
  await acquire();
  try {
    return await runWorker(tools.normalizeTables(tables), jobs);
  } finally {
    release();
  }
}

// Checks a student's query against the question. Returns
// { status: 'ACCEPTED' | 'WRONG_ANSWER', passed, message, result, expected }.
async function gradeSqlAnswer(problem, query) {
  const text = String(query || '').slice(0, 20000);
  if (!text.trim()) return { status: 'WRONG_ANSWER', passed: false, message: 'Write a query first.', result: null, expected: null };
  const outcome = await runJobs(problem.dataTables || [], [{ kind: 'compare', query: text, solution: problem.sqlSolution || '', orderMatters: Boolean(problem.sqlOrderMatters) }]);
  if (outcome.error) return { status: 'WRONG_ANSWER', passed: false, message: outcome.error, result: null, expected: null };
  const item = (outcome.results || [])[0] || {};
  return {
    status: item.status === 'ACCEPTED' ? 'ACCEPTED' : 'WRONG_ANSWER',
    passed: item.status === 'ACCEPTED',
    message: item.message || 'Could not check this query.',
    error: item.error || null,
    result: item.result || null,
    expected: item.expected || null,
    setupError: item.status === 'ERROR',
  };
}

// Runs one query (used by admins to try the correct query before saving a question).
async function runSqlQuery(tables, query) {
  const outcome = await runJobs(tables, [{ kind: 'run', query: String(query || '').slice(0, 20000) }]);
  if (outcome.error) return { error: outcome.error, result: null };
  const item = (outcome.results || [])[0] || {};
  return { error: item.error || null, result: item.result || null };
}

module.exports = { gradeSqlAnswer, runSqlQuery, tools };
