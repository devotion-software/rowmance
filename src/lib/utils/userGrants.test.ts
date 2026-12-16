import { describe, it, expect } from 'vitest';
import { rewriteGrantForUser } from './userGrants';

describe('rewriteGrantForUser (MySQL)', () => {
  const from = { username: 'alice', host: '%' };
  const to = { username: 'bob', host: 'localhost' };

  it('moves a privilege grant to the new user', () => {
    expect(rewriteGrantForUser('GRANT SELECT, INSERT ON `app`.* TO `alice`@`%`', from, to)).toBe(
      "GRANT SELECT, INSERT ON `app`.* TO 'bob'@'localhost'",
    );
  });

  it('keeps WITH GRANT OPTION and handles single-quoted grantees', () => {
    expect(
      rewriteGrantForUser("GRANT ALL PRIVILEGES ON *.* TO 'alice'@'%' WITH GRANT OPTION", from, to),
    ).toBe("GRANT ALL PRIVILEGES ON *.* TO 'bob'@'localhost' WITH GRANT OPTION");
  });

  it('rewrites role grants without touching the role name', () => {
    expect(rewriteGrantForUser('GRANT `readers`@`%` TO `alice`@`%`', from, to)).toBe(
      "GRANT `readers`@`%` TO 'bob'@'localhost'",
    );
  });

  it('skips the USAGE row and strips old password hashes', () => {
    expect(rewriteGrantForUser('GRANT USAGE ON *.* TO `alice`@`%`', from, to)).toBeNull();
    expect(
      rewriteGrantForUser(
        "GRANT SELECT ON `app`.* TO 'alice'@'%' IDENTIFIED BY PASSWORD '*ABC'",
        from,
        to,
      ),
    ).toBe("GRANT SELECT ON `app`.* TO 'bob'@'localhost'");
  });

  it('escapes quotes in the new name', () => {
    expect(
      rewriteGrantForUser('GRANT SELECT ON `app`.* TO `alice`@`%`', from, {
        username: "o'neil",
        host: '%',
      }),
    ).toBe("GRANT SELECT ON `app`.* TO 'o''neil'@'%'");
  });
});

describe('rewriteGrantForUser (Postgres)', () => {
  const from = { username: 'alice', host: null };
  const to = { username: 'bob', host: null };

  it('rewrites role attributes and memberships', () => {
    expect(
      rewriteGrantForUser(
        'ALTER ROLE "alice" NOSUPERUSER CREATEDB NOCREATEROLE NOBYPASSRLS;',
        from,
        to,
      ),
    ).toBe('ALTER ROLE "bob" NOSUPERUSER CREATEDB NOCREATEROLE NOBYPASSRLS;');
    expect(rewriteGrantForUser('GRANT "readers" TO "alice";', from, to)).toBe(
      'GRANT "readers" TO "bob";',
    );
  });

  it('skips statements that do not name the source user', () => {
    expect(rewriteGrantForUser('GRANT "readers" TO "carol";', from, to)).toBeNull();
  });
});
