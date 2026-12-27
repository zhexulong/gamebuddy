import { DatabaseSync } from "node:sqlite";

export function openProfileBackupDatabase(path: string): DatabaseSync {
  return new DatabaseSync(path);
}

export function openReadOnlyProfileBackupDatabase(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true });
}
