import { describe, expect, it } from 'vitest';
import { isTransientError, TRANSIENT_WAITS_MS } from './transientError.js';

describe('isTransientError', () => {
  it.each([
    'Overloaded',
    '{"type":"api_error","message":"Lorem"}',
    'API Error: 500 Lorem ipsum',
    'status 502',
    'HTTP 503 Service Unavailable',
    'got 504',
    'error 529',
    'read ECONNRESET',
    'connect ETIMEDOUT 10.0.0.1:443',
    'getaddrinfo ENOTFOUND example.invalid',
    'getaddrinfo EAI_AGAIN example.invalid',
    'socket hang up',
    'TypeError: fetch failed',
    'The session ended without a result.',
  ])('matches %s', (text) => {
    expect(isTransientError(text)).toBe(true);
  });

  it.each([
    'Claude usage limit reached',
    "You've hit your limit",
    'TypeError: x is not a function',
    '',
  ])('does not match %j', (text) => {
    expect(isTransientError(text)).toBe(false);
  });

  it('waits 60 s, then 300 s', () => {
    expect(TRANSIENT_WAITS_MS).toEqual([60_000, 300_000]);
  });
});
