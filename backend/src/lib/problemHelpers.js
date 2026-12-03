const slugify = require('slugify');

const DIFFICULTY_TO_DB = {
  easy: 'EASY',
  medium: 'MEDIUM',
  hard: 'HARD',
};

const DIFFICULTY_TO_CLIENT = {
  EASY: 'Easy',
  MEDIUM: 'Medium',
  HARD: 'Hard',
};

function normalizeDifficulty(value) {
  if (!value) return null;

  const normalized = String(value).trim().toLowerCase();
  return DIFFICULTY_TO_DB[normalized] || null;
}

function toClientDifficulty(value) {
  return DIFFICULTY_TO_CLIENT[value] || value || 'Medium';
}

function normalizeStringArray(value) {
  if (Array.isArray(value)) {
    return value
      .map((entry) => String(entry || '').trim())
      .filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeExamples(value) {
  if (!Array.isArray(value)) return [];
  return value.map((example) => ({
    input: String(example?.input || ''),
    output: String(example?.output || ''),
    explanation: String(example?.explanation || ''),
  }));
}

function normalizeStarterCode(value) {
  const fallback = { javascript: '', python: '', java: '' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fallback;
  }

  return {
    javascript: String(value.javascript || ''),
    python: String(value.python || ''),
    java: String(value.java || ''),
  };
}

function normalizeTestCases(value) {
  if (!Array.isArray(value)) return [];
  return value.map((testCase) => ({
    input: String(testCase?.input || ''),
    expected: String(testCase?.expected || ''),
  }));
}

function normalizeProblemNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function normalizeOptions(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((opt) => String(opt || '').trim())
    .filter(Boolean);
}

// Web projects (HTML / CSS / JS, optional server.js): starter files students begin with, the
// checks that mark an answer, and the admin's reference solution (never sent to students).
const WEB_MAX_FILES = 30;
const WEB_MAX_FILE_CHARS = 100000;

function normalizeWebFiles(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value
    .map((file) => ({
      name: String(file?.name || '').trim().split(String.fromCharCode(92)).join('/').replace(/^\.?\/+/, ''),
      code: String(file?.code ?? '').slice(0, WEB_MAX_FILE_CHARS),
    }))
    .filter((file) => {
      const key = file.name.toLowerCase();
      if (!file.name || file.name.length > 120 || file.name.includes('..') || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, WEB_MAX_FILES);
}

function normalizeWebChecks(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((check, index) => ({
      id: String(check?.id || `check-${index + 1}`).slice(0, 60),
      label: String(check?.label || '').trim().slice(0, 200),
      points: Math.max(0, Math.min(1000, Number(check?.points) || 0)),
      script: String(check?.script || '').slice(0, 20000),
    }))
    .filter((check) => check.label && check.script.trim())
    .slice(0, 30);
}

// Data analytics questions: SQL (checked automatically against the admin's correct query),
// Excel-style workbooks and dashboards (marked by an admin). All use the same CSV data tables.
const DATA_TYPES = ['sql', 'excel', 'dashboard'];
const dataTools = require('../../../data-tools.cjs');

function isDataType(type) {
  return DATA_TYPES.includes(type);
}

function problemType(problem) {
  if (problem?.type === 'web') return 'web';
  if (isDataType(problem?.type)) return problem.type;
  if (problem?.type === 'theory' || (Array.isArray(problem?.options) && problem.options.length)) return 'theory';
  return 'coding';
}

function normalizeProblemPayload(input) {
  const rawType = String(input?.type || 'coding').trim().toLowerCase();
  const type = rawType === 'theory' ? 'theory' : rawType === 'web' ? 'web' : isDataType(rawType) ? rawType : 'coding';
  const title = String(input?.title || '').trim();
  const statement = String(input?.statement || input?.description || '').trim();
  const difficulty = normalizeDifficulty(input?.difficulty) || 'MEDIUM';
  const slugSource = String(input?.slug || title).trim();
  const number = normalizeProblemNumber(input?.number ?? input?.legacyId);
  const defaultMarks = type === 'theory' ? 2 : type === 'sql' ? 10 : type === 'coding' ? 10 : 20;
  const marks = Math.max(1, Number(input?.marks || defaultMarks));

  if (!title) {
    throw new Error('title required');
  }

  if (!statement) {
    throw new Error('statement required');
  }

  const slug = slugify(slugSource, { lower: true, strict: true });
  if (!slug) {
    throw new Error('unable to build slug');
  }

  if (type === 'web') {
    const webFiles = normalizeWebFiles(input?.webFiles);
    const webChecks = normalizeWebChecks(input?.webChecks);
    if (!webFiles.length) throw new Error('starter files required for a web project question');
    if (!webChecks.length) throw new Error('at least one check is required for a web project question');
    const payload = {
      type: 'web',
      title,
      slug,
      fnName: null,
      difficulty,
      tags: normalizeStringArray(input?.tags),
      acceptance: input?.acceptance ? String(input.acceptance).trim() : 'Web project',
      statement,
      webFiles,
      webChecks,
      webSolution: normalizeWebFiles(input?.webSolution),
      options: null,
      correctAnswer: null,
      explanation: input?.explanation ? String(input.explanation).trim() : null,
      marks,
      examples: [],
      starterCode: { javascript: '', python: '', java: '' },
      testCases: [],
      constraints: normalizeStringArray(input?.constraints),
      samples: [],
    };
    if (number !== null) payload.legacyId = number;
    return payload;
  }

  if (isDataType(type)) {
    const dataTables = dataTools.normalizeTables(input?.dataTables);
    if (!dataTables.length) throw new Error('add at least one data table (a name and CSV data)');
    const sqlSolution = String(input?.sqlSolution || '').trim().slice(0, 20000);
    if (type === 'sql' && !sqlSolution) throw new Error('the correct SQL query is required for a SQL question');
    const payload = {
      type,
      title,
      slug,
      fnName: null,
      difficulty,
      tags: normalizeStringArray(input?.tags),
      acceptance: input?.acceptance ? String(input.acceptance).trim() : ({ sql: 'SQL', excel: 'Excel', dashboard: 'Dashboard' })[type],
      statement,
      dataTables,
      sqlStarter: type === 'sql' ? String(input?.sqlStarter || '').slice(0, 20000) : '',
      sqlSolution: type === 'sql' ? sqlSolution : '',
      sqlOrderMatters: type === 'sql' ? Boolean(input?.sqlOrderMatters) : false,
      rubric: String(input?.rubric || '').slice(0, 10000),
      options: null,
      correctAnswer: null,
      explanation: input?.explanation ? String(input.explanation).trim() : null,
      marks,
      examples: [],
      starterCode: { javascript: '', python: '', java: '' },
      testCases: [],
      constraints: [],
      samples: [],
    };
    if (number !== null) payload.legacyId = number;
    return payload;
  }

  if (type === 'theory') {
    const options = normalizeOptions(input?.options);
    if (options.length < 2 || options.length > 6) {
      throw new Error('theory question must contain between 2 and 6 non-empty options');
    }

    const correctAnswer = String(input?.correctAnswer || '').trim();
    if (!correctAnswer) {
      throw new Error('correct answer required for theory question');
    }

    const payload = {
      type: 'theory',
      title,
      slug,
      fnName: null,
      difficulty,
      tags: normalizeStringArray(input?.tags),
      acceptance: input?.acceptance ? String(input.acceptance).trim() : 'Theory MCQ',
      statement,
      options,
      correctAnswer,
      explanation: input?.explanation ? String(input.explanation).trim() : null,
      marks,
      examples: [],
      starterCode: { javascript: '', python: '', java: '' },
      testCases: [],
      constraints: [],
      samples: [],
    };

    if (number !== null) {
      payload.legacyId = number;
    }

    return payload;
  }

  const examples = normalizeExamples(input?.examples);
  const testCases = normalizeTestCases(input?.testCases);
  const samples = input?.samples ?? examples;

  const payload = {
    type: 'coding',
    title,
    slug,
    fnName: input?.fnName ? String(input.fnName).trim() : 'solve',
    difficulty,
    tags: normalizeStringArray(input?.tags),
    acceptance: input?.acceptance ? String(input.acceptance).trim() : null,
    statement,
    examples,
    starterCode: normalizeStarterCode(input?.starterCode),
    testCases,
    constraints: normalizeStringArray(input?.constraints),
    samples,
    options: null,
    correctAnswer: null,
    explanation: input?.explanation ? String(input.explanation).trim() : null,
    marks,
  };

  if (number !== null) {
    payload.legacyId = number;
  }

  return payload;
}

function serializeProblem(problem, options = {}) {
  const includeContent = Boolean(options.includeContent);
  const isCandidate = Boolean(options.isCandidate);
  const type = problemType(problem);

  const serialized = {
    id: problem.id,
    type,
    number: problem.legacyId ?? null,
    title: problem.title,
    slug: problem.slug,
    fnName: problem.fnName || null,
    difficulty: toClientDifficulty(problem.difficulty),
    dbDifficulty: problem.difficulty,
    tags: problem.tags || [],
    acceptance: problem.acceptance || null,
    marks: problem.marks || (type === 'theory' ? 2 : type === 'web' || type === 'excel' || type === 'dashboard' ? 20 : 10),
    createdAt: problem.createdAt,
    updatedAt: problem.updatedAt,
  };

  if (!includeContent) {
    return serialized;
  }

  const result = {
    ...serialized,
    description: problem.statement,
    statement: problem.statement,
    examples: Array.isArray(problem.examples) ? problem.examples : [],
    starterCode: problem.starterCode && typeof problem.starterCode === 'object'
      ? problem.starterCode
      : { javascript: '', python: '', java: '' },
    testCases: Array.isArray(problem.testCases) ? problem.testCases : [],
    constraints: Array.isArray(problem.constraints) ? problem.constraints : [],
    samples: Array.isArray(problem.samples) ? problem.samples : [],
    options: Array.isArray(problem.options) ? problem.options : [],
  };

  if (type === 'web') {
    const checks = Array.isArray(problem.webChecks) ? problem.webChecks : [];
    result.webFiles = Array.isArray(problem.webFiles) ? problem.webFiles : [];
    // Students see what each check tests (their requirements), not how it is tested.
    result.webChecks = checks.map((check) => (isCandidate
      ? { id: check.id, label: check.label, points: check.points }
      : { id: check.id, label: check.label, points: check.points, script: check.script }));
    if (!isCandidate) result.webSolution = Array.isArray(problem.webSolution) ? problem.webSolution : [];
  }

  if (isDataType(type)) {
    result.dataTables = Array.isArray(problem.dataTables) ? problem.dataTables : [];
    result.sqlStarter = problem.sqlStarter || '';
    result.sqlOrderMatters = Boolean(problem.sqlOrderMatters);
    // The correct query and the marking guide are for staff only.
    if (!isCandidate) {
      result.sqlSolution = problem.sqlSolution || '';
      result.rubric = problem.rubric || '';
    }
  }

  // Security: Candidate endpoints MUST NOT receive correctAnswer or explanation prior to submission
  if (!isCandidate) {
    result.correctAnswer = problem.correctAnswer || null;
    result.explanation = problem.explanation || null;
  }

  return result;
}

module.exports = {
  problemType,
  isDataType,
  DATA_TYPES,
  normalizeWebFiles,
  normalizeWebChecks,
  normalizeDifficulty,
  normalizeProblemPayload,
  serializeProblem,
  toClientDifficulty,
};
