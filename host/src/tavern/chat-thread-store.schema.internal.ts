import type { DatabaseSync } from "node:sqlite";
import { CHAT_THREAD_SCHEMA_VERSION } from "./chat-thread-store.types.internal.js";

const WORLD_INFO_BINDINGS_TABLE_V5 = `
    CREATE TABLE tavern_thread_world_info_bindings (
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      slot TEXT NOT NULL CHECK(slot IN ('companion', 'managed')),
      world_book_id TEXT,
      public_title TEXT,
      revision INTEGER CHECK(revision IS NULL OR revision > 0),
      canonical_hash TEXT,
      provenance TEXT,
      applied_revision INTEGER CHECK(applied_revision IS NULL OR applied_revision > 0),
      applied_canonical_hash TEXT,
      applied_public_title TEXT,
      applied_world_book_id TEXT,
      PRIMARY KEY(thread_id, slot),
      CHECK(
        (
          (
            slot = 'companion'
            AND public_title IS NULL
            AND applied_public_title IS NULL
            AND provenance IN ('authored', 'st-card-import', 'reviewed-import')
            AND (world_book_id IS NOT NULL OR applied_world_book_id IS NOT NULL)
          )
          OR
          (
            slot = 'managed'
            AND world_book_id IS NULL
            AND applied_world_book_id IS NULL
            AND provenance IS NULL
            AND (public_title IS NOT NULL OR applied_public_title IS NOT NULL)
          )
        )
        AND ((revision IS NOT NULL AND canonical_hash IS NOT NULL) OR (revision IS NULL AND canonical_hash IS NULL))
        AND (
          (
            applied_revision IS NULL
            AND applied_canonical_hash IS NULL
            AND applied_public_title IS NULL
            AND applied_world_book_id IS NULL
          )
          OR (
            applied_revision IS NOT NULL
            AND applied_canonical_hash IS NOT NULL
            AND (
              (slot = 'managed' AND applied_public_title IS NOT NULL AND applied_world_book_id IS NULL)
              OR (slot = 'companion' AND applied_public_title IS NULL AND applied_world_book_id IS NOT NULL)
            )
          )
        )
      )
    );
`;

/**
 * The durable Host-message-id -> Pi-entry-id binding (schema v6).
 *
 * Nothing else names the session entry a durable transcript row is carried by, which is why a
 * mid-transcript delete could not exist before this table: a rewind drops a SUFFIX and can prove
 * the tail positionally, but omitting one entry in the middle has to name the exact entry the
 * player pointed at, and everything after it has to stay where it is.
 *
 * It is 1:N because one row's model contribution can move: a same-position variant turn appends a
 * NEW reply entry for the same reply row and branches the old one off the path, so the row is
 * carried by more than one entry over its life. A delete therefore resolves the binding against the
 * model's own active path (`SessionManager.getBranch`) rather than trusting the newest write.
 *
 * `entry_id` is Pi's own opaque entry id (`SessionManager.appendMessage`'s return value); the row
 * goes with its message (`ON DELETE CASCADE`), so a delete leaves no stale binding behind.
 */
const MESSAGE_ENTRIES_TABLE_V6 = `
    CREATE TABLE tavern_message_entries (
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      entry_id TEXT NOT NULL CHECK(length(entry_id) > 0),
      PRIMARY KEY(thread_id, message_id, entry_id),
      FOREIGN KEY(thread_id, message_id)
        REFERENCES tavern_messages(thread_id, message_id)
        ON DELETE CASCADE
    );
`;

/**
 * v6 recorded nothing about WHY a generation stopped, so a reply cut off by the
 * model's length ceiling was written exactly like a finished one and the player
 * could not tell whether to ask again. v7 adds that one fact to the presentation
 * record - the record of the generation itself - and nothing else changes. A v6
 * root's existing rows start at 0: their stop reason was never observed, and the
 * surface says nothing about a length ceiling it cannot prove.
 */
const TURN_PRESENTATION_TRUNCATION_V7 = `
    ALTER TABLE tavern_turn_presentations
      ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0, 1));
`;

/**
 * v7 recorded only THAT a turn failed, never why the endpoint refused it, so a wrong key and a
 * throttle reached the player as one `runtime_unavailable` sentence naming five causes and
 * prescribing none. v8 adds that one classified fact to the turn's terminalization record - the
 * record that already owns `reason_code` - and nothing else changes.
 *
 * NULL for a v7 root's existing rows on purpose: their refusal was never classified, and a turn
 * whose cause was not observed says nothing about it rather than claiming the generic one.
 */
const TURN_TERMINALIZATION_PROVIDER_FAILURE_V8 = `
    ALTER TABLE tavern_turn_terminalizations
      ADD COLUMN provider_failure TEXT;
`;

/**
 * v9 records the one turn shape that answers a player line the transcript already carries: the row it
 * answers has to survive a reopen beside the turn that chose it, and no existing table can hold it (a
 * variant target names her reply, a presentation names the reply this turn wrote). It is a real
 * in-place upgrade, not a version bump that abandons old data: a v8 root keeps every thread, message,
 * swipe, turn and binding, and gains one empty table.
 */
const TURN_REPLY_TARGETS_TABLE_V9 = `
    CREATE TABLE IF NOT EXISTS tavern_turn_reply_targets (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      player_message_id TEXT NOT NULL
    );
`;

/**
 * v10 removes `opening_locked_at_event_id`, which was the opening's seal stored beside the rows
 * that make it.
 *
 * "The player has spoken" is a fact about the transcript - the first row that is not the greeting -
 * and a column of its own could only disagree with it. It did: a player who deleted back to the
 * greeting was left with a seal over a conversation that no longer had anything in it, so the
 * picker's arrows never came back and the Host refused a choice it should have allowed. Nothing is
 * lost by dropping it: every value it held is the message id this code derives from the rows.
 */
const DROP_OPENING_SEAL_COLUMN_V10 = `
    ALTER TABLE tavern_threads DROP COLUMN opening_locked_at_event_id;
`;

/**
 * v11 records where a branch was cut from: one row per forked thread naming the origin thread and the
 * row its copied prefix ended at.
 *
 * It is a child table rather than two columns on `tavern_threads` for the reason v9's reply targets are:
 * a v10 root keeps every thread, message, swipe, turn and binding and gains one empty table, and no
 * thread that was not forked carries a null pair that could disagree with the rows it holds. The origin
 * thread is referenced without a cascade, so the branch's provenance cannot be erased underneath it -
 * which is also the one hard delete this store never performs.
 */
const THREAD_FORKS_TABLE_V11 = `
    CREATE TABLE IF NOT EXISTS tavern_thread_forks (
      thread_id TEXT PRIMARY KEY REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      origin_thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id),
      origin_message_id TEXT NOT NULL
    );
`;

/**
 * v12 records WHEN a row's words were rewritten in place, as the transcript's own sweep of it.
 *
 * `editTranscriptMessage` rewrites one row - `text` and the active swipe - and touches nothing else, so
 * after the player corrects a line the replies beneath it still answer words that are no longer there,
 * and until v12 nothing durable said so: a reopen could not tell an edited transcript from one that
 * had always read this way, and no surface could name the rows that had gone stale.
 *
 * The fact is one column on the row that was rewritten, and the stale tail is DERIVED from it rather
 * than stamped on each tail row: `edit_tail_ordinal` is the transcript's highest `append_ordinal` at
 * the moment of the rewrite, so a row was downstream of the old words exactly while its own ordinal
 * was at or below it - and the row's own ordinal is the position the store already means by "the
 * transcript" (`idx_tavern_messages_ordinal`, the rewind's and the delete's expected order).
 * Duplicating that on every tail row would be a second copy of one fact; deriving it cannot drift.
 *
 * NULL is every row that has never been rewritten in place, and no column default is needed: an
 * upgraded root's existing rows answer the words they were written from, because nothing had
 * rewritten them before this version existed.
 */
const MESSAGE_EDIT_TAIL_ORDINAL_V12 = `
    ALTER TABLE tavern_messages
      ADD COLUMN edit_tail_ordinal INTEGER CHECK(edit_tail_ordinal IS NULL OR edit_tail_ordinal >= 0);
`;

/**
 * v13 adds the one durable statement of which profile a transcript's words were written under.
 *
 * The pin (`profile_revision`/`profile_canonical_hash`) follows the profile - a save carries it forward, and so does a
 * mount that finds it behind the profile file - so it cannot say what the conversation was authored under, and after any
 * save it credited the new profile with words the old one wrote. The authored hash is written once and never moved.
 * Existing rows are backfilled with their own pin: a root that has not opened since this column existed is given no
 * divergence it never had.
 */
const THREAD_AUTHORED_PROFILE_V13 = `
    ALTER TABLE tavern_threads
      ADD COLUMN profile_authored_canonical_hash TEXT;
    UPDATE tavern_threads SET profile_authored_canonical_hash = profile_canonical_hash;
`;

/**
 * The upgrade chain, newest last. A root at version v replays every step recorded after v and is stamped at the end,
 * which is why a new version appends ONE entry here instead of one more copy of every earlier step in every branch.
 *
 * v5 is the single step that is not in this table: it converted one binding row per thread into one row per slot, and
 * `migrateWorldInfoBindingsToSlots` is that conversion (a v4 root runs it before the steps below).
 */
const SCHEMA_STEPS: readonly Readonly<{ version: number; sql: string }>[] = Object.freeze([
  { version: 6, sql: MESSAGE_ENTRIES_TABLE_V6 },
  { version: 7, sql: TURN_PRESENTATION_TRUNCATION_V7 },
  { version: 8, sql: TURN_TERMINALIZATION_PROVIDER_FAILURE_V8 },
  { version: 9, sql: TURN_REPLY_TARGETS_TABLE_V9 },
  { version: 10, sql: DROP_OPENING_SEAL_COLUMN_V10 },
  { version: 11, sql: THREAD_FORKS_TABLE_V11 },
  { version: 12, sql: MESSAGE_EDIT_TAIL_ORDINAL_V12 },
  { version: 13, sql: THREAD_AUTHORED_PROFILE_V13 },
]);

export function initSchema(db: DatabaseSync): void {
  const versionRow = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  const version = Number(versionRow?.user_version ?? 0);
  if (version === CHAT_THREAD_SCHEMA_VERSION) {
    assertNormalizedSchema(db);
    return;
  }
  if (version >= 4 && version < CHAT_THREAD_SCHEMA_VERSION) {
    if (version === 4) migrateWorldInfoBindingsToSlots(db);
    for (const step of SCHEMA_STEPS) if (step.version > version) db.exec(step.sql);
    db.exec(`PRAGMA user_version = ${CHAT_THREAD_SCHEMA_VERSION}`);
    assertNormalizedSchema(db);
    return;
  }
  if (version !== 0) throw new Error("chat_thread_schema_version_mismatch");

  const existingTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as any[];
  if (existingTables.length !== 0) throw new Error("chat_thread_schema_version_mismatch");

  db.exec(`
    CREATE TABLE tavern_threads (
      thread_id TEXT PRIMARY KEY,
      companion_id TEXT NOT NULL,
      continuity_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      profile_revision INTEGER NOT NULL CHECK(profile_revision > 0),
      profile_canonical_hash TEXT NOT NULL,
      profile_authored_canonical_hash TEXT,
      title TEXT,
      persona_id TEXT,
      scenario_id TEXT,
      chat_surface_session_id TEXT NOT NULL,
      lifecycle_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lifecycle_status IN ('active', 'archived', 'trashed')),
      management_revision INTEGER NOT NULL DEFAULT 1
        CHECK(management_revision >= 1),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      opening_kind TEXT NOT NULL CHECK(opening_kind IN ('blank', 'greeting')),
      opening_message_id TEXT,
      greeting_set_id TEXT,
      greeting_source_revision INTEGER,
      greeting_canonical_hash TEXT,
      greeting_variant_id TEXT,
      greeting_profile_revision INTEGER,
      greeting_scenario_revision INTEGER,
      trash_restore_status TEXT
        CHECK(trash_restore_status IS NULL OR trash_restore_status IN ('active', 'archived')),
      CHECK(
        (opening_kind = 'blank' AND opening_message_id IS NULL AND greeting_set_id IS NULL
          AND greeting_source_revision IS NULL AND greeting_canonical_hash IS NULL
          AND greeting_variant_id IS NULL AND greeting_profile_revision IS NULL
          AND greeting_scenario_revision IS NULL)
        OR
        (opening_kind = 'greeting' AND opening_message_id IS NOT NULL AND greeting_set_id IS NOT NULL
          AND greeting_source_revision IS NOT NULL AND greeting_canonical_hash IS NOT NULL
          AND greeting_variant_id IS NOT NULL AND greeting_profile_revision IS NOT NULL)
      ),
      CHECK(
        (lifecycle_status = 'trashed' AND trash_restore_status IS NOT NULL)
        OR (lifecycle_status <> 'trashed' AND trash_restore_status IS NULL)
      )
    );

    CREATE TABLE tavern_messages (
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      append_ordinal INTEGER NOT NULL CHECK(append_ordinal >= 0),
      role TEXT NOT NULL CHECK(role IN ('player', 'companion')),
      kind TEXT NOT NULL CHECK(kind IN ('opening', 'player', 'response')),
      text TEXT NOT NULL,
      occurred_at_ms INTEGER NOT NULL,
      parent_id TEXT,
      active_swipe_index INTEGER NOT NULL DEFAULT 0 CHECK(active_swipe_index >= 0),
      greeting_set_id TEXT,
      greeting_source_revision INTEGER,
      greeting_canonical_hash TEXT,
      greeting_variant_id TEXT,
      greeting_profile_revision INTEGER,
      greeting_scenario_revision INTEGER,
      edit_tail_ordinal INTEGER CHECK(edit_tail_ordinal IS NULL OR edit_tail_ordinal >= 0),
      PRIMARY KEY(thread_id, message_id),
      UNIQUE(thread_id, append_ordinal),
      FOREIGN KEY(thread_id, parent_id)
        REFERENCES tavern_messages(thread_id, message_id)
        ON DELETE RESTRICT,
      CHECK(
        (kind = 'opening' AND role = 'companion' AND greeting_set_id IS NOT NULL
          AND greeting_source_revision IS NOT NULL AND greeting_canonical_hash IS NOT NULL
          AND greeting_variant_id IS NOT NULL AND greeting_profile_revision IS NOT NULL)
        OR (kind = 'player' AND role = 'player' AND greeting_set_id IS NULL
          AND greeting_source_revision IS NULL AND greeting_canonical_hash IS NULL
          AND greeting_variant_id IS NULL AND greeting_profile_revision IS NULL
          AND greeting_scenario_revision IS NULL)
        OR (kind = 'response' AND role = 'companion' AND greeting_set_id IS NULL
          AND greeting_source_revision IS NULL AND greeting_canonical_hash IS NULL
          AND greeting_variant_id IS NULL AND greeting_profile_revision IS NULL
          AND greeting_scenario_revision IS NULL)
      )
    );

    CREATE TABLE tavern_message_swipes (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      swipe_index INTEGER NOT NULL CHECK(swipe_index >= 0),
      text TEXT NOT NULL,
      PRIMARY KEY(thread_id, message_id, swipe_index),
      FOREIGN KEY(thread_id, message_id)
        REFERENCES tavern_messages(thread_id, message_id)
        ON DELETE CASCADE
    );

${MESSAGE_ENTRIES_TABLE_V6}

    CREATE TABLE tavern_thread_stable_artifact_bindings (
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('persona', 'scenario', 'dialogue_examples')),
      source_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0),
      canonical_hash TEXT NOT NULL,
      PRIMARY KEY(thread_id, kind)
    );

${WORLD_INFO_BINDINGS_TABLE_V5}

${THREAD_FORKS_TABLE_V11}

    CREATE TABLE tavern_turns (
      turn_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN (
        'accepted_queued', 'attempt_starting', 'running',
        'presentation_committed', 'completion_claimed', 'completed',
        'cancel_claimed', 'cancelled', 'failed'
      )),
      idempotency_key TEXT NOT NULL,
      message_id TEXT NOT NULL,
      accepted_at_ms INTEGER NOT NULL,
      is_current INTEGER NOT NULL CHECK(is_current IN (0, 1)),
      UNIQUE(thread_id, message_id)
    );

    CREATE TABLE tavern_turn_variants (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      target_message_id TEXT NOT NULL,
      anchor_message_id TEXT NOT NULL
    );

    ${TURN_REPLY_TARGETS_TABLE_V9}

    CREATE TABLE tavern_turn_attempts (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      generation INTEGER NOT NULL CHECK(generation = 1),
      attempt_id TEXT NOT NULL UNIQUE,
      claimed_at_ms INTEGER NOT NULL,
      selection_generation INTEGER NOT NULL CHECK(selection_generation > 0),
      runtime_binding_digest TEXT NOT NULL,
      owner_token TEXT NOT NULL,
      runtime_instance_id TEXT NOT NULL,
      owner_pid INTEGER NOT NULL CHECK(owner_pid > 0),
      owner_process_start_identity TEXT NOT NULL
    );

    CREATE TABLE tavern_turn_observations (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      phase TEXT NOT NULL CHECK(phase IN ('armed', 'not_started', 'running')),
      reason_code TEXT,
      source TEXT,
      status_class TEXT,
      observed_at_ms INTEGER NOT NULL
    );

    CREATE TABLE tavern_turn_presentations (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      expression_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      cancel_epoch INTEGER NOT NULL CHECK(cancel_epoch >= 0),
      committed_at_ms INTEGER NOT NULL,
      truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0, 1))
    );

    CREATE TABLE tavern_turn_terminalizations (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      completion_claimed_at_ms INTEGER,
      completed_at_ms INTEGER,
      cancel_claimed_at_ms INTEGER,
      cancelled_at_ms INTEGER,
      failed_at_ms INTEGER,
      reason_code TEXT,
      provider_failure TEXT
    );

    CREATE TABLE tavern_chat_submit_idempotency (
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      idempotency_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      turn_id TEXT NOT NULL REFERENCES tavern_turns(turn_id) ON DELETE RESTRICT,
      PRIMARY KEY(thread_id, idempotency_key),
      UNIQUE(thread_id, turn_id)
    );

    CREATE TABLE tavern_turn_context_plans (
      turn_id TEXT PRIMARY KEY REFERENCES tavern_turns(turn_id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      continuity_id TEXT NOT NULL,
      companion_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      profile_revision INTEGER NOT NULL CHECK(profile_revision > 0),
      profile_canonical_hash TEXT NOT NULL,
      chat_surface_session_id TEXT NOT NULL,
       stable_token_count INTEGER NOT NULL CHECK(stable_token_count >= 0),
       volatile_token_count INTEGER NOT NULL DEFAULT 0 CHECK(volatile_token_count >= 0)
     );

     CREATE TABLE tavern_turn_context_sources (
      turn_id TEXT NOT NULL REFERENCES tavern_turn_context_plans(turn_id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('persona', 'scenario', 'dialogue_examples', 'lorebook_constant')),
      revision TEXT NOT NULL,
      canonical_hash TEXT NOT NULL,
      total_order_key TEXT NOT NULL,
      PRIMARY KEY(turn_id, ordinal),
       UNIQUE(turn_id, kind, source_id)
     );

     CREATE TABLE tavern_turn_context_volatile_sources (
       turn_id TEXT NOT NULL REFERENCES tavern_turn_context_plans(turn_id) ON DELETE CASCADE,
       ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
       durable_turn_id TEXT NOT NULL,
       source_id TEXT NOT NULL,
       kind TEXT NOT NULL CHECK(kind = 'lorebook_entry'),
       revision TEXT NOT NULL,
       canonical_hash TEXT NOT NULL,
       total_order_key TEXT NOT NULL,
       provenance TEXT NOT NULL,
       PRIMARY KEY(turn_id, ordinal),
       UNIQUE(turn_id, kind, source_id)
     );

     CREATE TABLE tavern_drafts (
      thread_id TEXT PRIMARY KEY REFERENCES tavern_threads(thread_id) ON DELETE CASCADE,
      draft_content TEXT,
      revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
      updated_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX idx_tavern_turns_one_current_per_thread
      ON tavern_turns(thread_id) WHERE is_current = 1;
    CREATE INDEX idx_tavern_threads_continuity
      ON tavern_threads(continuity_id, thread_id);
    CREATE INDEX idx_tavern_messages_ordinal
      ON tavern_messages(thread_id, append_ordinal);
    CREATE INDEX idx_tavern_idempotency_turn
      ON tavern_chat_submit_idempotency(turn_id);
  `);
  db.exec(`PRAGMA user_version = ${CHAT_THREAD_SCHEMA_VERSION}`);
  assertNormalizedSchema(db);
}

/**
 * Rebuilds the one changed table for a live v4 root: the single row per thread
 * becomes one row per slot. Every old row's `source` family names the slot it
 * moves into (`world_book` -> `companion`, `managed_world_info` -> `managed`),
 * so no durable binding is dropped and the companion's book keeps reaching the
 * mounted Chat catalog.
 *
 * It deliberately does NOT stamp `user_version`. It is the FIRST step of the v4 chain and the stamp
 * is the chain's last, because a stamp written here claims a file is current while five steps
 * (v6..v11) have not run: a later step that then fails leaves a root whose version names the
 * current shape while its tables do not have it, and the next open runs `assertNormalizedSchema` -
 * a current-version reader - against an incomplete root and refuses it as `chat_thread_schema_mismatch`
 * instead of reporting the step that actually failed.
 */
function migrateWorldInfoBindingsToSlots(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE tavern_thread_world_info_bindings RENAME TO tavern_thread_world_info_bindings_v4;
    ${WORLD_INFO_BINDINGS_TABLE_V5}
    INSERT INTO tavern_thread_world_info_bindings (
      thread_id, slot, world_book_id, public_title, revision, canonical_hash, provenance,
      applied_revision, applied_canonical_hash, applied_public_title, applied_world_book_id
    )
    SELECT
      thread_id,
      CASE source WHEN 'world_book' THEN 'companion' ELSE 'managed' END,
      world_book_id, public_title, revision, canonical_hash, provenance,
      applied_revision, applied_canonical_hash, applied_public_title, applied_world_book_id
    FROM tavern_thread_world_info_bindings_v4;
    DROP TABLE tavern_thread_world_info_bindings_v4;
  `);
}

function assertNormalizedSchema(db: DatabaseSync): void {
  const requiredTables = [
    "tavern_threads",
    "tavern_messages",
    "tavern_message_swipes",
    "tavern_message_entries",
    "tavern_thread_stable_artifact_bindings",
    "tavern_thread_world_info_bindings",
    "tavern_thread_forks",
    "tavern_turns",
    "tavern_turn_variants",
    "tavern_turn_reply_targets",
    "tavern_turn_attempts",
    "tavern_turn_observations",
    "tavern_turn_presentations",
    "tavern_turn_terminalizations",
    "tavern_chat_submit_idempotency",
    "tavern_turn_context_plans",
    "tavern_turn_context_sources",
    "tavern_drafts",
  ];
  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((row) => row.name),
  );
  if (requiredTables.some((table) => !tables.has(table))) throw new Error("chat_thread_schema_mismatch");
  const threadColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_threads)").all() as any[]).map((column) => column.name),
  );
  const requiredThreadColumns = [
    "thread_id",
    "companion_id",
    "continuity_id",
    "profile_id",
    "profile_revision",
    "profile_canonical_hash",
    "profile_authored_canonical_hash",
    "chat_surface_session_id",
    "opening_kind",
    "opening_message_id",
  ];
  if (
    requiredThreadColumns.some((column) => !threadColumns.has(column)) ||
    threadColumns.has("metadata_json") ||
    threadColumns.has("opening_selection_json") ||
    threadColumns.has("session_file") ||
    threadColumns.has("opening_locked_at_event_id")
  )
    throw new Error("chat_thread_schema_mismatch");
  const variantColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_turn_variants)").all() as any[]).map((column) => column.name),
  );
  if (["turn_id", "target_message_id", "anchor_message_id"].some((column) => !variantColumns.has(column)))
    throw new Error("chat_thread_schema_mismatch");
  const replyTargetColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_turn_reply_targets)").all() as any[]).map((column) => column.name),
  );
  if (["turn_id", "player_message_id"].some((column) => !replyTargetColumns.has(column)))
    throw new Error("chat_thread_schema_mismatch");
  const messageColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_messages)").all() as any[]).map((column) => column.name),
  );
  if (!messageColumns.has("edit_tail_ordinal")) throw new Error("chat_thread_schema_mismatch");
  const presentationColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_turn_presentations)").all() as any[]).map((column) => column.name),
  );
  if (
    ["turn_id", "expression_id", "message_id", "cancel_epoch", "committed_at_ms", "truncated"].some(
      (column) => !presentationColumns.has(column),
    )
  )
    throw new Error("chat_thread_schema_mismatch");
  const terminalizationColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_turn_terminalizations)").all() as any[]).map((column) => column.name),
  );
  if (
    ["turn_id", "failed_at_ms", "reason_code", "provider_failure"].some((column) => !terminalizationColumns.has(column))
  )
    throw new Error("chat_thread_schema_mismatch");
  const bindingColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_thread_world_info_bindings)").all() as any[]).map((column) => column.name),
  );
  if (!bindingColumns.has("slot") || bindingColumns.has("source")) throw new Error("chat_thread_schema_mismatch");
  const forkColumns = new Set(
    (db.prepare("PRAGMA table_info(tavern_thread_forks)").all() as any[]).map((column) => column.name),
  );
  if (["thread_id", "origin_thread_id", "origin_message_id"].some((column) => !forkColumns.has(column)))
    throw new Error("chat_thread_schema_mismatch");
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
}
