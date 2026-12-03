'use strict';
/*
 * Automatic marking of web-project answers (HTML / CSS / JS, plus an optional server.js).
 *
 * Each answer is checked in a separate Node process (webGraderWorker.js) because it runs the
 * student's code. That process gets no environment variables (so no database URL or API keys),
 * may only read the files it needs, cannot write files or start programs, has limited memory,
 * and is killed if it runs too long. At most a few run at once so a whole class submitting
 * together does not slow the site down.
 */
const path = require('path');
const { spawn } = require('child_process');

const BACKEND_DIR = path.resolve(__dirname, '..', '..');
const WORKER_PATH = path.join(__dirname, 'webGraderWorker.js');
const RUNTIME_PATH = path.resolve(BACKEND_DIR, '..', 'web-runtime.cjs');
const NODE_MODULES_DIR = path.join(BACKEND_DIR, 'node_modules');
const MAX_CONCURRENT = Math.max(1, Number(process.env.WEB_GRADER_CONCURRENCY) || 3);
const TOTAL_TIMEOUT_MS = 20000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_CHECKS = 30;

const runtime = require(RUNTIME_PATH);

function permissionFlag() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13) ? '--permission' : '--experimental-permission';
}

function workerArgs() {
  return [
    permissionFlag(),
    // Only what the checker needs: its own file, the runtime and installed packages.
    // Never the backend folder itself, which holds .env.
    `--allow-fs-read=${WORKER_PATH}`,
    `--allow-fs-read=${RUNTIME_PATH}`,
    `--allow-fs-read=${NODE_MODULES_DIR}`,
    `--allow-fs-read=${path.join(NODE_MODULES_DIR, '*')}`,
    '--max-old-space-size=192',
    WORKER_PATH,
    RUNTIME_PATH,
  ];
}

let running = 0;
const waiting = [];

function acquire() {
  if (running < MAX_CONCURRENT) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve)).then(() => { running += 1; });
}

function release() {
  running -= 1;
  const next = waiting.shift();
  if (next) next();
}

function normalizeChecks(checks) {
  return (Array.isArray(checks) ? checks : [])
    .slice(0, MAX_CHECKS)
    .map((check, index) => ({
      id: String(check?.id || `check-${index + 1}`),
      label: String(check?.label || `Check ${index + 1}`).slice(0, 200),
      points: Math.max(0, Math.min(1000, Number(check?.points) || 0)),
      script: String(check?.script || '').slice(0, 20000),
    }))
    .filter((check) => check.script.trim());
}

function failAll(checks, message) {
  return {
    results: checks.map((check) => ({ id: check.id, label: check.label, points: check.points, status: 'fail', message })),
    logs: [],
  };
}

function runWorker(files, checks) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, workerArgs(), {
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
      finish(failAll(checks, 'Checking your project took too long. Look for endless loops.'));
    }, TOTAL_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > MAX_OUTPUT_BYTES) {
        child.kill('SIGKILL');
        finish(failAll(checks, 'Your project printed too much output.'));
      }
    });
    child.stderr.on('data', (chunk) => { if (errors.length < 4000) errors += chunk; });
    child.on('error', (error) => finish(failAll(checks, `The checker could not start: ${error.message}`)));
    child.on('close', () => {
      try {
        const parsed = JSON.parse(output || '{}');
        if (parsed.error || !Array.isArray(parsed.results)) {
          if (errors) console.error('[webGrader] worker error:', errors.slice(0, 1000));
          finish(failAll(checks, `The checker failed: ${parsed.error || 'no result'}`));
          return;
        }
        finish(parsed);
      } catch {
        if (errors) console.error('[webGrader] worker error:', errors.slice(0, 1000));
        finish(failAll(checks, 'The checker stopped unexpectedly (your project may use too much memory).'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ files, checks }));
  });
}

// Runs the checks on a project. Returns { results, logs, earnedPoints, totalPoints, status }.
async function gradeWebProject(rawFiles, rawChecks) {
  const files = runtime.normalizeFiles(rawFiles);
  const checks = normalizeChecks(rawChecks);
  if (!checks.length) {
    return { results: [], logs: [], earnedPoints: 0, totalPoints: 0, status: 'WRONG_ANSWER' };
  }
  await acquire();
  let outcome;
  try {
    outcome = await runWorker(files, checks);
  } finally {
    release();
  }
  const results = checks.map((check) => {
    const found = (outcome.results || []).find((item) => item.id === check.id) || {};
    return {
      id: check.id,
      label: check.label,
      points: check.points,
      status: found.status === 'pass' ? 'pass' : 'fail',
      message: found.status === 'pass' ? null : (found.message || 'Check failed'),
    };
  });
  return { ...summarize(results), results, logs: Array.isArray(outcome.logs) ? outcome.logs : [] };
}

// Points and status from check results. Checks with 0 points count as 1 so they still matter.
function summarize(results) {
  const weight = (item) => (Number(item.points) > 0 ? Number(item.points) : 1);
  const totalPoints = results.reduce((sum, item) => sum + weight(item), 0);
  const earnedPoints = results.filter((item) => item.status === 'pass').reduce((sum, item) => sum + weight(item), 0);
  const passed = results.filter((item) => item.status === 'pass').length;
  const status = results.length && passed === results.length ? 'ACCEPTED' : passed > 0 ? 'PARTIAL' : 'WRONG_ANSWER';
  return { earnedPoints, totalPoints, status };
}

module.exports = { gradeWebProject, summarize, normalizeChecks, runtime };
