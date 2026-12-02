// A mock OpenID Connect provider in Google's place for the console's sign-in on /admin
// (site/app/(site)/admin): discovery, an authorization page where the test picks an account, the
// token endpoint (client secret, PKCE S256) and the keys its RS256 ID tokens verify with. The site
// uses it through ADMIN_OIDC_ISSUER, which accepts only a provider on this machine.
//
// GET /authorize shows one button per account in ACCOUNTS. GET /health for Playwright.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.MOCK_OIDC_PORT ?? 4130);
const CLIENT_ID = process.env.MOCK_OIDC_CLIENT_ID ?? '';
const CLIENT_SECRET = process.env.MOCK_OIDC_CLIENT_SECRET ?? '';
const REDIRECT_URI = process.env.MOCK_OIDC_REDIRECT_URI ?? '';
if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI) {
  throw new Error('mock-oidc.mjs needs MOCK_OIDC_CLIENT_ID, _CLIENT_SECRET and _REDIRECT_URI.');
}
const ISSUER = `http://127.0.0.1:${PORT}`;

/** The accounts the authorization page offers, by the button's label. */
const ACCOUNTS = JSON.parse(process.env.MOCK_OIDC_ACCOUNTS ?? '{}');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = randomBytes(8).toString('hex');
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

/** Codes waiting for the token endpoint: one use each, as at Google. */
const codes = new Map();

const b64url = (value) => Buffer.from(value).toString('base64url');

function idToken(claims) {
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }))}.${b64url(JSON.stringify(claims))}`;
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
}

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function form(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return new URLSearchParams(body);
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', ISSUER);
  try {
    if (url.pathname === '/health') return send(response, 200, { ok: true });

    if (url.pathname === '/.well-known/openid-configuration') {
      return send(response, 200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        claims_supported: ['sub', 'email', 'email_verified', 'iss', 'aud', 'iat', 'exp', 'nonce'],
      });
    }

    if (url.pathname === '/jwks') return send(response, 200, { keys: [JWK] });

    if (url.pathname === '/authorize' && request.method === 'GET') {
      const p = url.searchParams;
      const problems = [];
      if (p.get('client_id') !== CLIENT_ID) problems.push('client_id');
      if (p.get('redirect_uri') !== REDIRECT_URI) problems.push('redirect_uri');
      if (p.get('response_type') !== 'code') problems.push('response_type');
      if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge'))
        problems.push('pkce');
      if (!p.get('state') || !p.get('nonce')) problems.push('state or nonce');
      if (problems.length)
        return send(response, 400, `Bad request: ${problems.join(', ')}`, 'text/plain');
      const hidden = ['state', 'nonce', 'code_challenge', 'redirect_uri', 'scope']
        .map(
          (name) => `<input type="hidden" name="${name}" value="${escapeHtml(p.get(name) ?? '')}">`,
        )
        .join('');
      const buttons = Object.keys(ACCOUNTS)
        .map(
          (label) =>
            `<button name="account" value="${escapeHtml(label)}">${escapeHtml(label)}</button>`,
        )
        .join('');
      return send(
        response,
        200,
        `<!doctype html><html lang="en"><title>Mock identity provider</title><h1>Choose an account</h1><form method="post" action="/authorize">${hidden}${buttons}<button name="account" value="">Cancel</button></form></html>`,
        'text/html; charset=utf-8',
      );
    }

    if (url.pathname === '/authorize' && request.method === 'POST') {
      const p = await form(request);
      const back = new URL(p.get('redirect_uri') ?? '');
      if (back.href !== REDIRECT_URI) return send(response, 400, 'redirect_uri', 'text/plain');
      back.searchParams.set('state', p.get('state') ?? '');
      const account = ACCOUNTS[p.get('account') ?? ''];
      if (!account) {
        back.searchParams.set('error', 'access_denied');
      } else {
        const code = randomBytes(16).toString('base64url');
        codes.set(code, {
          account,
          nonce: p.get('nonce'),
          challenge: p.get('code_challenge'),
          redirectUri: back.href.split('?')[0],
          scope: p.get('scope'),
        });
        back.searchParams.set('code', code);
      }
      response.writeHead(302, { location: back.href });
      return response.end();
    }

    if (url.pathname === '/token' && request.method === 'POST') {
      const p = await form(request);
      let id = p.get('client_id');
      let secret = p.get('client_secret');
      const basic = request.headers.authorization?.match(/^Basic (.+)$/)?.[1];
      if (basic) {
        [id, secret] = Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent);
      }
      if (id !== CLIENT_ID || secret !== CLIENT_SECRET)
        return send(response, 401, { error: 'invalid_client' });
      const grant = codes.get(p.get('code') ?? '');
      codes.delete(p.get('code') ?? '');
      const verifier = p.get('code_verifier') ?? '';
      if (
        p.get('grant_type') !== 'authorization_code' ||
        !grant ||
        p.get('redirect_uri') !== grant.redirectUri ||
        createHash('sha256').update(verifier).digest('base64url') !== grant.challenge
      ) {
        return send(response, 400, { error: 'invalid_grant' });
      }
      const now = Math.floor(Date.now() / 1000);
      return send(response, 200, {
        access_token: randomBytes(16).toString('base64url'),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: grant.scope,
        id_token: idToken({
          iss: ISSUER,
          aud: CLIENT_ID,
          sub: grant.account.sub,
          email: grant.account.email,
          email_verified: grant.account.email_verified,
          nonce: grant.nonce,
          iat: now,
          exp: now + 3600,
        }),
      });
    }

    send(response, 404, { error: 'not_found' });
  } catch (error) {
    // The error goes to this test server's log, never to the response.
    console.error(error);
    send(response, 500, { error: 'server_error' });
  }
}).listen(PORT, '127.0.0.1');
