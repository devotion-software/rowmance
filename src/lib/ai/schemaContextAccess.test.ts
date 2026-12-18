import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defaultDialectInfo } from '$lib/utils/dialect';

vi.mock('$lib/tauri/schema', () => ({
  listTables: vi.fn(async () => [{ name: 'users' }, { name: 'secrets' }, { name: 'payments' }]),
  listAllColumns: vi.fn(async () => [
    { tableName: 'users', name: 'id', dataType: 'int', isPrimaryKey: true, nullable: false },
    { tableName: 'users', name: 'secret_id', dataType: 'int', isForeignKey: true, nullable: true },
    { tableName: 'secrets', name: 'token', dataType: 'text', nullable: false },
    { tableName: 'payments', name: 'amount', dataType: 'int', nullable: false },
  ]),
  listForeignKeys: vi.fn(async (_c: string, _d: string, table: string) =>
    table === 'users'
      ? [{ columns: ['secret_id'], referencedTable: 'secrets', referencedColumns: ['id'] }]
      : [],
  ),
}));

const executeQuery = vi.fn(async (..._args: unknown[]) => ({
  columns: [{ name: 'x' }],
  rows: [[1]],
}));
vi.mock('$lib/tauri/query', () => ({
  executeQuery: (...args: unknown[]) => executeQuery(...args),
}));

describe('buildSchemaContext with AI table limits', () => {
  beforeEach(async () => {
    executeQuery.mockClear();
    const { useSettings } = await import('$lib/stores/settings.svelte');
    await useSettings().set('aiTableAccess', {
      'c1|app|secrets': 'hidden',
      'c1|app|payments': 'no_data',
    });
  });

  it('leaves hidden tables out and sends no data from limited ones', async () => {
    const { buildSchemaContext } = await import('./service');
    const context = await buildSchemaContext(
      'c1',
      'app',
      'structure_and_data',
      3,
      defaultDialectInfo,
    );
    expect(context).toContain('users:');
    expect(context).toContain('payments:\n    amount');
    expect(context).not.toContain('secrets');
    expect(context).not.toContain('token');
    const sampled = executeQuery.mock.calls.map((c) => String(c[1]));
    expect(sampled.some((sql) => sql.includes('users'))).toBe(true);
    expect(sampled.some((sql) => sql.includes('payments') || sql.includes('secrets'))).toBe(false);
  });

  it('refuses to summarise results that read a limited table', async () => {
    const { summariseResult } = await import('./service');
    const config = {
      provider: 'claude' as const,
      model: 'm',
      apiKey: 'k',
      baseUrl: '',
      contextLevel: 'structure_and_data' as const,
      dataSampleRows: 3,
    };
    await expect(
      summariseResult(config, 'SELECT * FROM payments', ['amount'], [[1]], 'c1', 'app'),
    ).rejects.toThrow(/payments/);
  });
});
