import { existsSync, readdirSync, readFileSync } from "node:fs";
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
    let cjkNeedleMatch: unknown = null;
    try {
      const tokens: string[] = [];
      for (const run of needle.match(/\p{Script=Han}+/gu) ?? [])
        for (let index = 0; index <= run.length - 2; index += 1) tokens.push(run.slice(index, index + 2));
      const expression = [...new Set(tokens)].map((token) => `"${token}"`).join(" OR ");
      cjkNeedleMatch = db.prepare("SELECT rowid FROM memories_cjk_fts WHERE memories_cjk_fts MATCH ?").all(expression);
    } catch (error) {
      cjkNeedleMatch = String(error);
    }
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
    let projectConfig: unknown = null;
    const projectConfigPath = join(root, ".cortexkit", "magic-context.jsonc");
    try {
      if (existsSync(projectConfigPath)) {
        const parsed = JSON.parse(readFileSync(projectConfigPath, "utf8")) as Record<string, unknown>;
        projectConfig = {
          memory: parsed.memory,
          language: parsed.language,
          embedding: parsed.embedding,
        };
      } else {
        projectConfig = "missing";
      }
    } catch (error) {
      projectConfig = String(error);
    }
    let userConfig: unknown = null;
    const userConfigPath = join(root, "config", "cortexkit", "magic-context.jsonc");
    try {
      if (existsSync(userConfigPath)) {
        const parsed = JSON.parse(readFileSync(userConfigPath, "utf8")) as Record<string, unknown>;
        userConfig = { language: parsed.language, embedding: parsed.embedding };
      } else {
        userConfig = "missing";
      }
    } catch (error) {
      userConfig = String(error);
    }
    let sessionMeta: unknown = null;
    try {
      const columns = (db.prepare("PRAGMA table_info(session_meta)").all() as Array<{ name?: string }>).map(
        (column) => column.name,
      );
      const selected = ["session_id", "auto_search_hint_decisions"].filter(
        (name): name is string => typeof name === "string" && columns.includes(name),
      );
      sessionMeta = {
        columns,
        rows:
          selected.length === 0
            ? []
            : db
                .prepare(`SELECT ${selected.join(", ")} FROM session_meta LIMIT 8`)
                .all()
                .map((row) => {
                  const record = row as Record<string, unknown>;
                  return {
                    sessionId: record.session_id,
                    decisions: String(record.auto_search_hint_decisions ?? "").slice(0, 2000),
                  };
                }),
      };
    } catch (error) {
      sessionMeta = String(error);
    }
    const sessionProjects = db.prepare("SELECT session_id, project_path FROM session_projects LIMIT 8").all();
    const memoryProjectPaths = db
      .prepare("SELECT project_path, COUNT(*) AS count FROM memories GROUP BY project_path LIMIT 8")
      .all();
    let embeddingRegistrations: unknown = null;
    try {
      embeddingRegistrations = db
        .prepare(
          "SELECT project_path, provider_identity, model_id, chunk_model_id, provenance_json FROM embedding_registrations LIMIT 8",
        )
        .all();
    } catch (error) {
      embeddingRegistrations = String(error);
    }
    return JSON.stringify({
      stage: "context_db_opened",
      node: process.versions.node,
      sqlite: process.versions.sqlite,
      dbPath,
      projectPath,
      tables,
      targets,
      cjkNeedleMatch,
      cjkRows,
      targetCjk,
      migrations,
      projectConfig,
      userConfig,
      sessionMeta,
      sessionProjects,
      memoryProjectPaths,
      embeddingRegistrations,
    });
  } catch (error) {
    return JSON.stringify({ stage: "diagnostics_failed", error: String(error) });
  } finally {
    db.close();
  }
}
