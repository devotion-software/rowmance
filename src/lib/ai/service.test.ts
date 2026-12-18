import { describe, it, expect } from 'vitest';
import { buildAmendUserMessage, buildGenerateUserMessage, extractSql } from './service';

const schema = `Database: app\n\nTables:\n\nmembers:\n    id int [PK]\n    email varchar\n\norders:\n    id int [PK]\n`;

describe('buildGenerateUserMessage', () => {
  it('frames a question as a query task and lists the real tables', () => {
    const msg = buildGenerateUserMessage('how can i get all the emails?', schema);
    expect(msg).toContain('Write one SQL query for this request:');
    expect(msg).toContain('how can i get all the emails?');
    expect(msg).toContain('members, orders');
  });

  it('works without schema context', () => {
    const msg = buildGenerateUserMessage('get all emails');
    expect(msg).not.toContain('Use only these tables');
  });
});

describe('extractSql', () => {
  it('takes a fenced block', () => {
    expect(extractSql('Here you go:\n```sql\nSELECT 1;\n```\nDone')).toBe('SELECT 1;');
  });

  it('drops leading prose before the SQL', () => {
    expect(extractSql('You can use:\nSELECT email\nFROM members;')).toBe(
      'SELECT email\nFROM members;',
    );
  });

  it('keeps a plain SQL reply as is', () => {
    expect(extractSql('  WITH x AS (SELECT 1) SELECT * FROM x  ')).toBe(
      'WITH x AS (SELECT 1) SELECT * FROM x',
    );
  });
});

describe('buildAmendUserMessage', () => {
  it('includes the query and the requested change', () => {
    const msg = buildAmendUserMessage('  SELECT * FROM users  ', ' only active ones ');
    expect(msg).toContain('SELECT * FROM users\n');
    expect(msg).toContain('Change requested:\nonly active ones');
    expect(msg).toContain('whole changed query');
  });
});
