import { describe, it, expect, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { takeOpenedFiles } from './openedFiles';

describe('takeOpenedFiles', () => {
  it('invokes app_take_opened_files and returns the paths', async () => {
    vi.mocked(invoke).mockResolvedValue(['/x/a.sqlite']);
    await expect(takeOpenedFiles()).resolves.toEqual(['/x/a.sqlite']);
    expect(invoke).toHaveBeenCalledWith('app_take_opened_files');
  });
});
