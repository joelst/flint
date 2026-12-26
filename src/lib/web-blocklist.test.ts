import { describe, expect, it } from 'vitest';
import { canonicalBlockHost, hostBlocked, mergeBlocklists, parseBlocklistText } from './web-blocklist';

describe('web blocklist', () => {
  it('blocks a listed host and its subdomains, not a name that merely ends the same way', () => {
    const list = mergeBlocklists(undefined, ['example.com'], []);
    expect(hostBlocked('example.com', list)).toBe(true);
    expect(hostBlocked('sub.example.com', list)).toBe(true);
    expect(hostBlocked('notexample.com', list)).toBe(false);
    expect(hostBlocked('localhost', [])).toBe(true);
    expect(hostBlocked('metadata.google.internal', mergeBlocklists())).toBe(true);
  });

  it('keeps hostnames and lists lines that are paths, ports, or wildcards', () => {
    const parsed = parseBlocklistText('example.com\nhttps://example.com/a\n*.example.com\nexample.com:443\n');
    expect(parsed.hosts).toEqual(['example.com']);
    expect(parsed.rejected).toEqual(['https://example.com/a', '*.example.com', 'example.com:443']);
    expect(mergeBlocklists(['localhost'], parsed.hosts, [])).toEqual(['localhost', 'example.com']);
  });

  it('normalizes a pasted entry and rejects a 100,000-dot one in well under a second', () => {
    expect(canonicalBlockHost(' Example.COM. ')).toBe('example.com');
    // A /\.+$/ pattern restarts at every dot of a run, so its time grows with the square of the run.
    const start = performance.now();
    expect(canonicalBlockHost(`${'.'.repeat(100_000)}x`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('rejects a host whose labels are not DNS labels', () => {
    const malformed = ['.example.com', 'example..com', '-example.com'];
    for (const entry of malformed) {
      expect(canonicalBlockHost(entry)).toBeNull();
    }
    const parsed = parseBlocklistText(
      '.example.com\nexample..com\n-example.com\nexample.com\nsub.example.com\nnotexample.com\n',
    );
    expect(parsed.rejected).toEqual(malformed);
    expect(parsed.hosts).toEqual(['example.com', 'sub.example.com', 'notexample.com']);
  });

  it('accepts a 63-character label and rejects a 64-character one', () => {
    const longest = 'a'.repeat(63);
    expect(canonicalBlockHost(`${longest}.example.com`)).toBe(`${longest}.example.com`);
    expect(canonicalBlockHost(`${longest}a.example.com`)).toBeNull();
  });
});
