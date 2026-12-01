const dns = require('dns');
const { MongoClient, ObjectId } = require('mongodb');

// Ensure reliable DNS resolution for mongodb+srv connection strings
try {
  dns.setServers(['8.8.8.8', '1.1.1.1', ...dns.getServers()]);
} catch (err) {
  try { dns.setServers(['8.8.8.8', '1.1.1.1']); } catch (_) {}
}

function normalizeConnectionString(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';

  const hasMatchingDoubleQuotes = trimmed.startsWith('"') && trimmed.endsWith('"');
  const hasMatchingSingleQuotes = trimmed.startsWith("'") && trimmed.endsWith("'");
  return hasMatchingDoubleQuotes || hasMatchingSingleQuotes
    ? trimmed.slice(1, -1)
    : trimmed;
}

function isMongoConnectionString(value) {
  return /^mongodb(\+srv)?:\/\//i.test(String(value || '').trim());
}

function resolveMongoConnectionString() {
  const candidates = [
    normalizeConnectionString(process.env.MONGODB_URI),
    normalizeConnectionString(process.env.MONGO_URL),
    normalizeConnectionString(process.env.DATABASE_URL),
  ];

  return candidates.find(isMongoConnectionString) || 'mongodb://127.0.0.1:27017/hackercit';
}

const DATABASE_URL = resolveMongoConnectionString();
const IS_LOCAL_DATABASE_URL = DATABASE_URL === 'mongodb://127.0.0.1:27017/hackercit';

let clientPromise = null;
let mongoClient = null;
let initializationPromise = null;

function extractDatabaseName(uri) {
  const withoutProtocol = String(uri || '').replace(/^mongodb(\+srv)?:\/\//, '');
  const pathIndex = withoutProtocol.indexOf('/');
  if (pathIndex === -1) return 'hackercit';

  const databaseName = withoutProtocol.slice(pathIndex + 1).split('?')[0].trim();
  return databaseName || 'hackercit';
}

function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function normalizeComparable(value) {
  if (value instanceof ObjectId) return value.toHexString();
  if (value instanceof Date) return value.getTime();
  return value;
}

function valuesEqual(left, right) {
  return normalizeComparable(left) === normalizeComparable(right);
}

function compareValues(left, right) {
  const normalizedLeft = normalizeComparable(left);
  const normalizedRight = normalizeComparable(right);

  if (normalizedLeft === normalizedRight) return 0;
  if (normalizedLeft === null || normalizedLeft === undefined) return 1;
  if (normalizedRight === null || normalizedRight === undefined) return -1;
  return normalizedLeft > normalizedRight ? 1 : -1;
}

function sanitizeForStorage(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value instanceof Date || value instanceof ObjectId) return value;
  if (Array.isArray(value)) return value.map((entry) => sanitizeForStorage(entry));
  if (!isPlainObject(value)) return value;

  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'id') continue;

    const sanitized = sanitizeForStorage(entry);
    if (sanitized !== undefined) {
      result[key] = sanitized;
    }
  }

  return result;
}

function serializeValue(value) {
  if (value instanceof ObjectId) return value.toHexString();
  if (Array.isArray(value)) return value.map((entry) => serializeValue(entry));
  if (value instanceof Date || value === null || value === undefined) return value;
  if (!isPlainObject(value)) return value;

  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === '_id') {
      result.id = serializeValue(entry);
      continue;
    }

    result[key] = serializeValue(entry);
  }

  return result;
}

function serializeDocument(document) {
  if (!document) return null;
  return serializeValue(document);
}

function getFieldValue(document, key) {
  if (key === 'id') return document?._id ?? document?.id ?? null;
  return document?.[key];
}

// `{ in: [...] }` lists can hold thousands of ids (e.g. every student). Checking each document
// against the whole list was O(documents x list) and took seconds, so the list is turned into a
// Set of comparable values once per array (rebuilt if the array's length changes).
const inSetCache = new WeakMap();
function inValueSet(list) {
  const cached = inSetCache.get(list);
  if (cached && cached.length === list.length) return cached.set;
  const set = new Set(list.map(normalizeComparable));
  inSetCache.set(list, { length: list.length, set });
  return set;
}

function matchesCondition(value, condition) {
  if (isPlainObject(condition)) {
    if ('in' in condition) {
      return Array.isArray(condition.in) && inValueSet(condition.in).has(normalizeComparable(value));
    }

    if ('not' in condition) {
      return !matchesCondition(value, condition.not);
    }

    if ('lt' in condition) return compareValues(value, condition.lt) < 0;
    if ('lte' in condition) return compareValues(value, condition.lte) <= 0;
    if ('gt' in condition) return compareValues(value, condition.gt) > 0;
    if ('gte' in condition) return compareValues(value, condition.gte) >= 0;
  }

  return valuesEqual(value, condition);
}

function matchesWhere(document, where = {}) {
  return Object.entries(where || {}).every(([key, condition]) => {
    const value = getFieldValue(document, key);
    return matchesCondition(value, condition);
  });
}

// Values a stored field may hold for an equality match: ids can be saved as ObjectId or as hex strings.
function candidateValues(value) {
  if (value instanceof ObjectId) return [value, value.toHexString()];
  if (typeof value === 'string') {
    return /^[0-9a-f]{24}$/i.test(value) ? [value, new ObjectId(value)] : [value];
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return [value];
  return null;
}

// Turns simple equality / `in` conditions into a MongoDB filter so only candidate documents are
// fetched instead of the whole collection. It may match more than `where` (never less);
// matchesWhere still runs on the results, so behaviour is unchanged.
function buildPrefilter(where) {
  const filter = {};

  for (const [key, condition] of Object.entries(where || {})) {
    let values = null;

    if (isPlainObject(condition)) {
      if (Object.keys(condition).length === 1 && Array.isArray(condition.in)) {
        const perEntry = condition.in.map(candidateValues);
        if (perEntry.every(Boolean)) values = perEntry.flat();
      }
    } else {
      values = candidateValues(condition);
    }

    if (values) {
      filter[key === 'id' ? '_id' : key] = { $in: values };
    }
  }

  return filter;
}

function sortDocuments(documents, orderBy) {
  const sorters = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  if (!sorters.length) return [...documents];

  return [...documents].sort((left, right) => {
    for (const sorter of sorters) {
      const [field, direction] = Object.entries(sorter)[0] || [];
      if (!field) continue;

      const comparison = compareValues(getFieldValue(left, field), getFieldValue(right, field));
      if (comparison !== 0) {
        return direction === 'desc' ? comparison * -1 : comparison;
      }
    }

    return 0;
  });
}

function applySelect(document, select) {
  if (!select) return document;

  const result = {};
  for (const [key, include] of Object.entries(select)) {
    if (include) {
      // A dotted key ("details.questions.status") keeps its top-level field, already trimmed by
      // the database projection.
      const rootKey = key.split(".")[0];
      result[rootKey] = document[rootKey];
    }
  }

  return result;
}

// With `select`, only the selected fields (plus those needed to filter, sort and include) are
// read from MongoDB instead of whole documents.
function buildProjection(options = {}) {
  if (!options.select) return null;

  const projection = { _id: 1 };
  const add = (key) => {
    if (key && key !== "id") projection[key] = 1;
  };
  Object.entries(options.select).forEach(([key, include]) => include && add(key));
  Object.keys(options.where || {}).forEach(add);
  const sorters = Array.isArray(options.orderBy) ? options.orderBy : options.orderBy ? [options.orderBy] : [];
  sorters.forEach((sorter) => Object.keys(sorter || {}).forEach(add));
  if (options.include) {
    add("problemId");
    add("userId");
  }
  return projection;
}

function applyDefaults(modelName, data) {
  const now = new Date();

  const defaults = {
    user: {
      role: 'USER',
      badgeIds: [],
      badgeTier: null,
      solvedProblemCount: 0,
      verified: false,
      loginCount: 0,
      createdAt: now,
      updatedAt: now,
    },
    problem: {
      tags: [],
      constraints: [],
      examples: [],
      starterCode: { javascript: '', python: '', java: '' },
      testCases: [],
      samples: [],
      createdAt: now,
      updatedAt: now,
    },
    submission: {
      createdAt: now,
      results: null,
      timeMs: null,
      memoryKb: null,
    },
    testAssignment: {
      status: 'DRAFT',
      problemIds: [],
      startsAt: null,
      endsAt: null,
      createdAt: now,
      updatedAt: now,
    },
    testAttempt: {
      finishedAt: null,
      status: 'IN_PROGRESS',
      finishReason: null,
      interruptionCount: 0,
      interruptions: [],
      createdAt: now,
      updatedAt: now,
    },
    notification: {
      type: 'TEST_ASSIGNED',
      read: false,
      assignmentId: null,
      createdAt: now,
    },
    testFeedback: {
      comment: '',
      createdAt: now,
      updatedAt: now,
    },
    monthlyChallenge: {
      description: '',
      problemIds: [],
      prizes: [],
      createdAt: now,
      updatedAt: now,
    },
    assessmentSubmission: {
      theoryScore: 0,
      codingScore: 0,
      totalScore: 0,
      maxScore: 0,
      percentage: 0,
      createdAt: now,
    },
  };

  return {
    ...(defaults[modelName] || {}),
    ...data,
  };
}

function applyUpdate(document, data) {
  const next = {
    ...document,
  };

  for (const [key, value] of Object.entries(data || {})) {
    if (isPlainObject(value) && typeof value.increment === 'number') {
      next[key] = Number(next[key] || 0) + value.increment;
      continue;
    }

    next[key] = value;
  }

  if ('updatedAt' in next) {
    next.updatedAt = new Date();
  }

  return sanitizeForStorage(next);
}

async function getDb() {
  if (!clientPromise) {
    if ((process.env.VERCEL || process.env.NODE_ENV === 'production') && IS_LOCAL_DATABASE_URL) {
      throw new Error('database connection failed: set DATABASE_URL or MONGODB_URI for the deployed backend');
    }

    mongoClient = new MongoClient(DATABASE_URL);
    clientPromise = mongoClient.connect().then(async (client) => {
      const db = client.db(extractDatabaseName(DATABASE_URL));
      if (!initializationPromise) {
        initializationPromise = initializeDatabase(db).catch((error) => {
          initializationPromise = null;
          throw error;
        });
      }

      await initializationPromise;
      return db;
    });
  }

  return clientPromise;
}

async function createIndexSafely(collection, spec, options) {
  try {
    await collection.createIndex(spec, options);
  } catch (error) {
    if (error?.code === 85) {
      return;
    }

    throw error;
  }
}

async function initializeDatabase(db) {
  await Promise.all([
    createIndexSafely(db.collection('User'), { email: 1 }, { unique: true }),
    createIndexSafely(db.collection('User'), { usn: 1 }, { unique: true, sparse: true }),
    createIndexSafely(db.collection('VerificationToken'), { token: 1 }, { unique: true }),
    createIndexSafely(db.collection('ResetToken'), { token: 1 }, { unique: true }),
    createIndexSafely(db.collection('Problem'), { slug: 1 }, { unique: true }),
    createIndexSafely(db.collection('Problem'), { legacyId: 1 }, { unique: true, sparse: true }),
    // Lookups made on every exam submit, attempt update and leaderboard build.
    createIndexSafely(db.collection('Submission'), { userId: 1, problemId: 1 }),
    createIndexSafely(db.collection('AssessmentSubmission'), { assignmentId: 1, userId: 1 }),
    createIndexSafely(db.collection('TestAttempt'), { assignmentId: 1, userId: 1 }),
    createIndexSafely(db.collection('TestAssignment'), { accessCode: 1 }, { unique: true, sparse: true }),
    createIndexSafely(db.collection('Notification'), { userId: 1 }),
    createIndexSafely(db.collection('Submission'), { status: 1 }),
    createIndexSafely(db.collection('Submission'), { problemId: 1 }),
    createIndexSafely(db.collection('MonthlyChallenge'), { month: 1 }),
  ]);
}

class MongoModel {
  constructor(modelName, collectionName) {
    this.modelName = modelName;
    this.collectionName = collectionName;
  }

  async collection() {
    const db = await getDb();
    return db.collection(this.collectionName);
  }

  async loadRawDocuments() {
    const collection = await this.collection();
    return collection.find({}).toArray();
  }

  async loadMatchingDocuments(where, projection = null) {
    const collection = await this.collection();
    const documents = await collection.find(buildPrefilter(where), projection ? { projection } : undefined).toArray();
    return documents.filter((document) => matchesWhere(document, where));
  }

  async decorate(document, options = {}, includeCache = null) {
    if (!document) return null;

    let result = serializeDocument(document);

    if (options.include) {
      result = await applyInclude(this.modelName, result, options.include, includeCache);
    }

    if (options.select) {
      result = applySelect(result, options.select);
    }

    return result;
  }

  async findUnique(options = {}) {
    const [match] = await this.loadMatchingDocuments(options.where, buildProjection(options));
    return this.decorate(match, options);
  }

  async findFirst(options = {}) {
    const documents = sortDocuments(await this.loadMatchingDocuments(options.where, buildProjection(options)), options.orderBy);
    return this.decorate(documents[0], options);
  }

  async findMany(options = {}) {
    let documents = sortDocuments(await this.loadMatchingDocuments(options.where, buildProjection(options)), options.orderBy);

    if (typeof options.take === 'number') {
      documents = documents.slice(0, options.take);
    }

    const includeCache = options.include
      ? await buildIncludeCache(this.modelName, documents, options.include)
      : null;
    return Promise.all(documents.map((document) => this.decorate(document, options, includeCache)));
  }

  async create({ data }) {
    const collection = await this.collection();
    const stamped = await stampCollege(this.modelName, data || {});
    const prepared = sanitizeForStorage(applyDefaults(this.modelName, stamped));
    const document = {
      _id: new ObjectId(),
      ...prepared,
    };

    await collection.insertOne(document);
    return this.decorate(document);
  }

  async update({ where, data }) {
    const collection = await this.collection();
    const [existing] = await this.loadMatchingDocuments(where);

    if (!existing) {
      return null;
    }

    const updated = {
      _id: existing._id,
      ...applyUpdate(existing, data),
    };

    await collection.replaceOne({ _id: existing._id }, updated);
    return this.decorate(updated);
  }

  async updateMany({ where, data }) {
    const collection = await this.collection();
    const matches = await this.loadMatchingDocuments(where);

    await Promise.all(
      matches.map(async (document) => {
        const updated = {
          _id: document._id,
          ...applyUpdate(document, data),
        };

        await collection.replaceOne({ _id: document._id }, updated);
      }),
    );

    return { count: matches.length };
  }

  async delete({ where }) {
    const collection = await this.collection();
    const [existing] = await this.loadMatchingDocuments(where);

    if (!existing) {
      return null;
    }

    await collection.deleteOne({ _id: existing._id });
    return this.decorate(existing);
  }

  async deleteMany({ where } = {}) {
    const collection = await this.collection();
    const matches = await this.loadMatchingDocuments(where);
    if (!matches.length) return { count: 0 };

    await collection.deleteMany({ _id: { $in: matches.map((document) => document._id) } });
    return { count: matches.length };
  }

  async upsert({ where, update, create }) {
    const existing = await this.findUnique({ where });
    if (existing) {
      return this.update({ where, data: update });
    }

    return this.create({ data: create });
  }
}

let prisma = null;

// Every record that belongs to a college carries its collegeId, so one college's data never mixes
// with another's. Records about a test take the test's college; everything else takes the
// student's college. Set here, on create, so no code path can forget it.
const COLLEGE_FROM = {
  testAttempt: 'assignment',
  assessmentSubmission: 'assignment',
  testFeedback: 'assignment',
  submission: 'user',
  aiHireInterview: 'user',
  aiHireAnswer: 'user',
  notification: 'user',
};

async function collegeOfAssignment(assignmentId) {
  if (!/^[0-9a-f]{24}$/i.test(String(assignmentId || ''))) return null;
  const assignment = await prisma.testAssignment.findUnique({ where: { id: String(assignmentId) }, select: { id: true, collegeId: true } }).catch(() => null);
  return assignment?.collegeId ? String(assignment.collegeId) : null;
}

async function collegeOfUser(userId) {
  if (!/^[0-9a-f]{24}$/i.test(String(userId || ''))) return null;
  const user = await prisma.user.findUnique({ where: { id: String(userId) }, select: { id: true, collegeId: true } }).catch(() => null);
  return user?.collegeId ? String(user.collegeId) : null;
}

async function stampCollege(modelName, data) {
  const source = COLLEGE_FROM[modelName];
  if (!source || data.collegeId) return data;
  const collegeId = (source === 'assignment' ? await collegeOfAssignment(data.assignmentId) : null)
    || await collegeOfUser(data.userId);
  return collegeId ? { ...data, collegeId } : data;
}

function idKey(value) {
  if (value instanceof ObjectId) return value.toHexString();
  return value === null || value === undefined ? '' : String(value);
}

async function loadById(model, ids) {
  const unique = [...new Set(ids.map(idKey).filter(Boolean))];
  if (!unique.length) return new Map();
  const records = await model.findMany({ where: { id: { in: unique } } });
  return new Map(records.map((record) => [idKey(record.id), record]));
}

async function buildIncludeCache(modelName, documents, include) {
  if (modelName !== 'submission' || !documents.length) return null;

  return {
    problems: include.problem ? await loadById(prisma.problem, documents.map((document) => document.problemId)) : null,
    users: include.user ? await loadById(prisma.user, documents.map((document) => document.userId)) : null,
  };
}

async function applyInclude(modelName, document, include, includeCache = null) {
  if (!include || !document) return document;

  if (modelName === 'submission') {
    const result = { ...document };

    if (include.problem) {
      result.problem = includeCache?.problems
        ? includeCache.problems.get(idKey(document.problemId)) ?? null
        : await prisma.problem.findUnique({ where: { id: document.problemId } });
    }

    if (include.user) {
      result.user = includeCache?.users
        ? includeCache.users.get(idKey(document.userId)) ?? null
        : await prisma.user.findUnique({ where: { id: document.userId } });
    }

    return result;
  }

  return document;
}

prisma = {
  user: new MongoModel('user', 'User'),
  verificationToken: new MongoModel('verificationToken', 'VerificationToken'),
  resetToken: new MongoModel('resetToken', 'ResetToken'),
  problem: new MongoModel('problem', 'Problem'),
  submission: new MongoModel('submission', 'Submission'),
  testAssignment: new MongoModel('testAssignment', 'TestAssignment'),
  testAttempt: new MongoModel('testAttempt', 'TestAttempt'),
  notification: new MongoModel('notification', 'Notification'),
  assessmentSubmission: new MongoModel('assessmentSubmission', 'AssessmentSubmission'),
  testFeedback: new MongoModel('testFeedback', 'TestFeedback'),
  monthlyChallenge: new MongoModel('monthlyChallenge', 'MonthlyChallenge'),
  emailLog: new MongoModel('emailLog', 'EmailLog'),
  aiHireInterview: new MongoModel('aiHireInterview', 'AiHireInterview'),
  aiHireAnswer: new MongoModel('aiHireAnswer', 'AiHireAnswer'),
  aiHireAssignment: new MongoModel('aiHireAssignment', 'AiHireAssignment'),
  college: new MongoModel('college', 'College'),
  collegeRoster: new MongoModel('collegeRoster', 'CollegeRoster'),
  async $transaction(operations) {
    return Promise.all(operations);
  },
  async $ping() {
    const db = await getDb();
    return db.command({ ping: 1 });
  },
  async $disconnect() {
    if (mongoClient) {
      await mongoClient.close();
      mongoClient = null;
      clientPromise = null;
      initializationPromise = null;
    }
  },
};

module.exports = prisma;
