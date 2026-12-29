/**
 * The ladder's rung membership: which gates each pre-live rung runs, as DATA.
 *
 * WHY IT IS A MODULE OF ITS OWN. A rung's membership is one row per gate with the measurement that put it there, and
 * the tree publishes gates faster than the ladder stops growing: measured 2026-11-23, `tools/prelive.mjs` was 1720 lines
 * against the 1700-line `.mjs` ceiling in `tools/scripts/check-file-complexity-gate.mjs`, whose ratchet records any file
 * larger than the last recorded reading - so a one-line `L0_GATES` entry was refused by the ceiling rather than by the
 * schedule. What a rung DOES is code and stays in `tools/prelive.mjs`; what it RUNS is a table and lives here.
 *
 * DATA ONLY: no import, no function, no check. `tools/prelive.mjs` imports and re-exports the three lists below, so
 * `readSchedule`, `LADDER_RUNGS` and every consumer of the ladder module - `gates/meta/check-prelive-gate-registry.mjs`,
 * `tools/check-local-ci-parity.mjs`, `gates/meta/check-gate-populations.mjs` - read one declaration.
 */

/**
 * L0: the static gates that cost milliseconds, DELEGATED - each is a child process whose exit code is reported by
 * name. Reimplementing any of them here would give the same fact two spellings, and the copy would be the one that goes
 * stale.
 *
 * The last member is the registry (`gates/meta/check-prelive-gate-registry.mjs`): it derives the population of every gate in
 * the tree, reads the two lists below through `PRELUDE_RUNGS`, and fails naming any gate that neither runs here nor
 * declares where else it runs. It is in L0 because it costs milliseconds - and it must be, because a register nobody
 * runs is the defect it exists to catch.
 */
export const READ_ONLY_L0 = Object.freeze([
  Object.freeze([
    "gates/data/check-report-verdict-single-authority.mjs",
    "gates/product/check-exhaustive-fact-renderers.mjs",
    // The same question one layer further out: that pair asks whether a declared fact kind has a sentence, and this asks
    // whether the sentence it has carries a machine token. Population is the producer's own `SHORTFALL_*` declaration and
    // the shapes its builders emit, each rendered through the runner's real renderer; `--run <dir>` reads a run's sessions
    // the same way. Measured round 30 (`multiplayer-loop-460e2549`): the wake line she read said
    // 「(O)433 的种子一颗不剩了」, and no gate could name it - only a case-level test of a different producer could.
    "gates/product/check-agent-input-hygiene.mjs",
    "gates/product/check-catalog-fact-ownership.mjs",
  ]),
  Object.freeze([
    "gates/product/check-observation-selection-parity.mjs",
    // TWO POPULATIONS, ONE QUESTION, and this one needs no engine: the sibling coverage gate derives its population from
    // `ref/external/StardewValleyDecompiled` and reports `not_measured` on a checkout without it, so the half that asks whether
    // a published row field ever reaches the text she reads was reachable only by hand - and it sat at 13 unrendered fields
    // (`Tree.health`, `Grass.numberOfWeeds`, `FarmAnimal.friendshipTowardFarmer` among them): facts the companion paid for on
    // the wire and could never see. Milliseconds, two file reads.
    "gates/stardew/check-stardew-row-rendering.mjs",
    "gates/product/check-observation-signal-value.mjs",
  ]),
  Object.freeze([
    "gates/product/check-input-writer-authority.mjs",
    "gates/product/check-speech-delivery-integrity.mjs",
    // The other half of "one claim, one writer": the authority gate asks whether a writer may state a fact, this one asks
    // whether two writers stated the SAME fact into one request. Its population is the request - the card's permanent
    // fields, the durable world book and the preset each surface's own declaration names - so it reads what a session
    // mounts rather than a file list, and it was adopted once the tree was clean (0 findings over 144 clauses).
    "gates/product/check-prompt-input-duplication.mjs",
    "gates/product/check-state-sentences.mjs",
    // The half of the overfit that no gate watched: `run-scenarios.test.mjs` already refuses a step-spoiler in the frame
    // she is read, and this one refuses the EVALUATION's own words in the product layer - a rotation task id, an extent a
    // shape criterion declares, or a criterion field name. Measured: `003a988f3` handed the frame `连片最大的一块现在是
    // 4x7 格` off `largestRectangle`, `mine_delve` stood in two Host comments, and `3x20` in thirteen more. The population
    // is derived from the two authority modules and the scanned layer is `host/src` plus the shipped presets; comments are
    // not exempt, because a comment that names the task id is how the next task-shaped rule gets written. ~1 s, one
    // syntax-tree read.
    "gates/product/check-evaluation-spec-isolation.mjs",
    "gates/product/check-scenario-overfit.mjs",
    // The crop row's own gate: every field the engine's `Data/Crops` answer projects must be reachable from a snapshot
    // crop row or carry a stated reason, and the four copies of the row contract (Mod record, Host type, Host validator,
    // schema) must name the same keys. Milliseconds, source-only.
    "gates/stardew/check-stardew-crop-row-derivation.mjs",
    // NOT `audit-totality-head.mjs`: it is a module, not a command - it exports its classes and has no entry point,
    // so as a rung it exited 0 having examined nothing, which is how four blocking findings stayed invisible. The
    // module and its test still exist and are still exercised; the rung below runs the full audit, which has a CLI.
    "gates/stardew/check-stardew-fixture-action-coverage.mjs",
  ]),
  Object.freeze([
    "gates/stardew/check-stardew-task-action-coverage.mjs",
    // The other half of the same question: the coverage gate asks whether a rotation task NAMES an action, this one asks
    // whether the world that receives the day actually publishes the family the action addresses. Measured 2026-11-09:
    // `tend_the_animals` was rotated into a world whose coop had been switched off, and every gate stayed green.
    "gates/stardew/check-stardew-multiday-task-families.mjs",
    "gates/product/check-game-context-pressure.mjs",
    "gates/data/check-live-run-verdict-guards.mjs",
    "gates/product/check-failure-reason-codes.mjs",
  ]),
]);

export const L0_GATES = Object.freeze([
  // The seven decoupling rules of `design/tasks/active/stardew-tool-friction-and-eval-methodology-plan.md`, watched by the one
  // gate that owns them. They were a red-first suite (one case per wave, red until the wave closed it); graduating it here is
  // what stops the tree drifting back now that every case passes and nobody would notice the next regression.
  "gates/arch/check-stardew-decoupling.mjs",
  // A RUN'S REPORT MAY NOT CONTRADICT ITSELF, and neither may the two fields it publishes as one verdict. Two static gates:
  // the first derives its population from the report literal (a state and a reasonCode written together) and names the two
  // chains that can disagree; the second derives it from the producer's own SHORTFALL_FACT_KINDS and names a fact kind no
  // renderer speaks. Measured red on the pre-fix bytes, green on this tree, and both findings they surfaced on the day they
  // were written were real (a fabricated `passedOut`, a smoke runner with two verdict chains, `seed_held_unplanted` with no
  // sentence).
  ...READ_ONLY_L0[0],
  "gates/meta/check-git-config-sane.mjs",
  "gates/meta/check-windows-spawn-env-sane.mjs",
  // The other half of "this checkout is a checkout": a file's BYTES must hold the line ending `.gitattributes` declares,
  // because the `eol=lf` filter normalises on the way into the index and `git status` therefore calls a drifted file clean.
  // Measured 2026-12-19: `host/src/extensions/stardew/bridge/protocol.ts` sat in the worktree with 4117 CRLF pairs, and three
  // gates that read those bytes went red as one cause - the projection drift suite's producer exited 1 with
  // `stardew_action_source_projection_execution_request_envelope_unreadable`, the artifact reproducibility gate reported
  // `generated_artifact_producer_unavailable`, and the action promotion gate failed - `prelive` stopped at L0. Nothing in
  // the tree would have caught the next one. This rung reads the declaration's own rules against `git ls-files` and the
  // worktree's bytes; measured here 0.4 s: `examined 4941 file(s) · findings 0 · in the eol=lf population 4940 · eol=crlf
  // exemptions 1`, and it found one real drift on its first run (`tools/fixtures/stardew-presence-live-runs/README.md`, one
  // CRLF pair, invisible to git). The `eol=crlf` exemption is checked too, in the other direction: a `.cmd` that loses its
  // CRLF is `worktree_lf_where_crlf_declared`, because cmd.exe misparses a bare LF.
  "gates/arch/check-worktree-line-endings.mjs",
  "gates/stardew/audit-stardew-discovery-channels.mjs",
  // The consumer side of the same question: discovery asks whether the chain from the Mod to the tool description is
  // complete, and this one asks whether the model can ASK about the family at all - a description that names a family
  // consumes it while a full `observe` stays the only way to read its values.
  "gates/stardew/check-stardew-observation-consumers.mjs",
  // The prose half of the same question: the consumer gate asks whether the model can ASK about a published family,
  // and this one asks whether what the Mod publishes ever reaches the text she reads. Measured 2026-11-11:
  // `wateringCanFacts` was published with `water 36/40` in every observation of a run whose companion shook the can and
  // said `壶空了正好`, because no prose rendered the field and nothing asked whether one did. Milliseconds, five reads.
  "gates/product/check-snapshot-field-rendering.mjs",
  ...READ_ONLY_L0[1],
  // The refusal layer: every reject site the reader can follow names its action, its failing values and its remedy,
  // and the sites it cannot follow are bounded by a printed ceiling. It is milliseconds, and it is the gate that keeps a
  // caller from learning only that something was wrong.
  "gates/product/check-refusal-informativeness.mjs",
  ...READ_ONLY_L0[2],
  "gates/meta/check-harness-conformance.mjs",
  ...READ_ONLY_L0[3],
  // The receipt's own provenance: every field whose name claims a physical transition (before/after/*_removed/delta)
  // must be computed from a value read in that execution, never a literal. Measured 2026-11-10: `till_soil` wrote
  // `before = "none"` without reading the tile, and `pickup_item` reported a chunk removal it had disproved.
  "gates/stardew/audit-stardew-receipt-transition-fields.mjs",
  // The type-level sibling of the totality question: a `switch` over a union must hand its impossible case to
  // `assertNever`, or a new member compiles and quietly answers with the fallback. Population is derived from
  // `dialogue-web/tsconfig.json`'s own `include`, so a new source file joins without an edit here. Authored
  // outside this lane and left untracked; wired here because a gate that runs in no rung cannot fail.
  "gates/arch/check-switch-exhaustiveness.mjs",
  // The other end of the same question, and the one three lanes were bitten by in a single night: a fact that crosses a
  // process or a package boundary is declared on both sides, and only one of the two spellings is under the compiler's
  // eye. The ack keys (nine in the launcher, eleven in the writer) killed every composed launch while every test was
  // green, and two game resolutions reached the panel as generic states because the fact they carried had no arm on the
  // consuming side. This one derives the vocabulary population from the sources and names each fact that has two ends,
  // so it costs ~2 s of file reads and no compile - cheap enough to run before a live run, which is the only place the
  // drift it catches would otherwise surface.
  "tools/check-fact-seams.mjs",
  // The destructive press, as a population rather than a habit. Five lanes each armed one control by hand (her
  // whole record, the connection that IS the credential, a reply, a world-book entry) and the sixth - the
  // companion's performance directive - stayed bare until this gate was written: a derived population of every
  // call whose name (or request field) destroys something on a durable Host route, each either behind
  // `useArmedConfirmation` or declared with the module that arms it and an expiry. 1.1 s measured here over the
  // workspace's own TypeScript program (the same parse `check-switch-exhaustiveness` already pays for), and it prints
  // `examined 6 · armed 3 · exempt 3` rather than a verdict over nothing.
  "tools/check-armed-destructive-actions.mjs",
  // The promotion pair. `check-stardew-action-promotion` already ran on every push in CI; the ladder runs it too
  // because it is the gate a lane reads as "may this action be visible to the Agent", and reading it 100 ms before a
  // live run is cheaper than discovering its verdict after one. Its sibling asks the other half of the question the
  // promotion tool's own header states ("a hand-written promotion row is not a row"): the catalog rung, the gate
  // row, the runner entry and the fixture scenario must already agree, so a hand edit that moves two of the four
  // names the half-write here instead of surfacing as a symptom three gates away.
  "gates/stardew/check-stardew-action-promotion.mjs",
  // The physical half of the same question: the promotion gate refuses a postcondition that names no engine fact, and
  // this one asks whether anything is ever MEASURED - the succeeded receipt must carry a before/after of the declared
  // member, in the Mod's handler or in the Host's completion-evidence contract. It reads the real handler source and
  // the real Host switch, so it costs a file read rather than a live run.
  "gates/stardew/check-stardew-postcondition-delta.mjs",
  // The third question about the same contract, and the one no unit test could ask: does the action have a HAND at all?
  // The Mod's dispatch is a per-family `request.Action switch` ending in `unsupported_action`, so an action registered
  // without its arm is silent - catalog, artifact, mount and tool all say yes and every call comes back refused. Two
  // file reads over the catalog and the arms, derived from both sides rather than listed here.
  "gates/stardew/check-stardew-handler-arm-coverage.mjs",
  "gates/stardew/check-stardew-promotion-parity.mjs",
  "gates/stardew/check-stardew-action-minimality.mjs",
  // The refusal-detail state set: one fact owned by the Mod's `MayCarryRefusalDetail`, projected by
  // `BODY_PROGRAM_REFUSAL_DETAIL_NODE_STATES`. Measured 2026-11-11: the Host half of `15a3c57c` was never written, one
  // refused status frame closed the bridge, and the run's 7th turn was lost. Milliseconds, two file reads.
  "gates/product/check-refusal-detail-state-parity.mjs",
  // The field-level sibling of the two above, and the wider half of the same incident class: every field the Mod puts on
  // a frame it SENDS must be a name the Host's validators accept for that frame, and every field the Host declares on a
  // request must be readable by the Mod. Frames come from the Mod's own framing calls and fields from the C# declarations,
  // so a payload that grows a key is named here instead of closing the transport on the next live run. It blocks (exit 2)
  // on a frame it cannot pair instead of reporting a pass over the population it happened to measure, names the frames an
  // existing gate already owns (`snapshot`, `execution_receipt`) rather than checking them twice, and carries exactly one
  // frame exemption (`body_node_admission_grant`) with the owner who owes the pairing. Milliseconds, six file reads.
  "gates/product/check-cross-language-wire-parity.mjs",
  // The three gates of the otherFarmers contract, and they belong in the SAME rung as the parity gate above because they
  // judge the same frame's meaning rather than its shape: every field of a human-player row is classified in
  // `PLAYER_STATE_POLICY` and no `edge_diff_only`/private member is read by the per-turn renderer; every classified
  // `edge_diff_only` member has a detector the gate drives through the real compressor; and another player's social ledger
  // stays on its own on-demand channel, read-only and map-bounded. Each is milliseconds of file reads plus, for the second,
  // the compressor's own module - so a field added next month is refused before a live run instead of after one.
  "gates/product/check-player-state-scope-policy.mjs",
  "gates/product/check-observation-edge-contract.mjs",
  "gates/stardew/check-player-social-privacy-boundary.mjs",
  // The instrument for the three gates above and every other falsifier that splices a defect into a copy of a real file.
  // It reads each suite, derives the helpers that read-substitute-write, resolves each call's target and needle from the
  // call itself, and counts the needle in the REPOSITORY file the fixture copies. A needle that is gone, or that only
  // matches after `\r\n` is folded through a helper that does not fold, means the case has been asserting about an
  // unmodified tree: measured 2026-12-09 at `11dbe0983` it named two such cases that had been red on their own fixture
  // (`check-observation-not-pinned.test.mjs:100`, `check-player-state-scope-policy.test.mjs:152`), and its falsifiers
  // cover the absence, the fragile needle, the unresolvable needle and the empty population. 1.1 s: it parses the ~30
  // suites that read and write a file, not all 655.
  "gates/meta/check-fixture-splices-are-live.mjs",
  "integrations/stardew/action-development/tests/action-source-projection-drift.test.mjs",
  "integrations/stardew/action-development/tests/action-projection-parity-drift.test.mjs",
  // The vendored patch set. `vendor/magic-context` is a pin we do not own, and the SillyTavern preset seam
  // lives in it as a patch file: when upstream moves a line the patch stops applying and the seam is simply
  // gone, with no compile error to notice it. Measured 1.0 s here (it copies the touched files into a temp
  // `git init` and applies there, never into `vendor/`), so it runs on the ladder rather than in a document -
  // the same reason the totality audit is in this rung.
  "gates/arch/check-vendor-patches-apply.mjs",
  // The plan's own legality, as a FIXPOINT over two of our rules rather than either one: every body-yielding action (the
  // compiler's exported declaration) crossed with every published action (the emitted surface) must either compile into a
  // program carrying both steps, or be refused with a remedy that compiles when written. Round42 spent four programs on
  // `talk_to_npc` -> `shop_purchase` and bought nothing; this rung costs a pure compilation per pair and names the pair,
  // the code and what would have to change. It imports the compiler and drives it, so it reads the product's own admission
  // and refusal functions instead of a fifth parser of plan vocabulary.
  "gates/product/check-plan-legal-fixpoint.mjs",
  // One number, two parties: the deadline a gate runner writes onto `execution_request` and the window the Mod admits.
  // Measured 2026-11-10: `fish_here` publishes 60 s, its runner wrote 120 s, and the action's first live slice came back
  // `bridge_rejected:invalid_deadline` after a game launch. Reads the Mod's own export (`action-deadline-windows.v1.json`)
  // against every runner's declared window, one file read per member, so it belongs in this rung rather than after a
  // launch: it is the check that would have refused the run in milliseconds.
  "gates/stardew/check-action-deadline-agreement.mjs",
  // The shipped persona prose is the product's identity, and nothing in this tree said so: two lanes rewrote
  // `default-companion/card.json` and `amber-deepseek-v4.1.json` inside one hour (2026-11-10), the second after the
  // first rewrite had been restored and the boundary stated in bold. This rung is the refusal - the working tree
  // against `HEAD`, so a rewrite is red before it is staged, and a change needs `[persona]` plus a line in
  // `assets/tavern/presets/PERSONA-REVISION.md` in the same commit. 2.0 s here (three git spawns, batched), and it
  // names the drifting field rather than a file.
  "gates/product/check-persona-prose.mjs",
  // The sleep mechanic is one set of numbers taught by four presets in four voices, and nothing compared them: the curfew
  // hour is the ENGINE's (`Game1.cs` passes the player out at `timeOfDay >= 2600`), the stopping hour is the product's
  // margin, and each preset wrote its own copy. Measured 2026-11-29: three books and two cards carried 39 claims, and a
  // single edited preset could have taught 03:00 with nothing red. This rung reads the engine's own line for the curfew
  // (blocked, never green, when that line is gone) and judges each claim by its OWN span - a pass-out hour must equal the
  // engine's, a stopping hour must not be past the margin, a bed time must not be past the curfew. Pure file reads.
  "gates/product/check-curfew-mechanism-agreement.mjs",
  // Where a delivered line's CEILING comes from. The delivery cut every turn's speech at 80 characters - 77 with the
  // reaction sound - while the presentation transport carries 4,000 and the bubble clamps its own two lines with `…`;
  // measured on `round62` (90 turns carried text, 70 delivered a bubble), 18 turns lost their tails for it: 533 characters,
  // 26 whole sentences. Nothing read where the number came from, and the floor restated it, so the two agreed with each
  // other and neither agreed with the wire. This rung reads the bound, its three producers and the bubble's clamp, and
  // fails when a bound states a literal instead of resolving to the transport's declaration. Pure file reads.
  "gates/product/check-delivery-truncation-bound.mjs",
  // The FULL totality audit, because the place that could fail on its findings never did: CI runs it on every push with
  // `continue-on-error: true`, only so `--verbose` can be uploaded as an artifact, so a blocking finding reached nobody
  // - and this rung ran `audit-totality-head.mjs` above instead, whose entry guard is missing, so it exits 0 having
  // walked nothing. Measured 30.3 s inside the rung (92.4 s on a cold first run: the four classes it delegates spawn
  // `tsx` suites from `dialogue-web`), which is the most expensive member of this rung and the reason the number is
  // written here rather than left as a surprise: the run that put it in the ladder found four blocking findings - one
  // bounds pair and three ceilings a player could meet as a generic failure - and no other gate in any rung reports
  // that class.
  "gates/meta/audit-totality.mjs",
  // Cognitive complexity per FUNCTION and per CLASS-with-its-partials-merged, plus class size across partials, as a
  // ratchet over `tools/cognitive-complexity-baseline.json`. It belongs on the ladder because the ladder is what
  // a lane reads before trusting the tree, and a per-file measure cannot see `ExecutionManager`: 46
  // `farmhandexecutioncontroller*.cs` files holding one class declared 47 times, 4,771 complexity and 28,097 lines.
  // Measured 2026-11-13: 4.0-6.2 s here, of which Biome over `host/src` is ~1.8 s and 564 C# files through
  // tree-sitter is the rest, so the number is written down rather than left as a surprise in a rung whose name says
  // milliseconds. It reads the two source trees the rungs already cover; nothing it needs comes from a game install.
  "gates/arch/check-cognitive-complexity.mjs",
  // The duplication rule, for which this tree had a REPORT and no gate: `jscpd` was installed, configured with
  // `exitCode: 0`, never tokenised the C# Mod, and no rung ran it. It fails on one block of >= 40 tokens at >= 3 sites
  // whatever share of the tree that is, because a percentage is what let the eight-step admission pipeline repeated
  // under 24 method names in `integrations/stardew/farmhandexecutioncontroller.*.cs` read as "10.9% duplicated" and
  // therefore fine. ~1 s warm (4.3 s on a cold file cache), one child process, no network, no game.
  "gates/arch/check-code-duplication.mjs",
  // A terminal commit is ONE place: `ExecutionManager.RememberTerminal`. Measured here: `sites examined 917 · through the
  // seam 917 · exempt 6 · families 46`, 0.1 s. No rung read this population before, so the hand-rolled
  // `this.Remember(receipt); this.AddTrace(receipt);` this gate exists for could re-enter the tree with every other gate
  // green - and each of the four facts the seam guarantees (the bound action identity, the published fact, the trace
  // revision, the `body_idle`) has already been dropped by a copy at least once.
  "gates/stardew/check-terminal-commit-single-entry.mjs",
  // The third act of that seam, which nothing measured: a store-and-publish pair that says nothing about the body being
  // free again. It reuses the scan above (one file), and prints the 910 seam calls standing outside its own population
  // rather than folding them into a pass. Measured here: `sites examined 7 · silent 1`, one exemption in the ratchet, 0.1 s.
  "gates/stardew/check-terminal-idle-publication.mjs",
  // The four process-wide facts no compiler can hold, and the readings that make each one a population rather than a
  // habit: production `process.env`/`process.chdir` writes must be save/restore pairs (14 env writes and 2 chdir moves
  // measured, all restored) with `process.on` paired by a removal; module-scope strong collections need a drain or a
  // declared row (235 collection initialisers over 3790 declarations, 100 mutated); a writable `new DatabaseSync` must be
  // opened by one of three named containers that put `busy_timeout` in force before their first `prepare(` (9 production
  // connections); and a `work: () => T` section helper must refuse a thenable, because the signature cannot (`28`
  // helpers, 22 awaiting and 6 synchronous, 165 `async` call sites all held). 2.5 s over 854 Host files through one parse
  // cache - cheap enough for this rung, and it refuses a zero population for each of the four.
  "gates/arch/check-concurrency-hygiene.mjs",
  // The Host test corpus read as SOURCE rather than run: an assertion that matches two code tokens across literal
  // whitespace measures where the formatter put the line breaks, and a reformat turns it red with the product unchanged
  // (measured 2026-11-12, `contained-game-runtime.internal.test.ts:205`). Measured here: `matches examined 142 · through
  // the shape reader 142 · through raw text 0`, 400 test files, 0.9 s through the workspace's `typescript`.
  "gates/arch/check-source-shape-readers.mjs",
  // The hang the corpus can write that no assertion sees: an `await` on a promise a listener settles, with no deadline.
  // Measured 2026-11-12: one such await ran a suite to its 600 s budget while the other thirty tests in the same file
  // summed 391 ms, and a hang reports nothing. Measured here: `awaits examined 12 · with a deadline 12`, 426 test files,
  // 1.2 s.
  "gates/data/check-test-await-deadlines.mjs",
  // The third reading of the same corpus, and the one that was switched off for two days because it could not tell a
  // fixture from a population: a test that freezes a product's size with a literal (`Object.keys(TABLE).length === 12`)
  // fails when the product grows, and the failure names a number instead of the member. Measured here 2026-11-13:
  // `examined 983 sites 110 findings 0 baseline 95 unread 1`, residual by shape `6 declaration_site · 35 call_result ·
  // 69 unresolved`, with 1099 counts set aside as the test's own construction and 23 as text. The judgement is the
  // counted value's provenance, and the 110 survivors are recorded in `tools/derived-population-baseline.json` under a
  // ratchet that fails on a new site AND on a stale entry, so this rung cannot drift back to `violations 1222`.
  "gates/data/check-derived-population.mjs",
  // The leak, measured: 787 Node crash reports in the repository root, 238 of them carrying a plaintext credential,
  // because `NODE_OPTIONS` on this machine fires a report into every dying child's cwd. The `.gitignore` entry that
  // covered the root is not containment - this gate reads the disk at any depth and names the variable, never the
  // value. Milliseconds here after the walk's concurrency: 591 ms for 113,061 files.
  "gates/data/check-crash-report-containment.mjs",
  // A gate that cannot tell "I measured nothing" from "I measured and found nothing" is the class behind every false
  // reading this tree published this month: `check:publint` passed having read no publint message, the soil-itm canary
  // reported a pass over five skips, and the wire parity gate printed six frames it could not pair BELOW a `passed`
  // verdict. Each was fixed on its own and nothing asked the question of the next gate. This one asks it of every gate
  // in the derivation (342 today, 55 of them recorded silent in `tools/gate-population-baseline.json`) by reading each
  // gate's own report contract - milliseconds, no child process - so a new gate that says nothing about its population
  // is red here instead of green in a rung.
  "gates/meta/check-gate-populations.mjs",
  // The artefact census: every file in the tree that SAYS it is generated, paired with the tool or Mod export that emits
  // it, re-derived into a temp path and compared byte for byte. Measured 2026-11-13 before it was wired: the projection
  // producer reproduces its 180 614 bytes in 88 ms, the Mod export DLL reproduces all three of its artefacts in 600 ms,
  // and the register's derive tool reproduces its 81 835 bytes in 262 ms inside the sandbox. Items whose declared inputs
  // have not moved are not re-derived (`not_re_derived:inputs_unchanged`) and are still named in the population; the one
  // artefact whose only writer is an xunit export test is its own bucket (`declared_by_test`), never a pass. This rung
  // exists because three files were found stale in two days and each time the reader diffed a hundred kilobytes by hand:
  // a hand-edited register its derive tool refused, a surface regenerated while a declaration lagged, and a projection
  // that drifted by three lines whose only signal was `180614 !== 180548`. Measured 0.7 s here (three `dotnet`
  // invocations and one sandboxed derive), so it runs on the ladder rather than in a document a lane reads afterwards.
  "gates/data/check-generated-artifact-reproducibility.mjs",
  // The discovery half nothing measured: every family that drops a subject on a state the hold vocabulary names must
  // publish the reason it withheld it. Measured here 2026-11-13 at 449f0fb0: `discoveries 87, with exclusions 16,
  // filters without a reason 5 (filed 5)`, 0.3 s, worktree only - and it already answers `examined 0` with
  // `stardew_discovery_exclusions_skipped:`, which is the dialect this rung reads as UNAVAILABLE.
  "gates/stardew/check-stardew-discovery-exclusions.mjs",
  "gates/meta/check-prelive-gate-registry.mjs",
  // The five instance family of one two days: a thing the companion can SAY that one layer accepts and the next refuses or
  // silently reinterprets - `charge` on the wire but not in the tool schema, `sweep_scythe` in three surfaces and no mount,
  // `for_each` sources, an emote the prompt named and nothing mounted, a `refusalDetail` the Mod sent and the Host refused.
  // Each was found by a human noticing; the two pairs that got a gate were the ones someone was looking at. This one is the
  // matrix: the catalog crossed with the six surfaces that must carry each action, from each surface's own authority, with
  // every silent omission named and every unreadable reading blocked instead of green. Measured here: `actions examined 106 ·
  // surfaces 6 · pairs checked 307`, 0.1 s of file reads and no child process.
  "gates/stardew/check-action-surface-parity.mjs",
  // The bounds half of that matrix, and the one nothing read: a hand-written tool schema states a whole-number range for
  // an action argument, the Mod publishes the range it accepts, and the two are two authorities unless something compares
  // them. Measured where the missing comparison already cost a live coordinate: the Host learned `x`/`y`'s floor by
  // PROBING its own predicate, answered `0..1000`, and refused `-1` - the only tile an edge exit names
  // (`FarmhandWarpCoordinateRange.MinimumSourceCoordinate`, `Town`'s own `-1 53 BusStop`). Measured here 2026-11-24:
  // `arguments examined 197 · declared-only 56 · hand-written-only 0 · disagreeing 0 · agreed 141 · unreadable 0`, 0.2 s
  // (one TypeScript parse of `host/src/extensions/stardew/tools/game-tools.ts`), and red on both injected shapes - the walk-target constant on a
  // warp source, and a bound the declaration does not state.
  "gates/stardew/check-action-argument-bound-parity.mjs",
  // The artifact is not the wire, and nothing ran the reader the package already owns: measured 2026-11-25, the Mod
  // published a 595-character argument sentence, the Host refused that ONE descriptor and with it the WHOLE hello_ack
  // registration list, and the artifact reader had been refusing that artifact all along (`invalid_action`) - no rung
  // ran it, so nothing noticed until a live run died at the attach.
  "gates/stardew/check-action-surface-artifact.mjs",
  // NOT listed again here: `tools/check-armed-destructive-actions.mjs` is already three members up, with the
  // measurement that put it in this rung. A second entry is a gate that runs twice - `rung_member_duplicated`.
  // One declaration for the Mod bundle: the project's own outputs (`<AssemblyName>`, each `<ProjectReference>`'s
  // assembly, the `<None Update>` copies and the dependency file) cross-checked against
  // `integrations/stardew/bundle.manifest.json`, which is what the Host deploys. Measured 2026-11-21: `declarations
  // examined 4 · manifest entries 4 · built outputs examined 2 · findings 0`, 60 ms, no install, no build and no game -
  // a renamed output that only this gate compares otherwise surfaces as a deployed Mod SMAPI will not load, at the end
  // of a 150 s launch that names nothing.
  "gates/stardew/check-stardew-bundle-manifest.mjs",
  "gates/arch/check-tools-boundaries.mjs",
  // The other ruleset, and the same lesson one directory over. `.dependency-cruiser.packages.cjs` states that a package
  // may use Node builtins and other packages and nothing else - no `tools/`, no `host/`, no `integrations/` - and nothing
  // ran it: no script, no workflow step and no rung named the config, so the shelf's whole layering was a comment. Measured
  // 2026-12-13 before this rung: `pnpm check:packages-boundaries` did not exist, the config was named nowhere outside its
  // own file, and the run this gate now reads answers `packages_boundaries examined 28 module(s) · violations 0` in 0.6 s.
  // Its target is the shelf alone; the same config's `action-development/` rules answer three real edges today and belong
  // to the lane that owns that tree, so this rung refuses the shelf's drift without being red for an unowned one.
  "gates/arch/check-packages-boundaries.mjs",
  "gates/product/check-stardew-player-settings-and-window-mode.mjs",
  // THE GRADING CRITERION'S VOCABULARY MUST BE UNABLE TO REACH THE COMPANION'S INPUT. Measured: the paired runner fed
  // the judge's own verdict into the fake player's chat at three sites (`livePurpose?.limitingFactors` at the stall
  // wake, at the day-purpose restatement, and into `dayCanNoLongerFinish`), and every later attempt to explain a short
  // day then invented a grader-only fact to put in her ear - including a `largest_rectangle:4x7` that was retracted. The
  // facts moved out to `tools/lib/day-shortfall-facts.mjs`; this reads every module that names the sink or a composer
  // (derived from the runner's own export list, printed as `examined N`, blocked at zero) and fails naming the file, the
  // field and the accessor to use instead. Milliseconds, no child process, no artifact.
  "gates/product/check-oracle-isolation.mjs",
  // Every closed vocabulary in the tree declares its own seam, so a value added to one copy is refused where the copies
  // disagree instead of drifting silently.
  "gates/arch/check-closed-vocabulary-seams.mjs",
  // Typed forwarding and persistence/config serialization seams must preserve every shared or stored property.
  "gates/arch/check-manual-field-forwarding.mjs",
  // Every `host/dist-test/*.js` (and `host/src/*.ts`) import/load in `tools/` and `gates/` must resolve cleanly against `host/src/*.ts` exports at L0.
  "gates/arch/check-tools-host-import-exports.mjs",
  // ModEntry keeps its partials from sprawling across fixtures and new responsibilities.
  "gates/stardew/check-stardew-modentry-partial-growth.mjs",
  // C# tests must resolve the true repository root rather than stopping at nested AGENTS.md files.
  "gates/stardew/check-stardew-test-repo-root.mjs",
  // A state machine that owns a clock must be advanced from outside itself, and a counter that orders facts ACROSS
  // processes must not restart at zero. Both defects shipped green: the board froze (95ddd8767) and a resumed client's
  // frames were refused as stale for a whole night. Red-proven against that commit with --root.
  "gates/stardew/check-state-machine-clocks.mjs",
  // A status published from a `finally` is a claim made without knowing the outcome - the shape that left a green dot over
  // a refusing provider. Red-proven against 49dd45b9b^ with --root.
  "gates/product/check-status-publication-integrity.mjs",
  // A receiver that orders frames by a monotonic generation needs a RESTART case, and the counter that stamps that
  // generation may not restart at zero per process. Both halves were individually reasonable; their composition refused
  // every frame of a resumed session. Red-proven against 95ddd8767 with --root.
  "gates/stardew/check-generation-restart-cases.mjs",
  // Every engine member the Mod reaches into is named by a test, because a Harmony target that stops existing disables a
  // feature inside a `try` and never crashes. This gate found three uncovered patches the day it was written.
  "gates/stardew/check-patched-engine-members-covered.mjs",
  // Self-enforcing meta-gate over `gates/`: ensures gates parse ASTs or strip comments/strings safely, cover paired API surfaces, and avoid vacuous whole-tree text matches.
  "gates/meta/check-gate-defensibility.mjs",
  // Ensures multi-clause wire validators in host/src expose per-clause fault diagnostics rather than collapsing predicates into one opaque invalid_* string.
  "gates/product/check-validator-clause-diagnostics.mjs",
  // Ensures C# enum switches in integrations/stardew cover all members or throw/annotate explicitly rather than silently swallowing unhandled values.
  "gates/stardew/check-csharp-switch-exhaustiveness.mjs",
  // Ensures DayStarted handlers/callees and IClockedGameState machines have behavioral multi-day/multi-cycle xUnit tests rather than source pins alone.
  "gates/stardew/check-multiday-transition-cases.mjs",
  // A TEST THAT ASSERTS NOTHING IS A GREEN LIGHT WITH NO BULB: this reads every C# test method's body, so a `[Fact]` with no
  // assertion is named instead of counted as a pass. It passed while running in no rung at all (measured 2026-12-08).
  "gates/data/check-csharp-test-substance.mjs",
  // The same question for the Host's cases, which is the other half of the suite the ladder trusts.
  "gates/data/check-host-test-substance.mjs",
  // FIXTURES ARE THE THING A TEST MEASURES AGAINST, so a fixture that restates an authority it should import is a second
  // spelling of a fact - and the one that goes stale while every test still passes.
  "gates/data/check-test-fixture-authority.mjs",
  // WHICH MAINTAINED THINGS HAVE NO TEST AT ALL: the scope list is derived from the tree, so a new maintained surface that
  // nobody covers is named rather than assumed.
  "gates/meta/check-maintained-test-coverage.mjs",
  // A FRAME BUDGET THAT DOES NOT FIT INSIDE THE LIFECYCLE IT BOUNDS is a declaration nothing honours: this reads the three
  // relations the budgets make with each other. It passed while running in no rung at all (measured 2026-12-08).
  "gates/stardew/check-lifecycle-budget-chain.mjs",
  // THE FORTY SECONDS A LIVE RUN SPENDS BEFORE ITS FIRST TURN are spent on a runner and a fake that nothing checked: this
  // reads every `run-stardew-native-local-*.mjs` as an AST and every `*-smoke.test.mjs` against `package.json`, so a
  // dispatch missing a declared wire argument, an undeclared identifier, an unrun suite and a fake that publishes no
  // advertisement are named in milliseconds instead. Adopted the day its own reading went clean: measured 2026-12-09 at
  // `dd5cb547d`, 23 findings over 218 files, three of them suites testing an action the surface no longer declares.
  "gates/stardew/check-stardew-action-test-contracts.mjs",
  // The published-action batch owns the single rollup and the runner/contract route split; this suite
  // was absent from the ladder while its route samples went stale, so wire it into l0 where a route drift is red.
  "gates/stardew/check-stardew-action-gates-batch.mjs",
]);

/**
 * L0b: everything that recomputes the Stardew action inventory from the decompiled tree, which is the expensive input
 * and the one a bare checkout has not got. ~40 s for the first two, and all four are measurements the ladder previously
 * did not make at all: the projection drift tests are pure recomputation of checked-in artifacts, the observation-gap
 * report's `--fail-on-ungranted` flag was written and never armed, and the other two decide the hold algebra and the
 * reach constants against the engine's own source.
 *
 * The input is the reason this is a rung of its own: `ref/external/StardewValleyDecompiled` is a gitignored mount, so
 * each member must say it measured nothing on a checkout that has not got it - `*_skipped:` on stdout, exit 2 (this
 * repository's blocked code), which `runGateRung` reports as UNAVAILABLE rather than red.
 */
export const L0B_GATES = Object.freeze([
  "integrations/stardew/action-development/tests/stardew-action-inventory-reconciliation.test.mjs",
  "gates/stardew/check-stardew-observation-gap.mjs",
  // The hold algebra over `ActorWorldFacts`: every member has a row, publishes the kind `WorldModel.Classify` decides,
  // resolves in the engine, releases where the row says, and every `canMove = false` write is accompanied by a holding
  // write of a declared read or carries an adjudicated residual row. Green here 2026-11-13 at 449f0fb0: `examined 15`,
  // IFACE-1 16 reads resolved, IFACE-2 `scanned 948 files: 58 writes of the move flag, 42 accompanied, 16 orphans, 4
  // unparsed`, 1.5 s. It absorbed `check-stardew-hold-sufficiency`'s CLI, whose whole measurement was its IFACE-2.
  "gates/stardew/check-stardew-actor-admissibility.mjs",
  // The reach-bound half: a numeric bound in an admission predicate must be the engine's number, or sit in an expiring
  // `STATED_DEBT` row. Green here 2026-11-13 at 449f0fb0: `constants examined 72 · engine-cited 68 · debt 4 · invented
  // 0`, 0.6 s. This is the class behind the round-42 shop refusal - a reach our predicate invented - and it is the only
  // gate in the tree that compares our number against the engine's by reading the engine's line.
  "gates/stardew/check-stardew-invented-gates.mjs",
  // A claim about the Mod's code cites a SYMBOL, because a line range stops containing its subject without anyone editing
  // the sentence - `farmhandtargetdiscovery.cs` grew from 1,743 to 2,843 lines and the reason citing `DiscoverCropTargets`
  // by a range kept its shape while losing its subject. This is the tree-wide half: it scans every text file git
  // publishes, refuses a range nothing records, refuses a symbol the cited file does not carry, and prints
  // `line-range citations: N (debt) · symbol citations: M` so the debt falls and cannot grow. Measured 2026-11-25 at
  // d9c6c7ed: `227 (debt) · 42` with 1,319 engine ranges exempt by name, 4,166 files, 42 s (the cost is reading the tree).
  "gates/stardew/check-stardew-source-citations.mjs",
]);

/**
 * The gate rungs as data. `gates/meta/check-prelive-gate-registry.mjs` imports THIS, not a regex over this file: the ladder's
 * own declaration is the authority for what prelive runs, so wiring a gate is one edit in one place.
 */
export const PRELUDE_RUNGS = Object.freeze([
  { id: "l0", gates: L0_GATES },
  { id: "l0b", gates: L0B_GATES },
]);
