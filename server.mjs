import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createStore } from './persistence.mjs';

const durationMs = 5000;
const maximumImageBytes = 8_000_000;
const maximumAnswerLength = 600;
const attemptLifetimeMs = 2 * 60 * 60 * 1000;
const attemptSecret = process.env.FIRST_GLANCE_SESSION_SECRET || randomBytes(32);
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const testId = 'sample|' + uuid;
const apiRoute = new RegExp('^/api/tests/(' + testId + ')(?:/(screenshot|start|responses|results))?$');
const pageRoute = new RegExp('^/(?:test/(' + testId + ')|results/(' + uuid + '))/?$');
const ownerKeyPattern = /^[A-Za-z0-9_-]{32}$/;
const attemptPattern = new RegExp('^(' + uuid + ')\\.([0-9]{13})\\.([a-f0-9]{64})$');
const store = createStore();
const sample = { id: 'sample', mime: 'image/png' };

const assets = new Map([
  ['/app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'text/css; charset=utf-8'],
  ['/sample-homepage.png', 'image/png'],
  ['/icon.png', 'image/png'],
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, type, body) {
  response.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  response.end(body);
}

function json(response, status, value) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    throw new HttpError(413, 'This file or answer is too large.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new HttpError(413, 'This file or answer is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new HttpError(415, 'Send your answer as JSON.');
  }
  const body = await readBody(request, 8192);
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'The answer could not be read.');
  }
}

function imageMime(buffer) {
  if (buffer.length >= 33 && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      buffer.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
  if (buffer.length >= 4 && buffer.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (buffer.length >= 16 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function ownerHash(key) {
  return createHash('sha256').update(key).digest('hex');
}

function secureMatch(first, second) {
  return timingSafeEqual(Buffer.from(first, 'hex'), Buffer.from(second, 'hex'));
}

function attemptSignature(id, attempt) {
  return createHmac('sha256', attemptSecret).update(id + '.' + attempt).digest('hex');
}

function issueAttempt(id) {
  const attempt = randomUUID() + '.' + Date.now();
  return attempt + '.' + attemptSignature(id, attempt);
}

function readAttempt(token, id) {
  const match = typeof token === 'string' && attemptPattern.exec(token);
  if (!match) throw new HttpError(400, 'Open the test link to begin a new test.');
  const [, responseId, issuedAt, signature] = match;
  if (!secureMatch(signature, attemptSignature(id, responseId + '.' + issuedAt))) {
    throw new HttpError(400, 'Open the test link to begin a new test.');
  }
  const age = Date.now() - Number(issuedAt);
  if (age < durationMs) throw new HttpError(409, 'Finish viewing the screenshot before answering.');
  if (age > attemptLifetimeMs) throw new HttpError(400, 'This attempt expired. Open the test link to begin again.');
  return responseId;
}

async function createTest(request, response) {
  const uploadedType = request.headers['content-type']?.split(';')[0] || '';
  const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
  if (!imageTypes.includes(uploadedType)) {
    throw new HttpError(415, 'Choose a PNG, JPG, or WebP screenshot.');
  }
  const image = await readBody(request, maximumImageBytes);
  const mime = imageMime(image);
  if (mime !== uploadedType) throw new HttpError(415, 'This file could not be read as a screenshot.');

  const id = randomUUID();
  const key = randomBytes(24).toString('base64url');
  await store.createTest({ id, mime, owner_hash: ownerHash(key), created_at: new Date().toISOString() }, image);
  json(response, 201, { participantPath: '/test/' + id, resultsPath: '/results/' + id + '#key=' + key });
}

async function handleTest(request, response, id, action) {
  const test = id === sample.id ? sample : await store.getTest(id);
  if (!test) throw new HttpError(404, 'This test link could not be found.');

  if (request.method === 'GET' && !action) {
    return json(response, 200, { durationMs, sample: id === sample.id });
  }

  if (request.method === 'GET' && action === 'screenshot') {
    const screenshot = id === sample.id
      ? await readFile(new URL('./public/sample-homepage.png', import.meta.url))
      : await store.getScreenshot(test);
    return send(response, 200, test.mime, screenshot);
  }

  if (request.method === 'POST' && action === 'start') {
    return json(response, 200, { token: issueAttempt(id), durationMs });
  }

  if (request.method === 'POST' && action === 'responses') {
    const body = await readJson(request);
    const responseId = readAttempt(body?.token, id);
    const answer = typeof body?.answer === 'string' ? body.answer.trim() : '';
    if (!answer || answer.length > maximumAnswerLength || answer.includes('\0')) {
      throw new HttpError(400, 'Write an answer between 1 and 600 characters.');
    }
    const wouldUse = body?.would_use ?? null;
    if (wouldUse !== null && !['yes', 'maybe', 'no'].includes(wouldUse)) {
      throw new HttpError(400, 'Choose Yes, Maybe, or No for whether you would use it.');
    }

    const rawUseCase = body?.use_case;
    if (rawUseCase != null && typeof rawUseCase !== 'string') {
      throw new HttpError(400, 'Use text to describe how you would use it.');
    }
    const useCase = rawUseCase?.trim() || null;
    if (useCase && (useCase.length > maximumAnswerLength || useCase.includes('\0'))) {
      throw new HttpError(400, 'Use 600 characters or fewer for how you would use it.');
    }

    if (id !== sample.id) {
      await store.saveResponse({
        id: responseId,
        test_id: id,
        answer,
        would_use: wouldUse,
        use_case: useCase,
        created_at: new Date().toISOString(),
      });
    }
    return json(response, 201, { received: true });
  }

  if (request.method === 'GET' && action === 'results' && id !== sample.id) {
    const key = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1] || '';
    if (!ownerKeyPattern.test(key) || !secureMatch(ownerHash(key), test.owner_hash)) {
      throw new HttpError(403, 'Open the private results link to view answers.');
    }
    const entries = await store.getResponses(id);
    return json(response, 200, {
      responses: entries.map(({ id, answer, would_use = null, use_case = null, created_at }) => ({
        id, answer, would_use, use_case, created_at,
      })),
    });
  }

  throw new HttpError(404, 'This page could not be found.');
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Robots-Tag', 'noindex, nofollow');
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:",
    "font-src 'self'", "connect-src 'self'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  ].join('; '));
  try {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (request.method === 'POST' && pathname === '/api/tests') {
      return await createTest(request, response);
    }
    const match = apiRoute.exec(pathname);
    if (match) return await handleTest(request, response, match[1], match[2]);
    if (request.method === 'GET' && assets.has(pathname)) {
      const asset = await readFile(new URL('./public' + pathname, import.meta.url));
      return send(response, 200, assets.get(pathname), asset);
    }
    if (request.method === 'GET' && (pathname === '/' || pageRoute.test(pathname))) {
      const page = await readFile(new URL('./public/index.html', import.meta.url));
      return send(response, 200, 'text/html; charset=utf-8', page);
    }
    throw new HttpError(404, 'This page could not be found.');
  } catch (error) {
    if (response.destroyed || response.writableEnded) return;
    if (error instanceof HttpError) return json(response, error.status, { error: error.message });
    console.error(error.message);
    return json(response, 503, { error: 'First Glance could not reach its storage. Try again.' });
  }
});
server.requestTimeout = 30_000;

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4317);
server.listen(port, host, () => console.log('First Glance at http://' + host + ':' + server.address().port + ' · ' + store.name));
