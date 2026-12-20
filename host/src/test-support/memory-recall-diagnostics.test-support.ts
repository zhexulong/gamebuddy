import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { resolveGameBuddyMemoryProjectPath } from "@cortexkit/pi-magic-context/memory";

function findContextDb(root: string): string | undefined {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const fullPath = join(root, entry.name);
    if (entry.isDirectory()) {
      const found = findContextDb(fullPath);
      if (found !== undefined) return found;
    } else if (entry.name === "context.db") {
      return fullPath;
    }
  }
  return undefined;
}

export function recallDiagnostics(root: string, continuityId: string, needle: string): string {
  const dbPath = findContextDb(root);
  if (dbPath === undefined) return JSON.stringify({ stage: "context_db_missing" });
  const projectPath = resolveGameBuddyMemoryProjectPath(root, continuityId);
  const db = new DatabaseSync(dbPath);
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('memories', 'memories_fts', 'memories_cjk_fts') ORDER BY name",
      )
      .all();
    const targets = db
      .prepare(
        "SELECT id, category, status, importance, length(content) AS contentLength FROM memories WHERE project_path = ? AND instr(content, ?) > 0 ORDER BY id",
      )
      .all(projectPath, needle);
    const cjkRows = db.prepare("SELECT COUNT(*) AS count FROM memories_cjk_fts").get();
    const targetCjk = db
      .prepare(
        "SELECT rowid, category, length(content_tokens) AS tokenLength, content_tokens FROM memories_cjk_fts WHERE rowid IN (SELECT id FROM memories WHERE project_path = ? AND instr(content, ?) > 0)",
      )
      .all(projectPath, needle);
    let migrations: unknown = null;
    try {
      migrations = db.prepare("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 5").all();
    } catch (error) {
      migrations = String(error);
    }
    return JSON.stringify({
      stage: "context_db_opened",
      node: process.versions.node,
      sqlite: process.versions.sqlite,
      dbPath,
      projectPath,
      tables,
      targets,
      cjkRows,
      targetCjk,
      migrations,
    });
  } catch (error) {
    return JSON.stringify({ stage: "diagnostics_failed", error: String(error) });
  } finally {
    db.close();
  }
}
