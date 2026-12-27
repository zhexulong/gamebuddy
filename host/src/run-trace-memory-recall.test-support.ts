import { DatabaseSync } from "node:sqlite";

export function openRunTraceMemoryDatabase(path: string): DatabaseSync {
  return new DatabaseSync(path);
}
