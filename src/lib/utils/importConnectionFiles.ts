import * as connectionsApi from '$lib/tauri/connections';
import type { ImportedConnectionCommands } from '$lib/tauri/connections';
import { errorMessage } from '$lib/utils/errors';

export interface ImportConnectionFilesResult {
  imported: number;
  errors: string[];
}

/**
 * Imports connection files. When any of their connections have before/after
 * shell commands, `confirmCommands` is shown them first: it resolves to
 * whether to import the commands too, or null to cancel the import.
 * Returns null when cancelled.
 */
export async function importConnectionFiles(
  paths: string[],
  confirmCommands: (_commands: ImportedConnectionCommands[]) => Promise<boolean | null>,
): Promise<ImportConnectionFilesResult | null> {
  const errors: string[] = [];
  const readable: string[] = [];
  const commands: ImportedConnectionCommands[] = [];
  for (const filePath of paths) {
    try {
      commands.push(...(await connectionsApi.previewConnectionImport(filePath)));
      readable.push(filePath);
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }

  let importCommands = false;
  if (commands.length > 0) {
    const choice = await confirmCommands(commands);
    if (choice === null) return null;
    importCommands = choice;
  }

  let imported = 0;
  for (const filePath of readable) {
    try {
      const result = await connectionsApi.importConnections(filePath, importCommands);
      imported += result.imported;
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }
  return { imported, errors };
}
