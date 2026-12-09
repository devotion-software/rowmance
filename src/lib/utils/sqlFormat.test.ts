import { describe, it, expect } from 'vitest';
import { formatSqlText } from './sqlFormat';

const settings = {
  formatKeywordCase: 'upper',
  formatIndentStyle: 'standard',
  formatLinesBetweenQueries: 1,
  formatCompact: false,
  formatStyle: 'expanded',
} as const;

describe('formatSqlText', () => {
  it('formats SQL containing dashboard {{VARIABLE}} tokens', () => {
    const sql = 'select * from orders where created_at > {{START_DATE}} and id = {{ USER_ID }}';
    const result = formatSqlText(sql, 'mysql', settings);
    expect(result).not.toBe(sql);
    expect(result).toContain('SELECT');
    expect(result).toContain('{{START_DATE}}');
    expect(result).toContain('{{ USER_ID }}');
  });

  it('still formats native placeholders', () => {
    const result = formatSqlText('select * from t where a = $1', 'postgresql', settings);
    expect(result).toContain('SELECT');
    expect(result).toContain('$1');
  });
});
