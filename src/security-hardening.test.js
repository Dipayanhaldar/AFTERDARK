import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const ROOT_DIR = process.cwd();

function makeMockRes() {
  const headers = {};
  const chunks = [];
  return {
    statusCode: 200,
    headers,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    end(payload = '') {
      if (payload) chunks.push(String(payload));
    },
    getJson() {
      const text = chunks.join('');
      return text ? JSON.parse(text) : null;
    }
  };
}

function makeMockReq({ method = 'GET', url = '/api/health', headers = {}, body = null } = {}) {
  const payload = body === null ? '' : JSON.stringify(body);
  const req = Readable.from(payload ? [payload] : []);
  req.method = method;
  req.url = url;
  req.headers = { host: 'afterdark-social-universe.vercel.app', ...headers };
  return req;
}

test('CORS allows trusted AFTERDARK origins with credentials and rejects untrusted origins', async () => {
  const { default: handler, resolveAllowedCorsOrigin } = await import('../api/[...route].js');

  // 1. Trusted production, project preview, Capacitor, localhost, and same-origin requests
  const allowedOrigins = [
    'https://afterdark-social-universe.vercel.app',
    'https://afterdark-social-universe-git-main.vercel.app',
    'capacitor://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ];

  for (const origin of allowedOrigins) {
    const decision = resolveAllowedCorsOrigin({
      headers: { origin, host: 'afterdark-social-universe.vercel.app' }
    });
    assert.equal(decision.originAllowed, true, `Expected ${origin} to be allowed`);
    assert.equal(decision.allowedOrigin, origin);

    const req = makeMockReq({ method: 'OPTIONS', url: '/api/health', headers: { origin } });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 204);
    assert.equal(res.getHeader('access-control-allow-origin'), origin);
    assert.equal(res.getHeader('access-control-allow-credentials'), 'true');
    assert.equal(res.getHeader('vary'), 'Origin');
  }

  // 2. Untrusted origins MUST NOT be reflected or granted credentials; OPTIONS returns 403
  const blockedOrigins = [
    'https://evil.example',
    'https://attacker.vercel.app',
    'https://evil-afterdark-social-universe.vercel.app',
    'null'
  ];

  for (const origin of blockedOrigins) {
    const decision = resolveAllowedCorsOrigin({
      headers: { origin, host: 'afterdark-social-universe.vercel.app' }
    });
    assert.equal(decision.originAllowed, false, `Expected ${origin} to be blocked`);
    assert.equal(decision.allowedOrigin, '');

    const req = makeMockReq({ method: 'OPTIONS', url: '/api/health', headers: { origin } });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.getHeader('access-control-allow-origin'), undefined);
    assert.equal(res.getHeader('access-control-allow-credentials'), undefined);
    assert.equal(res.getHeader('vary'), 'Origin');
  }

  // 3. No Origin header (same-origin/non-browser): never emit wildcard * paired with credentials
  const noOriginReq = makeMockReq({ method: 'GET', url: '/api/health', headers: {} });
  const noOriginRes = makeMockRes();
  await handler(noOriginReq, noOriginRes);
  assert.equal(noOriginRes.statusCode, 200);
  assert.equal(noOriginRes.getHeader('access-control-allow-origin'), undefined);
  assert.equal(noOriginRes.getHeader('access-control-allow-credentials'), undefined);
});

test('Public API metadata endpoints do not expose secrets, keystore files, or internal repository paths', async () => {
  const { default: handler } = await import('../api/[...route].js');

  for (const endpoint of ['/api/health', '/api/version', '/api/guest-repo/manifest']) {
    const req = makeMockReq({ method: 'GET', url: endpoint });
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    const serialized = JSON.stringify(res.getJson());
    assert.equal(serialized.includes('AFTERDARK_SESSION_SECRET'), false);
    assert.equal(serialized.includes('MONGODB_URI'), false);
    assert.equal(serialized.includes('afterdark-upload.jks'), false);
    assert.equal(serialized.includes('KEYSTORE_CREDENTIALS'), false);
    assert.equal(serialized.includes('.github/workflows'), false);
    assert.equal(serialized.includes('src/main.jsx'), false);
  }
});

test('Protected API routes reject unauthenticated requests with 401', async () => {
  const { default: handler } = await import('../api/[...route].js');

  const protectedChecks = [
    { method: 'GET', url: '/api/couple/my-invite' },
    { method: 'GET', url: '/api/couple/messages' },
    { method: 'GET', url: '/api/guest/session' }
  ];

  for (const check of protectedChecks) {
    const req = makeMockReq(check);
    const res = makeMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 401, `Expected 401 for unauthenticated ${check.url}`);
  }
});

test('Repository workflows, .gitignore, and client sources contain zero hardcoded signing passwords, keystore uploads, or internal prompt leaks', () => {
  const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');
  for (const requiredPattern of [
    '.env',
    '*.jks',
    '*.keystore',
    'firebase-applet-config.json',
    'KEYSTORE_CREDENTIALS.txt',
    'KEYSTORE-CREDENTIALS.txt'
  ]) {
    assert.equal(
      gitignore.includes(requiredPattern),
      true,
      `Expected .gitignore to include ${requiredPattern}`
    );
  }

  const workflowDir = path.join(ROOT_DIR, '.github', 'workflows');
  for (const file of fs.readdirSync(workflowDir)) {
    if (!file.endsWith('.yml') && !file.endsWith('.yaml')) continue;
    const content = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    assert.equal(
      content.includes('AfterDarkIndus2026'),
      false,
      `Workflow ${file} must not contain hardcoded keystore password`
    );
    assert.equal(
      /^\s*afterdark-upload\.jks\s*$/m.test(content),
      false,
      `Workflow ${file} must never upload afterdark-upload.jks as a release or artifact`
    );
    assert.equal(
      /^\s*KEYSTORE[-_]CREDENTIALS\.txt\s*$/m.test(content),
      false,
      `Workflow ${file} must never upload KEYSTORE_CREDENTIALS.txt`
    );
  }

  const clientFilesToCheck = [
    'src/couple-sync.js',
    'guest-site/src/couple-sync.js',
    'src/version-manifest.js',
    'guest-site/src/version-manifest.js',
    'src/commerce-catalog.jsx',
    'guest-site/src/commerce-catalog.jsx',
    'docs/PRODUCTION_PUBLISHING_KEYSTORE_GUIDE.md'
  ];
  for (const relPath of clientFilesToCheck) {
    const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    assert.equal(content.includes('AfterDarkIndus2026'), false, `${relPath} leaked keystore password`);
    assert.equal(content.includes('VITE_MERCHANT_UPI_VPA'), false, `${relPath} still references VITE_MERCHANT_UPI_VPA`);
    assert.equal(content.includes('afterdark.merchant'), false, `${relPath} still references afterdark.merchant`);
    assert.equal(content.includes('AI Studio'), false, `${relPath} exposes internal tooling mention`);
  }
});
