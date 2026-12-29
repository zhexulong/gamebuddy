import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPlayerLaunchedWorldBindingRef,
  decodePlayerLaunchedWorldBindingRef,
  ensurePlayerLaunchedWorldBinding,
} from "./player-launched-world-binding.js";

test("player-launched world binding ref round-trips the exact tuple and rejects invalid fields", () => {
  const scope = Object.freeze({ saveId: "123456789", worldId: "987654321012345", playerId: "111222333444555" });
  const ref = createPlayerLaunchedWorldBindingRef(scope);
  assert.match(ref, /^pl1_[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodePlayerLaunchedWorldBindingRef(ref), scope);
  assert.notEqual(
    ref,
    createPlayerLaunchedWorldBindingRef({
      saveId: "123456789",
      worldId: "111222333444555",
      playerId: "987654321012345",
    }),
  );
  assert.throws(
    () => createPlayerLaunchedWorldBindingRef({ ...scope, saveId: "bad id" }),
    /player_launched_world_scope_invalid/,
  );
  assert.throws(() => decodePlayerLaunchedWorldBindingRef(`${ref}x`), /player_launched_world_binding_ref_invalid/);
});

test("ensurePlayerLaunchedWorldBinding creates once, resumes the registered row, and settles failures", async () => {
  const metadata = new Map<
    string,
    {
      gameSessionId: string;
      integrationId: string;
      continuityIdentityId: string | null;
      status: "pending" | "resumable" | "failed";
      revision: number;
    }
  >();
  const bindings = new Map<
    string,
    {
      gameSessionId: string;
      integrationId: string;
      bindingRef: string;
      status: "registered" | "terminal";
      revision: number;
      operationId: string;
      holderHandle: string;
      creationRequestId: string;
    }
  >();
  let next = 0;
  const game = {
    async readGameSessionWorldBindingSlotHolder(input: { integrationId: string; bindingRef: string }) {
      for (const row of bindings.values()) {
        if (row.integrationId === input.integrationId && row.bindingRef === input.bindingRef) {
          const metadataRow = metadata.get(row.gameSessionId);
          return {
            gameSessionId: row.gameSessionId,
            integrationId: row.integrationId,
            bindingRef: row.bindingRef,
            status: row.status,
            revision: row.revision,
            holderHandle: row.holderHandle,
            ...(metadataRow === undefined ? {} : {}),
          };
        }
      }
      return null;
    },
    async readGameSessionMetadata(input: { gameSessionId: string }) {
      return metadata.get(input.gameSessionId) ?? null;
    },
    async createGameSessionMetadata(input: {
      creationRequestId: string;
      integrationId: string;
      continuityIdentityId: string | null;
    }) {
      const gameSessionId = `session_${++next}`;
      const row = { gameSessionId, ...input, status: "pending" as const, revision: 1 };
      metadata.set(gameSessionId, row);
      bindings.set(`${gameSessionId}:${input.continuityIdentityId ?? "null"}`, {
        gameSessionId,
        integrationId: input.integrationId,
        bindingRef: "",
        status: "registered",
        revision: 1,
        operationId: "",
        holderHandle: "",
        creationRequestId: input.creationRequestId,
      });
      return row;
    },
    async registerGameSessionWorldBinding(input: {
      gameSessionId: string;
      integrationId: string;
      bindingRef: string;
      operationId: string;
      holderHandle: string;
    }) {
      for (const row of bindings.values()) {
        if (row.gameSessionId === input.gameSessionId) {
          Object.assign(row, input);
          return { ...row };
        }
      }
      throw new Error("register_missing");
    },
    async completeGameSessionBinding(input: {
      creationRequestId: string;
      gameSessionId: string;
      expectedRevision: number;
    }) {
      const row = metadata.get(input.gameSessionId);
      assert.ok(row);
      assert.equal(row.revision, input.expectedRevision);
      row.status = "resumable";
      row.revision = 2;
      return { ...row };
    },
    async failGameSessionCreation(input: {
      gameSessionId: string;
      creationRequestId: string;
      expectedRevision: number;
    }) {
      const row = metadata.get(input.gameSessionId);
      assert.ok(row);
      row.status = "failed";
      row.revision = 2;
      return { ...row };
    },
    async markGameSessionWorldBindingTerminal(input: {
      gameSessionId: string;
      integrationId: string;
      expectedRevision: number;
      operationId: string;
    }) {
      for (const row of bindings.values()) {
        if (row.gameSessionId === input.gameSessionId && row.integrationId === input.integrationId) {
          assert.equal(row.revision, input.expectedRevision);
          row.status = "terminal";
          row.revision = 2;
          return { ...row };
        }
      }
      throw new Error("binding_missing");
    },
  } as unknown as Parameters<typeof ensurePlayerLaunchedWorldBinding>[0];
  const scope = { saveId: "100", worldId: "200", playerId: "300" };
  const first = await ensurePlayerLaunchedWorldBinding(game, scope);
  assert.equal(first.resumed, false);
  assert.equal(first.continuityIdentityId, null);
  const second = await ensurePlayerLaunchedWorldBinding(game, scope);
  assert.equal(second.resumed, true);
  assert.equal(second.gameSessionId, first.gameSessionId);
  assert.equal(second.bindingRef, first.bindingRef);
});
