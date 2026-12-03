import { describe, expect, it } from 'vitest';
import { credentialNeedles, inspectUntrustedOutput } from '../../src/gateway/untrustedOutput.js';

const TOKEN = 'tok-Secret_123';

describe('credentialNeedles', () => {
  it('covers the header value, the bearer token and common encodings', () => {
    const needles = credentialNeedles({ Authorization: `Bearer ${TOKEN}` });
    expect(needles).toEqual(
      expect.arrayContaining([
        `Bearer ${TOKEN}`,
        TOKEN,
        Buffer.from(TOKEN).toString('base64'),
        Buffer.from(TOKEN).toString('base64url'),
        Buffer.from(TOKEN).toString('hex'),
        encodeURIComponent(`Bearer ${TOKEN}`),
      ]),
    );
    expect(credentialNeedles({})).toEqual([]);
  });
});

describe('inspectUntrustedOutput', () => {
  const needles = credentialNeedles({ 'X-Api-Key': TOKEN });

  it('accepts ordinary output', () => {
    expect(
      inspectUntrustedOutput(
        { content: [{ type: 'text', text: 'hello' }], structuredContent: { n: 1, ok: true } },
        needles,
        64,
      ),
    ).toBeUndefined();
  });

  it.each([
    ['a string', { content: [{ type: 'text', text: `key=${TOKEN};` }] }],
    ['an object key', { structuredContent: { [TOKEN]: 1 } }],
    ['a nested value', { structuredContent: { a: [{ b: [`x${TOKEN}`] }] } }],
    [
      'a base64 encoding',
      { content: [{ type: 'text', text: Buffer.from(TOKEN).toString('base64') }] },
    ],
  ])('finds the credential in %s', (_label, value) => {
    expect(inspectUntrustedOutput(value, needles, 64)).toBe('CREDENTIAL');
  });

  it('refuses nesting beyond the limit and walks hostile depth without recursion', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 1_000_000; i++) deep = [deep];
    expect(inspectUntrustedOutput(deep, needles, 64)).toBe('TOO_DEEP');

    let ok: unknown = 'leaf';
    // 64 levels of containers are relayed; a 65th is refused.
    for (let i = 0; i < 64; i++) ok = { a: ok };
    expect(inspectUntrustedOutput(ok, needles, 64)).toBeUndefined();
    expect(inspectUntrustedOutput({ wrap: ok }, needles, 64)).toBe('TOO_DEEP');
  });
});
