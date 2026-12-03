'use strict';
// Runs SQL for the checker in its own locked-down process (see sqlGrader.js).
// Input on stdin: { tables, jobs: [{ kind: 'run', query } | { kind: 'compare', query, solution, orderMatters }] }
// Output on stdout: { results: [...] }
const toolsPath = process.argv[2];
const tools = require(toolsPath);
const initSqlJs = require('sql.js');

const PREVIEW_ROWS = 100;

function preview(result) {
  if (!result) return null;
  return { columns: result.columns, rows: result.rows.slice(0, PREVIEW_ROWS), rowCount: result.rows.length };
}

function cleanError(error) {
  return String((error && error.message) || error || 'SQL error').replace(/^Error:\s*/, '').slice(0, 500);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', async () => {
  try {
    const { tables, jobs } = JSON.parse(input || '{}');
    const SQL = await initSqlJs();
    const setup = tools.tablesToSql(tables || []);
    const execute = (query) => {
      const db = new SQL.Database();
      try {
        db.run(setup);
        return { result: tools.lastResult(db.exec(String(query || ''))) };
      } catch (error) {
        return { error: cleanError(error) };
      } finally {
        db.close();
      }
    };
    const results = (jobs || []).map((job) => {
      const mine = execute(job.query);
      if (job.kind !== 'compare') return { error: mine.error || null, result: preview(mine.result) };
      const expected = execute(job.solution);
      if (expected.error) return { status: 'ERROR', message: `The question's correct query fails: ${expected.error}`, expected: null, result: null };
      if (mine.error) return { status: 'WRONG_ANSWER', message: `Your query has an error: ${mine.error}`, error: mine.error, expected: preview(expected.result), result: null };
      const verdict = tools.compareResults(mine.result, expected.result, { orderMatters: Boolean(job.orderMatters) });
      return { status: verdict.match ? 'ACCEPTED' : 'WRONG_ANSWER', message: verdict.message, result: preview(mine.result), expected: preview(expected.result) };
    });
    process.stdout.write(JSON.stringify({ results }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: cleanError(error) }));
  }
});
