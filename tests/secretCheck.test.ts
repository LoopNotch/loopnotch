/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { detectSecrets } from '../src/handoff/index';

describe('detectSecrets', () => {
  it('returns empty findings for safe summary text', () => {
    const res = detectSecrets(
      'В выбранных журналах команда 1 запускалась 3 раза в 2 сессиях. Последний запуск прошёл успешно.'
    );
    expect(res.hasFindings).toBe(false);
    expect(res.totalMatches).toBe(0);
    expect(res.findings).toEqual([]);
  });

  it('detects API keys, JWTs, Bearer/Basic headers, PEM keys, connection URLs, and sensitive assignments without echoing matched values', () => {
    const secrets = [
      'sk-1234567890abcdef12345678',
      'sk-proj-abc123def456ghi789',
      'sk-ant-api03-1234567890abcdef',
      'AIzaSyDummyGoogleApiKey123456789',
      'ghp_1234567890abcdef1234567890abcdef',
      'github_pat_1234567890_abcdef1234567890',
      'AKIAIOSFODNN7EXAMPLE',
      'xoxb-1234567890-1234567890-abcdef',
      'sk_live_51NxYz1234567890abcd',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'Bearer superSecretTokenValue12345',
      '-----BEGIN RSA PRIVATE KEY-----',
      'postgres://admin:verySecretPass123@db.internal:5432/prod',
      'DB_PASSWORD="mySuperSecretPassword!"',
    ];

    const text = secrets.join('\n');
    const result = detectSecrets(text);

    expect(result.hasFindings).toBe(true);
    expect(result.totalMatches).toBeGreaterThanOrEqual(secrets.length);

    const categories = new Set(result.findings.map((f) => f.category));
    expect(categories.has('api_key')).toBe(true);
    expect(categories.has('jwt_token')).toBe(true);
    expect(categories.has('bearer_token')).toBe(true);
    expect(categories.has('private_key')).toBe(true);
    expect(categories.has('connection_string')).toBe(true);
    expect(categories.has('sensitive_assignment')).toBe(true);

    // Ensure NO matched secret text or fragment is ever returned in the result object
    const serialized = JSON.stringify(result);
    for (const secret of secrets) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain('verySecretPass123');
    expect(serialized).not.toContain('mySuperSecretPassword');
    expect(serialized).not.toContain('superSecretTokenValue12345');
    expect(serialized).not.toContain('AKIAIOSFODNN7EXAMPLE');

    const resultEn = detectSecrets(text, 'en');
    expect(resultEn.hasFindings).toBe(true);
    expect(resultEn.findings.some((f) => f.label === 'Possible API keys or service tokens')).toBe(
      true
    );
    expect(resultEn.findings.some((f) => f.label === 'Possible JWT tokens')).toBe(true);
    expect(JSON.stringify(resultEn)).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });
});
