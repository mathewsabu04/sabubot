import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const encode = value => Buffer.from(value).toString('base64url');

export async function loadServiceAccount(path) {
  const account = JSON.parse(await readFile(path, 'utf8'));
  for (const field of ['client_email', 'private_key']) {
    if (!account[field]) throw new Error(`Google service account is missing ${field}`);
  }
  return account;
}

export function createServiceAccountTokenProvider({ serviceAccount, fetchImpl = fetch }) {
  let cached;
  return async function getAccessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.expiresAt > now + 60) return cached.token;

    const header = encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = encode(JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: serviceAccount.token_uri || 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    }));
    const unsigned = `${header}.${claims}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const assertion = `${unsigned}.${signer.sign(serviceAccount.private_key, 'base64url')}`;

    const response = await fetchImpl(serviceAccount.token_uri || 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    });
    if (!response.ok) throw new Error(`Google token request failed (${response.status})`);
    const payload = await response.json();
    if (!payload.access_token) throw new Error('Google token response did not contain an access token');
    cached = { token: payload.access_token, expiresAt: now + Number(payload.expires_in || 3600) };
    return cached.token;
  };
}
