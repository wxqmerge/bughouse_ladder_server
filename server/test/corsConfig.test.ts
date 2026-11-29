import { describe, it, expect } from 'vitest';
import { parseCorsConfig } from '../src/middleware/corsConfig';

describe('parseCorsConfig — defaults', () => {
  it('treats unset as wildcard (non-production)', () => {
    expect(parseCorsConfig(undefined, 'development')).toEqual({ origins: ['*'], wildcard: true });
    expect(parseCorsConfig(undefined, undefined)).toEqual({ origins: ['*'], wildcard: true });
  });

  it('treats blank/whitespace as unset', () => {
    expect(parseCorsConfig('', 'development')).toEqual({ origins: ['*'], wildcard: true });
    expect(parseCorsConfig('   ', 'development')).toEqual({ origins: ['*'], wildcard: true });
  });

  it("accepts '*' as the sole entry", () => {
    expect(parseCorsConfig('*', 'development')).toEqual({ origins: ['*'], wildcard: true });
  });

  it('refuses wildcard defaults in production', () => {
    expect(() => parseCorsConfig(undefined, 'production')).toThrow(/production/);
    expect(() => parseCorsConfig('*', 'production')).toThrow(/production/);
    expect(() => parseCorsConfig('', 'production')).toThrow(/production/);
  });
});

describe('parseCorsConfig — explicit lists', () => {
  it('parses a comma-separated list', () => {
    expect(parseCorsConfig('https://a.com,https://b.com', 'production')).toEqual({
      origins: ['https://a.com', 'https://b.com'],
      wildcard: false,
    });
  });

  it('trims whitespace around entries', () => {
    expect(parseCorsConfig('  https://a.com ,  https://b.com  ', 'production').origins).toEqual([
      'https://a.com',
      'https://b.com',
    ]);
  });

  it('normalizes trailing slash and case via URL.origin', () => {
    expect(parseCorsConfig('HTTPS://A.COM/', 'production').origins).toEqual(['https://a.com']);
  });

  it("rejects '*' mixed into an explicit list (cors matches it literally)", () => {
    expect(() => parseCorsConfig('https://a.com, *', 'development')).toThrow(/sole entry/);
  });
});

describe('parseCorsConfig — invalid entries throw instead of crashing later', () => {
  it('rejects schemeless entries (the classic setup typo)', () => {
    expect(() => parseCorsConfig('mydomain.com', 'development')).toThrow(/invalid URL/);
  });

  it('rejects non-http(s) schemes', () => {
    expect(() => parseCorsConfig('localhost:5173', 'development')).toThrow(/http or https scheme/);
    expect(() => parseCorsConfig('ftp://files.example', 'development')).toThrow(/http or https scheme/);
  });

  it('rejects entries with a path', () => {
    expect(() => parseCorsConfig('https://a.com/app', 'development')).toThrow(/without a path/);
  });

  it('error messages name the offending entry', () => {
    expect(() => parseCorsConfig('https://good.com,garbage', 'development')).toThrow(/"garbage"/);
  });
});
