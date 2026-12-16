import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { importConnectionFiles } from './importConnectionFiles';

const mockInvoke = vi.mocked(invoke);

const tunnelCommands = {
  name: 'staging',
  beforeConnectCommand: 'amo ssh',
  afterDisconnectCommand: 'amo ssh stop',
};

/** Mocks the backend: `previews` maps file path to its commands (or an error). */
function mockBackend(previews: Record<string, unknown[] | Error>) {
  mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const { filePath } = args as { filePath: string };
    if (cmd === 'connections_import_preview') {
      const preview = previews[filePath];
      if (preview instanceof Error) throw { code: 'PARSE_ERROR', message: preview.message };
      return preview;
    }
    if (cmd === 'connections_import') return { imported: 2 };
    throw new Error(`unexpected ${cmd}`);
  });
}

function importCalls() {
  return mockInvoke.mock.calls.filter(([cmd]) => cmd === 'connections_import');
}

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('importConnectionFiles', () => {
  it('imports without asking when no connection has commands', async () => {
    mockBackend({ '/a.json': [] });
    const confirm = vi.fn();
    const result = await importConnectionFiles(['/a.json'], confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect(result).toEqual({ imported: 2, errors: [] });
    expect(importCalls()).toEqual([
      ['connections_import', { filePath: '/a.json', importCommands: false }],
    ]);
  });

  it('shows the commands of every file and drops them by default', async () => {
    mockBackend({ '/a.json': [tunnelCommands], '/b.json': [] });
    const confirm = vi.fn().mockResolvedValue(false);
    const result = await importConnectionFiles(['/a.json', '/b.json'], confirm);
    expect(confirm).toHaveBeenCalledWith([tunnelCommands]);
    expect(result).toEqual({ imported: 4, errors: [] });
    expect(importCalls().map(([, args]) => args)).toEqual([
      { filePath: '/a.json', importCommands: false },
      { filePath: '/b.json', importCommands: false },
    ]);
  });

  it('imports the commands only when the user opts in', async () => {
    mockBackend({ '/a.json': [tunnelCommands] });
    await importConnectionFiles(['/a.json'], vi.fn().mockResolvedValue(true));
    expect(importCalls()).toEqual([
      ['connections_import', { filePath: '/a.json', importCommands: true }],
    ]);
  });

  it('imports nothing when the user cancels', async () => {
    mockBackend({ '/a.json': [tunnelCommands] });
    const result = await importConnectionFiles(['/a.json'], vi.fn().mockResolvedValue(null));
    expect(result).toBeNull();
    expect(importCalls()).toEqual([]);
  });

  it('reports unreadable files and still imports the others', async () => {
    mockBackend({ '/bad.json': new Error('Invalid connection export file'), '/a.json': [] });
    const result = await importConnectionFiles(['/bad.json', '/a.json'], vi.fn());
    expect(result).toEqual({ imported: 2, errors: ['Invalid connection export file'] });
    expect(importCalls().map(([, args]) => args)).toEqual([
      { filePath: '/a.json', importCommands: false },
    ]);
  });
});
