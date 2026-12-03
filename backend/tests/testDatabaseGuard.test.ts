import { describe, expect, it } from 'vitest';
import { assertSafeTestDatabaseUrl } from './db/testDatabase.js';

describe('assertSafeTestDatabaseUrl', () => {
  it('accepts a dedicated *_test database', () => {
    expect(() => {
      assertSafeTestDatabaseUrl(
        'postgresql://u@localhost:5432/gatemcp_test',
        'postgresql://u@localhost:5432/gatemcp_dev',
      );
    }).not.toThrow();
  });

  it.each(['gatemcp_dev', 'postgres', 'intelleum', 'test_gatemcp', 'gatemcp_test_backup'])(
    'refuses database %s',
    (name) => {
      expect(() => {
        assertSafeTestDatabaseUrl(`postgresql://u@localhost:5432/${name}`, undefined);
      }).toThrow(/_test/);
    },
  );

  it('refuses when the test database is the application database', () => {
    expect(() => {
      assertSafeTestDatabaseUrl(
        'postgresql://u@LOCALHOST/gatemcp_test',
        'postgresql://other@localhost:5432/gatemcp_test',
      );
    }).toThrow(/must not be the same/);
  });
});
