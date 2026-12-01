/** Google sign-in: the pure checks that decide whether a Google login is accepted. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { authUrl, checkClaims, checkState, jwtClaims, startFlow } from '../src/lib/google';

const CLIENT = 'client-123.apps.googleusercontent.com';
const now = 1_800_000_000;
const good = { iss: 'https://accounts.google.com', aud: CLIENT, exp: now + 60, email: 'Jordan.R@example.edu', email_verified: true };
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

describe('Google sign-in', () => {
  test('a valid token yields its email', () => {
    assert.deepEqual(checkClaims(jwtClaims(jwt(good)), CLIENT, now), { email: 'Jordan.R@example.edu' });
  });

  test('refuses another app, another issuer, an expired token, an unverified email, or garbage', () => {
    assert.ok('error' in checkClaims({ ...good, aud: 'someone-else' }, CLIENT, now));
    assert.ok('error' in checkClaims({ ...good, iss: 'https://evil.example' }, CLIENT, now));
    assert.ok('error' in checkClaims({ ...good, exp: now - 1 }, CLIENT, now));
    assert.ok('error' in checkClaims({ ...good, email_verified: false }, CLIENT, now));
    assert.ok('error' in checkClaims({ ...good, email: undefined }, CLIENT, now));
    assert.ok('error' in checkClaims(jwtClaims('not-a-jwt'), CLIENT, now));
  });

  test('the state must match the cookie exactly', () => {
    const f = startFlow();
    assert.equal(checkState(f.cookie, f.state), f.verifier);
    assert.equal(checkState(f.cookie, `${f.state.slice(0, -1)}x`), null);
    assert.equal(checkState(undefined, f.state), null);
    assert.equal(checkState(f.cookie, null), null);
    assert.equal(checkState(startFlow().cookie, f.state), null);
  });

  test('the authorization URL uses PKCE and asks only for email', () => {
    const f = startFlow();
    const u = new URL(authUrl({ clientId: CLIENT, redirectUri: 'https://p.example/api/auth/google/callback', state: f.state, challenge: f.challenge }));
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('code_challenge'), f.challenge);
    assert.equal(u.searchParams.get('scope'), 'openid email');
    assert.notEqual(f.challenge, f.verifier);
  });
});
