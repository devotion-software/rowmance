/** Files the OS asked Rowmance to open (Finder, the Dock, the shell). */
import { invoke } from '@tauri-apps/api/core';

/**
 * Files opened before the `file:opened` listener was registered, e.g. the file
 * that launched the app. Call once that listener is in place: later files
 * arrive through it instead.
 */
export async function takeOpenedFiles(): Promise<string[]> {
  return invoke<string[]>('app_take_opened_files');
}
