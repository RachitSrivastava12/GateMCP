import { describe, expect, it } from 'vitest';
import {
  canonicalizeIp,
  isPublicAddress,
  UnsafeUrlError,
  validateUpstreamUrl,
} from '../../src/mcp/addressPolicy.js';

const STRICT = { devLoopbackOrigins: [] };

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '100.100.100.200', // Alibaba Cloud metadata
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254', // AWS/GCP/Azure metadata
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.170',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.7',
    '203.0.113.9',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
  ])('blocks IPv4 %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '93.184.215.14'])(
    'allows public IPv4 %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd00:ec2::254', // AWS IPv6 metadata
    'ff02::1',
    '64:ff9b::7f00:1', // NAT64 of 127.0.0.1
    '::7f00:1', // IPv4-compatible
    '2001:db8::1',
    '2001::1', // Teredo
    '2002:7f00:1::1', // 6to4 of 127.0.0.1
    '3fff::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '0:0:0:0:0:ffff:7f00:0001',
  ])('blocks IPv6 %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'])(
    'allows public IPv6 %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each(['', 'localhost', 'example.com', 'fe80::1%en0', '1.2.3', '999.1.1.1'])(
    'rejects non-addresses %j',
    (value) => {
      expect(isPublicAddress(value)).toBe(false);
    },
  );

  it('decodes IPv4-mapped IPv6 to IPv4', () => {
    expect(canonicalizeIp('::ffff:7f00:1')).toEqual({ address: '127.0.0.1', family: 4 });
    expect(canonicalizeIp('[::FFFF:8.8.8.8]')).toEqual({ address: '8.8.8.8', family: 4 });
    expect(canonicalizeIp('2001:DB8:0::1')).toEqual({ address: '2001:db8::1', family: 6 });
  });
});

describe('validateUpstreamUrl', () => {
  it('accepts public https URLs', () => {
    expect(validateUpstreamUrl('https://mcp.example.com/mcp?x=1', STRICT).url.href).toBe(
      'https://mcp.example.com/mcp?x=1',
    );
    expect(validateUpstreamUrl('https://8.8.8.8:8443/mcp', STRICT).devException).toBe(false);
  });

  it.each([
    ['http://mcp.example.com/mcp', /https/],
    ['ftp://mcp.example.com/', /https/],
    ['file:///etc/passwd', /https/],
    ['https://user:pw@mcp.example.com/', /credentials/],
    ['https://token@mcp.example.com/', /credentials/],
    ['https://mcp.example.com/#frag', /fragment/],
    ['https://127.0.0.1/mcp', /private/],
    ['https://2130706433/mcp', /private/], // decimal form of 127.0.0.1
    ['https://0x7f.0.0.1/mcp', /private/],
    ['https://[::1]/mcp', /private/],
    ['https://[::ffff:127.0.0.1]/mcp', /private/],
    ['https://[::ffff:a9fe:a9fe]/mcp', /private/],
    ['https://169.254.169.254/latest/meta-data', /private/],
    ['https://localhost/mcp', /public DNS/],
    ['https://api.localhost/mcp', /public DNS/],
    ['https://metadata.google.internal/', /public DNS/],
    ['https://intranet/mcp', /public DNS/],
    ['not a url', /not valid/],
  ])('rejects %s', (url, message) => {
    expect(() => validateUpstreamUrl(url, STRICT)).toThrow(UnsafeUrlError);
    expect(() => validateUpstreamUrl(url, STRICT)).toThrow(message);
  });

  it('allows only the exact configured development loopback origin', () => {
    const policy = { devLoopbackOrigins: ['http://127.0.0.1:4100'] };
    expect(validateUpstreamUrl('http://127.0.0.1:4100/mcp', policy).devException).toBe(true);
    for (const other of [
      'http://127.0.0.1:4101/mcp',
      'http://127.0.0.2:4100/mcp',
      'http://localhost:4100/mcp',
      'https://127.0.0.1:4100/mcp',
      'http://[::ffff:127.0.0.1]:4100/mcp',
    ]) {
      expect(() => validateUpstreamUrl(other, policy)).toThrow(UnsafeUrlError);
    }
    expect(() => validateUpstreamUrl('http://u:p@127.0.0.1:4100/mcp', policy)).toThrow(
      /credentials/,
    );
  });
});
