import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const bucket = 'first-glance-screenshots';
const testsTable = '/rest/v1/first_glance_tests';
const responsesTable = '/rest/v1/first_glance_responses';

async function readRecord(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeOnce(path, data) {
  const temporaryPath = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporaryPath, data, { flag: 'wx', mode: 0o600 });
    await link(temporaryPath, path);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function localStore(root) {
  const directory = id => join(root, id);
  const answerDirectory = id => join(directory(id), 'responses');

  return {
    name: 'local files',

    async createTest(test, image) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await mkdir(directory(test.id), { mode: 0o700 });
      try {
        await mkdir(answerDirectory(test.id), { mode: 0o700 });
        await writeFile(join(directory(test.id), 'image'), image, { flag: 'wx', mode: 0o600 });
        await writeOnce(join(directory(test.id), 'test.json'), JSON.stringify(test));
      } catch (error) {
        await rm(directory(test.id), { recursive: true, force: true });
        throw error;
      }
    },

    getTest(id) {
      return readRecord(join(directory(id), 'test.json'));
    },

    getScreenshot(test) {
      return readFile(join(directory(test.id), 'image'));
    },

    saveResponse(entry) {
      const path = join(answerDirectory(entry.test_id), entry.id + '.json');
      return writeOnce(path, JSON.stringify(entry));
    },

    async getResponses(id) {
      const root = answerDirectory(id);
      const files = (await readdir(root)).filter(file => file.endsWith('.json'));
      const entries = await Promise.all(files.map(file => readRecord(join(root, file))));
      return entries.sort((first, second) => second.created_at.localeCompare(first.created_at));
    },
  };
}

function supabaseStore(projectUrl, secretKey, serviceRoleKey) {
  const project = new URL(projectUrl);
  if (!['https:', 'http:'].includes(project.protocol) || project.pathname !== '/' ||
      project.username || project.password || project.search || project.hash ||
      (project.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(project.hostname))) {
    throw new Error('SUPABASE_URL must be the project origin. HTTP is supported for loopback only.');
  }

  const authHeaders = { apikey: secretKey || serviceRoleKey };
  if (!secretKey) authHeaders.authorization = 'Bearer ' + serviceRoleKey;

  async function request(path, options = {}) {
    const response = await fetch(new URL(path, project), {
      ...options,
      headers: { ...authHeaders, ...options.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Supabase ' + (options.method || 'GET') + ' returned HTTP ' + response.status + '.');
    }
    return response;
  }

  function insert(path, data, prefer = 'return=minimal') {
    return request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', prefer },
      body: JSON.stringify(data),
    });
  }

  return {
    name: 'Supabase Storage and Postgres',

    async createTest(test, image) {
      await request('/storage/v1/object/' + bucket + '/' + test.id, {
        method: 'POST',
        headers: { 'content-type': test.mime, 'cache-control': 'max-age=0' },
        body: image,
      });

      try {
        await insert(testsTable, test);
      } catch (error) {
        // An HTTP error confirms the row was rejected. A timeout or upstream failure
        // is ambiguous, so confirm the row before removing the uploaded screenshot.
        try {
          if (await this.getTest(test.id)) return;
          await request('/storage/v1/object/' + bucket, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prefixes: [test.id] }),
          });
        } catch {
          console.error('Could not confirm or clean up an incomplete Supabase upload.');
        }
        throw error;
      }
    },

    async getTest(id) {
      const response = await request(testsTable + '?id=eq.' + id + '&select=id,mime,owner_hash,created_at');
      const [test] = await response.json();
      return test || null;
    },

    async getScreenshot(test) {
      const response = await request('/storage/v1/object/authenticated/' + bucket + '/' + test.id);
      return Buffer.from(await response.arrayBuffer());
    },

    async saveResponse(entry) {
      await insert(responsesTable + '?on_conflict=id', entry, 'resolution=ignore-duplicates,return=minimal');
    },

    async getResponses(id) {
      const entries = [];
      const pageSize = 200;
      while (true) {
        const query = new URLSearchParams({
          select: 'id,answer,would_use,use_case,created_at',
          test_id: 'eq.' + id,
          order: 'created_at.desc,id.desc',
          limit: String(pageSize),
        });
        if (entries.length) {
          const cursor = entries.at(-1);
          query.set('or', '(created_at.lt.' + cursor.created_at +
            ',and(created_at.eq.' + cursor.created_at + ',id.lt.' + cursor.id + '))');
        }
        const response = await request(responsesTable + '?' + query);
        const page = await response.json();
        entries.push(...page);
        if (page.length < pageSize) return entries;
      }
    },
  };
}

export function createStore() {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL && !SUPABASE_SECRET_KEY && !SUPABASE_SERVICE_ROLE_KEY) {
    return localStore(resolve(process.env.FIRST_GLANCE_DATA_DIR || '.data'));
  }
  if (!SUPABASE_URL || (!SUPABASE_SECRET_KEY && !SUPABASE_SERVICE_ROLE_KEY)) {
    throw new Error('Set SUPABASE_URL and a server-only Supabase key together.');
  }
  if (SUPABASE_SECRET_KEY && !SUPABASE_SECRET_KEY.startsWith('sb_secret_')) {
    throw new Error('SUPABASE_SECRET_KEY expects a Supabase secret key. Use SUPABASE_SERVICE_ROLE_KEY for a legacy JWT.');
  }
  return supabaseStore(SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY);
}
