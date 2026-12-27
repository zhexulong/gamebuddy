/**
 * The two declaration tables `checkGateFalsifiers` reads, in a module of their own.
 *
 * They are DATA: which gates print their own `{gate, checks[]}` report, and which print their reading as lines instead
 * plus the falsifier that proves each can fail. Keeping them beside the checks made a file of 1,973 lines whose ceiling
 * the file-complexity ratchet had recorded and refused to let grow - which is the ratchet working: an entry added to this
 * table is a declaration a reader must see, so the table belongs where it can grow without the checks paying for it.
 */

export const AUDIT_WITHOUT_SELF_REPORT = Object.freeze([
  "audit-chat-live-run.mjs",
  "audit-gate-red-proofs.mjs",
  "audit-preset-macro-frequency.mjs",
  "audit-run-reading-shape.mjs",
  "audit-stardew-action-admission-ledger.mjs",
  "audit-stardew-admission-fork-delta.mjs",
  "audit-stardew-decision-closure.mjs",
  "audit-stardew-discovery-channels.mjs",
  "audit-stardew-handler-actor-guard.mjs",
  "audit-stardew-native-local-runner-contract.mjs",
  "audit-stardew-nogame-subset.mjs",
  "audit-stardew-open-ground-claims.mjs",
  "audit-stardew-scene-kind-projection.mjs",
  "audit-stardew-state-coverage.mjs",
  "audit-stardew-test-shape.mjs",
  "audit-totality.mjs",
]);

const AUDIT_WITHOUT_SELF_REPORT_REASON =
  "an audit: its default run prints what it found as lines rather than a `{gate, checks[]}` self-verification report, " +
  "so this suite does not execute it; its falsifier is the `red-proof:` marker the gate's own file carries, which " +
  "gates/meta/audit-gate-red-proofs.mjs reads and counts as proven (and fails on when it is unreadable)";

export const GATES_WITH_FALSIFIER = Object.freeze([
  // Prints `{gate, status, suite, cases[], pass, fail, checks[]}` - one check that the delegated suite produced a tally and one
  // that it exited 0 - so its default run is the report this suite reads. Its falsifier is a synthetic injection rather than a
  // historical commit: no pre-fix revision can leave THIS gate red, because it did not exist until every case it reports had
  // closed. Appending one failing `node:test` case to `tools/migrations/stardew-decoupling-red.test.mjs` was measured red
  // (`status failed · pass 7 · fail 1`, `decoupling_cases_pass: exits 1`), and removing it is green again - the gate reads the
  // suite's own tally, so it cannot agree with a suite that failed.
  "check-stardew-decoupling.mjs",
  // Prints `{gate: "stardew_action_gates_batch/v1", status, suite, examined, pass, fail, checks[], findings[]}` and
  // delegates the batch rollup/route suite as a child process, so its default run is the report this suite reads.
  // Its falsifier is the suite's own route-sample regression (two stale samples red at HEAD before the samples were
  // derived from the published gate table); removing the route branch turns the same case green again.
  "check-stardew-action-gates-batch.mjs",
  // Prints `workflow_step_shape examined N step(s) across M workflow file(s)` and a `{gate, checks[]}` verdict with one
  // check per rule, so its default run is the report this suite reads. Its falsifier is
  // gates/meta/check-workflow-step-shape.test.mjs: a step with neither `run` nor `uses`, a duplicate key inside one step, a
  // `run: |` body full of YAML-looking lines that must not be read as structure, and an empty workflows directory as exit 2.
  "check-workflow-step-shape.mjs",
  // Prints `test_suite_wiring examined N · reachable R · exempted E · unreachable U` and a `{gate, checks[]}` verdict, so
  // its default run is the report this suite reads. Its falsifier is gates/meta/check-test-suite-wiring.test.mjs: an
  // unreachable script named by name, the corpus derivation counted as an invoker and suppressed to prove both directions,
  // an exemption that expires with its script, an unreadable `package.json` as `not_measured`, and the duplicate `run:`
  // key at `8def5a025^` that made a script's step vanish.
  "check-test-suite-wiring.mjs",
  // Prints `window modes examined N · settings fields examined M · examined T · findings K` and fails by naming the field and the
  // layer that dropped it (`settings_field_dropped_in_store_write:windowMode`, `…_in_coordinator:…`, `…_in_composer:WindowMode`,
  // `window_mode_missing_in_mod:background`, `window_mode_drift_in_client:background`), so its default run is the report this
  // suite reads. Its falsifier is gates/product/check-stardew-player-settings-and-window-mode.test.mjs, which injects each of
  // those five drops and reads the finding back, and an empty root as exit 2.
  "check-stardew-player-settings-and-window-mode.mjs",
  // Prints `curfew_mechanism examined N file(s) · M claim(s) · engine curfew HH:MM · stop deadline HH:MM`, a finding per
  // drifting claim (`pass_out_hour_disagrees_with_the_engine`, `stop_work_after_the_deadline`, `bed_time_after_the_curfew`),
  // and a `{gate, checks[]}` verdict with one check per rule, so its default run is the report this suite reads. Its
  // falsifier is gates/product/check-curfew-mechanism-agreement.test.mjs: a pass-out hour that disagrees with the engine's
  // own `timeOfDay >= 2600` line, a 01:45 stop claim against the 01:20 habit, a bed time past the curfew against the
  // deadline itself, two clocks in one clause judged by their own spans, the `allowEmpty` zero, and an absent engine source
  // as exit 2.
  "check-curfew-mechanism-agreement.mjs",
  // Prints its own sealed population and a findings list, and fails by naming the seam; its falsifier is
  // gates/arch/check-closed-vocabulary-seams.test.mjs.
  "check-closed-vocabulary-seams.mjs",
  // Prints `suites · helpers · sites · needles examined · landed only after folding · ambiguous · not measured · findings`
  // and fails by naming the needle that cannot land; its falsifier is gates/meta/check-fixture-splices-are-live.test.mjs,
  // which builds one dead splice per case - a needle the file no longer has, a `\r\n`-only needle through a helper that
  // does not fold, and a needle this reader cannot compute.
  "check-fixture-splices-are-live.mjs",
  // Prints the forwarding populations it walked and names the field a seam dropped; its falsifier is
  // gates/arch/check-manual-field-forwarding.test.mjs.
  "check-manual-field-forwarding.mjs",
  // Prints examined files/bindings/hostModules and names missing Host modules or moved exports; its falsifier is
  // gates/arch/check-tools-host-import-exports.test.mjs.
  "check-tools-host-import-exports.mjs",
  // Prints the partial count against its baseline and names an added or stale partial; its falsifier is
  // gates/stardew/check-stardew-modentry-partial-growth.test.mjs.
  "check-stardew-modentry-partial-growth.mjs",
  // Prints the population it derived from both authorities (the Mod catalog and the handler arms) and fails by naming the
  // member that drifted - `handler_arm_missing:stand_up` for a registration with no arm, `handler_arm_unregistered:x` for an
  // arm nothing registers - so its default run IS the report. Its falsifier is
  // gates/stardew/check-stardew-handler-arm-coverage.test.mjs, which deletes one arm and reads the finding back.
  "check-stardew-handler-arm-coverage.mjs",
  // Prints the C# test files it read and names a root lookup anchored on AGENTS.md; its falsifier is
  // gates/stardew/check-stardew-test-repo-root.test.mjs.
  "check-stardew-test-repo-root.mjs",
  // Prints `examined N · armed X · exempt Y` over a derived population of every call in `dialogue-web/src` that
  // destroys durable player content on a Host route, plus a `checks[]` verdict per rule (the press is armed, the
  // confirmation is the primitive, the exemptions are current), so its default run is the report this suite reads.
  // Its falsifier is tools/check-armed-destructive-actions.test.mjs, which drives the same reader over throwaway
  // workspaces: a bare press named by file:line and handler, an arm without `useArmedConfirmation`, a clear that
  // travels as a request field, the same verbs on content the player can retype (examined 0, blocked), and both
  // directions of the exemption rule including an arm owner that stopped arming.
  "check-armed-destructive-actions.mjs",
  "check-build-artifact-producers.mjs",
  // Prints `modules examined N · M read site(s): A on the composed aggregate, C on the Chat route` plus a
  // per-rule `checks[]` verdict (every receiver resolved, every Chat read on the Chat route, the Chat route
  // read at all, the session mint identified, every module parsed), so its default run is the report this
  // suite reads. Its falsifier is gates/product/check-chat-reads-the-chat-route.test.mjs: the seam given
  // back its `read ?? (await composedApi.readState())` fallback is named at its own line, an aggregate read
  // through a member declared in another module's type is named the same way, the same read is green in
  // the module that spends a boot token and blocked when that mint is taken away, an unresolvable or
  // doubly-declared receiver is a finding, and a tree with no module is blocked.
  "check-chat-reads-the-chat-route.mjs",
  // Prints `root members examined N …` and `modules examined N under dialogue-web/src/components · shell subject(s) S ·
  // Chat-half comparison(s) C · condition(s) reading the Chat half K` plus `modules examined P under dialogue-web/src ·
  // platform debt row(s) D`, then a four-entry `checks[]` verdict (the root's two halves share their optionality, no
  // shell subject is gated on the Chat half, the platform debt is current, every module parsed), so its default run is
  // the report this suite reads. Its falsifier is gates/product/check-game-mount-does-not-depend-on-the-chat.test.mjs:
  // the schema's `chat` required beside an optional `game` is `root_half_optionality_differs` naming both members and
  // both shapes, `{mountedChat !== null && (<><AppBar /><main className="app-main-content"><GameSurface />` is
  // `game_mount_is_gated_on_the_chat_half` at the condition's line naming what it withholds, the same guard over a `??`
  // a Game half also answers is green, a `/api/platform/v1/connection` caller is `platform_debt_expired` naming the
  // row's owner, a platform route no row names is `platform_route_unjudged`, a row whose reach is gone is
  // `platform_debt_reach_gone`, and an empty tree, a tree with no shell subject and a tree where nothing reads the Chat
  // half each BLOCK with the population named.
  "check-game-mount-does-not-depend-on-the-chat.mjs",
  // Prints `functions examined N · over the bound K · worst <name> @ <file>:<line> = <n>` per producer, the class
  // line and the class-size line, then a `checks[]` verdict enumerating its five rules (each language's function
  // bound, the class complexity bound, the class-size ceiling, and the ratchet over the baseline), so its default
  // run is the report this suite reads. Its falsifier is tools/check-cognitive-complexity.test.mjs: the S3776 cases
  // are hand-computed per rule (sequential branches 3, nesting 1+2+3, else-if 3, switch sections 4, catch without a
  // nesting increment 3, logical runs 1/2/3, a nested function restarting at 0), two partial declarations of one class
  // are one type with `parts: 2` and the summed value, an unrecorded over-bound member and a grown one and a gone one
  // are the three ratchet directions, a class sum names `<class>:<parts>:<n>`, a class size names
  // `<type>:<lines>:<ceiling>:<parts>`, and the CLI over a throwaway root is blocked on an empty population, names a
  // missing `biome.json`, and goes red -> `--update` -> green -> red as the function grows and then disappears.
  "check-cognitive-complexity.mjs",
  // Both print a one-entry `checks[]` verdict in their default run since 2026-11-09: they asserted a rule all along
  // (every declared operation reaches a surface; every declared pair meets its minimum) and printed a table the harness
  // could not tell apart from a report. Naming the rule is what makes the check read the gate instead of its prose.
  "check-configuration-surfaces.mjs",
  // Prints `examined N frontend route literal(s) and M host route(s)` plus a one-entry `checks[]` verdict, so its
  // default run is the report this suite reads. Its falsifier is tools/check-frontend-reads-have-producers.test.mjs,
  // which plants a read with no producer (named with the route and the file:line it is read from), a route whose only
  // other mention is a Playwright stub (still a violation, `stub_only`), a route registered only inside a Host
  // `*.test.ts` (still a violation), a route written only in a comment (not a read), an empty `dialogue-web/src`
  // (`frontend_route_population_empty`, exit 1), a Host side with no registration position and one with no source at
  // all (`not_measured`, never passed), and a closed union whose third member has no producer (named on its own).
  "check-frontend-reads-have-producers.mjs",
  // Prints `gates examined N · with a population line M · without K · unreadable R` plus a `checks[]` verdict whose last
  // entry is the baseline ratchet, so its default run is the report this suite reads - and its `examined` is judged by
  // `tools/lib/assert-non-vacuous.mjs`, the same rule it applies to every other gate, which is how the answer to "would
  // this gate catch itself" is a measurement. Its falsifier is gates/meta/check-gate-populations.test.mjs: the pre-fix publint
  // source is `gate_without_population`, the pre-fix soil-itm suite is `gate_skip_can_pass`, the wire parity gate's
  // pre-fix verdict is `gate_pairs_a_subset_and_passes`, each fixed shape is clean, a subset word inside a string is not
  // a count, and the CLI over a throwaway root goes blocked (no baseline) -> `--update` -> green -> red for a new silent
  // gate and red again for a baseline row whose finding is gone.
  "check-gate-populations.mjs",
  // Prints `git_config_keys examined N · findings M` with the key and the fix command on every finding, so its default
  // run is the report this suite reads. Its falsifier is the `--self-check` shape: a shared config pinning core.worktree at
  // an alternate index directory and a literal core.bare=true are reported by name, the healthy and absent readings stay
  // clean, and each finding prints the command that clears it (gates/meta/check-git-config-sane.test.mjs). That is the
  // inject case: this repository has been in both states three times in one session, and both states make every git
  // command answer "must be run in a work tree".
  "check-git-config-sane.mjs",
  // Prints `artefacts examined N · with a declared producer M · undeclared K · reproduced R · not re-derived D` plus a
  // single-entry `checks[]` verdict whose last entry is the reproduction ratchet, so its default run is the report this
  // suite reads. Its falsifier is tools/check-generated-artifact-reproducibility.test.mjs: dropping the `inputs/`
  // exclusion turns the pinned-input tree into claimants (`examined 9 · undeclared 3`, each named), and degrading
  // `describeMismatch` to byte counts makes the drift case red at `actual '(bytes)' / expected '$.a'` - the two
  // injections that keep this entry auditable rather than decorative.
  "check-generated-artifact-reproducibility.mjs",
  // Prints `examined N (closed unions X, open vocabularies Y, not a union Z)` plus a two-entry `checks[]` verdict, so
  // its default run is the report this suite reads. Its falsifier is tools/check-switch-exhaustiveness.test.mjs, which
  // builds a throwaway workspace per case: a union switch missing a member (named, `gamma`), the same switch complete
  // (passed), a switch covering every member whose `default` answers a value (`switch_default_does_not_assert_never`),
  // a `default` asserting a different union (not discharged), an open-vocabulary subject with no stated exemption
  // (`exemption_missing`), one that names nothing (`exemption_expired`), one whose declared count disagrees
  // (`exemption_count_mismatch`), and an empty population (`blocked`, exit 1).
  // Prints `files examined N under host/src · process-global sites P · module-scope declarations D · sqlite connections C ·
  // lock helpers L` plus a four-entry `checks[]` verdict, so its default run is the report read here. Its falsifier is
  // gates/arch/check-concurrency-hygiene.test.mjs, which injects one defect per check into COPIES of the real Host
  // modules: an unrestored `process.env` write, a mutated module-scope `new Map()`, a bare `new DatabaseSync(path)`
  // outside every declared container, an `async` body handed to a `() => T` helper, a doubled `releaseLocal()` and a
  // `tails.delete` with no identity guard - plus two trees whose populations are empty (blocked, exit 2, each named).
  "check-concurrency-hygiene.mjs",
  "check-switch-exhaustiveness.mjs",
  "check-contrast-tokens.mjs",
  // Prints `examined N files, 0 crash reports · pruned …` plus a two-entry `checks[]` verdict (no report inside the
  // tree, no report carrying a credential), so its default run is the report this suite reads. Its falsifier is
  // tools/check-crash-report-containment.test.mjs: a planted `report.1.json` at the root and one two directories deep
  // are both named, a credential-shaped assignment is named by VARIABLE and the planted value never printed, an empty
  // tree is `blocked` (exit 2) instead of green, an unlistable directory blocks and names itself, a nested checkout and
  // a dependency tree are pruned with the counts printed, and two real Node children that throw show the report
  // landing inside the child's cwd for the inherited environment and outside the tree for the contained one.
  "check-crash-report-containment.mjs",
  "check-credential-export-isolation.mjs",
  // Prints `refusal_detail_states examined N · agree M · missing K` plus a `checks[]` verdict enumerating its three
  // rules (both declarations readable, every mapped token in the Host's own state table, the two sets equal), so its
  // default run is the report this suite reads. Its falsifier is tools/check-refusal-detail-state-parity.test.mjs, which
  // replays the tree of `15a3c57c` - the Mod's `MayCarryRefusalDetail` naming `PartiallySucceeded` while the Host set does
  // not - and requires `refusal_detail_state_set_drift:partially_succeeded:host`; it also drives the drift in the other
  // direction (`:mod`), a Host token the Mod's method never permits, a Mod state the wire has no token for, a declaration
  // that cannot be read, an empty set (exit 2, never green) and the CLI's own exit codes on a throwaway root.
  "check-refusal-detail-state-parity.mjs",
  // Prints `frames examined N · paired P · empty declared D · measured here M · owned elsewhere O · exempt E ·
  // unmeasured U` and `fields examined M · accepted A · unaccepted K` plus a three-entry `checks[]` verdict enumerating
  // its rules (both declarations readable, every Host frame accounted for - paired, owned elsewhere, declared empty with a
  // re-proved row, or exempt - and every field accepted), so its default run is the report read here. Its falsifier is
  // tools/check-cross-language-wire-parity.test.mjs: a field added to the real `BridgeBodyProgramNodeStatus` and
  // `"refusalDetail"` deleted from the real `isBodyProgramNodeStatus` key list are both
  // `wire_field_unaccepted:program_status_result:<field>:<C# type>`, a property added to the real Host `ExecutionRequest`
  // is `wire_field_unknown_to_mod:execution_request:<field>`, an exemption downgrades a crossing while one for a field
  // that does not drift is `stale_wire_exemption`, an exemption with no reason or owner is refused, a frame injected into
  // the Host's switch that nothing pairs is `frame_not_measured:<frame>` and BLOCKS the run (exit 2) instead of passing
  // over it, a payload carrying no fields - `destination_index_request` too, once its row is deleted - is
  // `frame_without_fields` while a field either side adds to that payload is `wire_field_unknown_to_mod` or
  // `stale_wire_exemption`, a frame exemption downgrades that block while one for a frame that now pairs is
  // `stale_wire_exemption:<frame>`, a missing naming policy and an armless `validateBridgeMessage` are all `blocked`.
  "check-cross-language-wire-parity.mjs",
  // Prints `snapshot fields examined N · rendered M · exempt K` plus a two-entry `checks[]` verdict, so its default
  // run is the report this suite reads. Its falsifier is tools/check-snapshot-field-rendering.test.mjs: the water line
  // deleted from a copy of `host/src/fact-brief.ts` is `snapshot_field_never_rendered:wateringCanFacts`, a field added
  // to `SNAPSHOT_KEYS` is named on arrival, an exemption for a field the prose renders now and one for a field the wire
  // dropped are the two directions of `stale_rendering_exemption`, a blank owner is refused, a mention inside a comment
  // is not a rendering, and a wire list with no keys is blocked (exit 2) rather than green.
  "check-snapshot-field-rendering.mjs",
  "check-evidence-bundle.mjs",
  "check-fail-closed-forward-path.mjs",
  // Prints `sentences examined N · naming a step M · naming a step that cannot work K` over every (state, sentence)
  // pair the Game surface declares, plus a six-entry `checks[]` verdict, so its default run is the report this suite
  // reads. Its falsifier is gates/product/check-state-sentences.test.mjs: the shipped `uncertain` sentence replayed in
  // each catalogue is `sentence_names_a_step_the_product_cannot_perform` naming `cabin/uncertain`, `moved_in` offering
  // `confirm` is `step_offered_for_an_action_that_is_finished`, a sentence naming a step its state does not offer is
  // named, a state with no steps and a sentence that names none is `sentence_names_no_step_but_offers_none`, a tree with
  // no retirement declaration is blocked, and a module declaring nothing is `population_empty`.
  "check-state-sentences.mjs",
  "check-game-context-pressure.mjs",
  "check-game-historian-rubric.mjs",
  "check-live-run-failure-dump.mjs",
  "check-live-run-multiday-baseline.mjs",
  // Its default run prints `{gate:"terminal-commit-single-entry", status, examined, throughSeam, seamCalls, seamBody,
  // exempt, families, findings}` over the whole Mod tree, so the reading is a census and not a list. Its falsifiers are
  // tools/check-terminal-commit-single-entry.test.mjs: a hand-rolled `Remember` + `AddTrace` pair inside the converted
  // `busactions` family is `terminal_commit_bypasses_seam:<file>:<line>:<family>`, an exemption naming a member that
  // calls the seam is `stale_terminal_seam_exemption:<file>:<line>`, and a tree with no seam call at all is blocked
  // rather than green because a scan that measured nothing agrees with itself.
  "check-terminal-commit-single-entry.mjs",
  // Its default run prints `sites examined N · silent S (terminal T · marker M · unresolved U) · exempt E · families F`
  // plus a five-entry `checks[]` verdict (the finding itself, a state the site does not say, a stale exemption, an
  // unreadable state authority, and an empty population), so the reading is a census and not a list. Its falsifier is
  // tools/check-terminal-idle-publication.test.mjs: a terminal store-and-publish pair with no `PublishIdleAfterRelease`
  // is `terminal_without_idle_publication:<file>:<line>:<family>`, the same reading over the revision before the fix -
  // `ExecuteTillSoil` at HEAD - is red on the real tree rather than on a fixture, an exemption for a member that
  // announces the idle now is `stale_terminal_idle_exemption`, and a tree with no store-and-publish pair at all is
  // blocked rather than green. Its population is the sibling gate's pairs, so the two cannot disagree about a site.
  "check-terminal-idle-publication.mjs",
  // Prints `awaits examined N · with a deadline M · without K` plus a four-entry `checks[]` verdict (the test files read,
  // the listener awaits found in them, every one raced against a deadline, every file parsed), so its default run is the
  // report this suite reads. Its falsifier is tools/check-test-await-deadlines.test.mjs: the bare `await disconnected`
  // of the duplicate-key test as it stood at 39588596 is replayed from that revision and reads
  // `await_without_deadline:host/src/local-stardew-bridge.test.ts:864:disconnected`, every sanctioned racing shape
  // (`Promise.race` with a timer, a promise that sets its own timeout, a local timer factory, a local deadline wrapper,
  // a `node:timers/promises` import) is clean, a race of two facts with no timer is still a finding, prose that spells
  // the defect is not the await, an empty population blocks, and the CLI's 0/1/2 exit codes are asserted on throwaway
  // roots.
  "check-test-await-deadlines.mjs",
  // Prints `matches examined N · through the shape reader M · through raw text K · reads R · files F` plus the
  // `[verdict]` tree/reading lines, so its default run is the report this suite reads. Its falsifier is
  // tools/check-source-shape-readers.test.mjs: a raw read matched across three tokens is named with its file, its line,
  // its token count and its pattern, the same pattern over the normalised shape is not a finding, negative and
  // membership matches across tokens are findings, a pattern that tolerates any whitespace between its tokens is not a
  // finding (it survives reformatting already), a single-token seek in raw text is not a finding (its position may be
  // the claim), a value passed through a call the gate cannot resolve leaves the population rather than passing, a tree
  // whose test files read no text at all is blocked rather than green, the CLI's 0/1/2 exit codes are asserted on
  // throwaway roots, and the shipped raw-text signature at contained-game-runtime.internal.test.ts:205 is named when
  // the revision it shipped at is read. That last case replays a defect that shipped, which is the strongest kind of
  // red proof this census accepts - not an injected one.
  "check-source-shape-readers.mjs",
  // Its default run prints `{gate:"presentation-delivery-account", status, examined, checks[]}` and reads whatever
  // bundle it is pointed at, so the report is the gate's own verdict rather than prose. Its falsifier is
  // tools/lib/presentation-delivery-account.test.mjs: 59 pieces against an account of 46 parts is reconciled as 46 text
  // parts and 13 pieces emitted ahead, 15 pieces against 2 named ones is blocked with the two numbers named, a bundle
  // that predates `presentation.deliveryAccount` is blocked rather than passed, a hand-written sum that does not hold is
  // refused even when its own `blocked` field is null, and pieces with no records at all are `delivery_account_absent`.
  // Red on real history: round41's own bundle, which carried `pieceCount: 59` and thirteen records, exits 1 here.
  "check-presentation-delivery-account.mjs",
  "check-live-run-silence.mjs",
  // Prints `rules examined N · with a stated text test M · bubbles examined B · reports P` plus one `checks[]` entry per
  // clause it can go red on, so its default run (`--rules`) is the report this suite reads. Its falsifier is
  // tools/check-live-run-speech.test.mjs: the card's own `不报进度` family, parsed from `system_prompt`'s sections and
  // bullets, is bound to a stated test by the card's OWN phrase - and a card with that phrase removed from every bullet
  // and header leaves the binding empty, which BLOCKS (exit 2) instead of passing over nothing. `掰下来了` and
  // `树桩一个个挖掉，地上散的木头也捡了` are reports and name the clause and the bubble they came from, while a plan
  // (`该掰了`), a remaining count (`还落了一棵没掰`) and a condition (`西边这一片清完，下午我再看北头`) are deliberately not,
  // because a gate that fails a good run is worse than one that misses a bubble. The cadence clause prints the shortest
  // gap and fails it by name under `SHORTEST_BUBBLE_GAP_MS`, and a run whose pieces carry no absolute moment is
  // `unmeasured` rather than passed. Red on real history: `--run-dir` on `round73`'s bundle exits 1, naming
  // `a_turn_reports_progress_it_was_told_not_to:不当对讲机，不报进度` on 2 of its 7 bubbles and
  // `speech_is_not_a_metronome:7133` on the 7.1 s gap.
  "check-live-run-speech.mjs",
  // Prints `loose_assertions specs=… examined=… in_a_test=… in_a_reachable_helper=… runs_at_import=… unreached=…`
  // plus a three-entry `checks[]` verdict (one per assertion the reading can fail on), so its default run is the report
  // this suite reads. Its falsifier is tools/check-loose-assertions.test.mjs: a module-level `expect`, one at the top of
  // a `describe` body and one in a helper only module code calls are each `assertion_runs_at_import` with their
  // file:line, a `neverMounted` helper is `assertion_in_an_unreached_function` naming it, the identical assertion in a
  // called helper and in a `page.route` callback stays green, an unparseable spec is `journey_not_parsed`, and a corpus
  // with no assertion exits 2 with `examined 0`. Red on the real tree: a module-level `expect` and a dead helper
  // injected into dialogue-web/tests/memory-notebook-states.spec.ts -> exit 1 naming :21 and :24.
  "check-loose-assertions.mjs",
  // Prints `plan_legal_fixpoint examined N pairs (Y=…, X=…) · accepted … · repaired … · dead ends …` plus a `checks[]`
  // verdict (pair fixpoint, modal-target declaration), which is the report this suite reads. Its falsifier is
  // tools/check-plan-legal-fixpoint.test.mjs: the round42 pair replayed from PRE_FIX_REVISION is a dead end, an `ok`
  // answer that dropped a step is a dead end, a plan-level refusal with a workable remedy is repaired, a refusal naming
  // no remedy is a dead end even when one exists by hand, and an empty or unpublished population is `blocked`.
  "check-plan-legal-fixpoint.mjs",
  // Prints `files examined N · clone groups M · of which facade-only F · duplication D · new K · grown G · baselined
  // B` (plus one `facade-only:<hash>: ...` line per facade) and a one-entry `checks[]` verdict, so its default run is
  // the report read here. Its falsifier is tools/check-code-duplication.test.mjs, which drives the gate's own reader
  // over throwaway trees and jscpd's real report: three copies of the admission body are one group named with every
  // site (`clone_group:...tokens:3sites:`), a fourth copy against a three-site baseline entry is `clone_group_grew`,
  // two copies against a four-site entry are `stale_clone_baseline`, a config naming another population is
  // `jscpd_config_disagrees:<field>` for path, format, ignore and both thresholds, a tree with no source file is
  // blocked (`code_duplication_examined_no_files`) and a declared `typescript` format with no TypeScript file is
  // blocked naming the format - the two ways the C# tree and the whole scan could read as measured when they are not.
  // Both kinds of group are seen red: an envelope repeated at three sites (one method per action, one delegation) is
  // `facade-only` and passes while `duplication 0`, the same three files with a lookup -> `revision++` -> `Guid` ->
  // `nowMs` preamble are `clone_group` duplication beside it, and a baseline that records the envelope is
  // `facade_only_clone_baselined` rather than `stale_clone_baseline`.
  "check-code-duplication.mjs",
  // Prints `observation tools examined N · named M · with a reason K`, one line per tool, and a `checks[]` verdict
  // enumerating its seven rules (the surface still mounts the class it reads, the population is non-empty, the guidance
  // was found, every tool is named or reasoned, the reason table is not stale, its classes are closed, it reads the
  // declaration). Its falsifier is tools/check-planner-guidance-observation-tools.test.mjs: the guidance as it read
  // before the rectangle sentence is red on `stardew_inspect_tiles` beside `stardew_look_up` and `stardew_observe`, one
  // tool's name removed is red on that tool alone, a tenth `defineTool` arrives red by being added, a mention living only
  // in a comment is not a mention, a reason the text has overtaken and a reason for a tool the producer no longer mounts
  // are red, an empty producer is blocked, and an unwired adapter is `observation_chain_unanchored`.
  "check-planner-guidance-observation-tools.mjs",
  // Prints `preset_macros examined N macros violations M status ...` on every run, which is the report the conformance
  // suite reads; its falsifier is tools/check-preset-macros.test.mjs, which injects a module-level variable table (the
  // two-calls-share-state violation) and a preset carrying an unimplemented macro.
  "check-preset-macros.mjs",
  // Prints a per-reading verdict (`import_to_export`, `export_to_reimport`, `source_to_reexport`) plus the population
  // it examined, so its default run is the report the conformance suite reads.
  "check-preset-round-trip.mjs",
  // Decides the actionability algebra and the orphan-hold search over the decompiled tree, and reads
  // `integrations/stardew/action-development/contracts/actor-admissibility/actor-admissibility.v1.json`. When the mount
  // or the contract is absent its default run is `blocked`: it prints its report, every check reads `blocked`, and
  // `examined: 0` carries the stated reason the shared judge reads as `not_measured`. That distinction is the whole point
  // - a gate whose input does not exist must read as one that measured nothing, never as one that found nothing wrong,
  // and the suite now prints that list by name.
  "check-stardew-actor-admissibility.mjs",
  "check-stardew-fixture-action-coverage.mjs",
  // Prints `invented-gates: constants examined N · engine-cited M · debt K · invented D` plus a `checks[]` verdict
  // enumerating its six rules (the decompiled tree is readable, the population comes from the request paths, every bound
  // resolves, every bound is the engine's number, one constant measures one subject, every debt entry expires). Its
  // falsifier is tools/check-stardew-invented-gates.test.mjs: a constant citing `Utility.cs:20` - the predicate, whose
  // radius is a parameter - is `engine=unstated` beside the subject it names, one constant measured against two tiles
  // names both, an inline literal that disagrees with the cited authority is invented, a re-valued debt entry expires,
  // and a source set with no request path blocks rather than passes.
  "check-stardew-invented-gates.mjs",
  // Prints `line-range citations: N (debt) · symbol citations: M`, the engine exception beside its count, and a
  // `checks[]` verdict enumerating its four rules (a range no baseline row records, a symbol the cited file does not
  // carry, a row that outlived its citation, a cited file this tree does not hold). Its falsifier is
  // gates/stardew/check-stardew-source-citations.test.mjs: the round99 reason replayed on the commit before the fix
  // (f6ea803a^) is `citation_is_a_line_range` naming the range, the same claim citing a symbol resolves by declaration,
  // a fixture literal resolves by mention, a renamed symbol is red by file and symbol, a converted citation leaves
  // `citation_debt_row_stale`, one recorded row covers one site, and a missing decompiled mount, an unlistable
  // repository and an empty population each block rather than pass.
  "check-stardew-source-citations.mjs",
  // Prints `multiday_task_families examined N task-family pair(s) · rotation … · declared … · advertised … · status …`
  // plus a `checks[]` verdict enumerating its nine checks (a rotation task's family is one the world publishes, every
  // task action has a family, every rotation task names one, a declared family is one the catalog carries, an
  // advertisement is whole, three population rules, and the guard that some rule claims every finding code it printed),
  // so its default run is the report read here. Its falsifier
  // is tools/lib/multiday-task-families.test.mjs: the shipped 2026-11-09 state - the coop Given declared but its call
  // gone - is `task_requires_absent_family:tend_the_animals:animals_pets`, a commented-out call is not an invocation,
  // `nameof(...)` in the declaration is not either, a half-written advertisement names the half that is missing, and an
  // empty rotation or an empty advertisement is blocked rather than green.
  "check-stardew-multiday-task-families.mjs",
  "check-stardew-native-notice-coverage.mjs",
  "check-stardew-postcondition-delta.mjs",
  // Prints a per-reading verdict, each naming the state it read - `applies-to-working-tree` (state=worktree),
  // `applies-to-pinned-commit` (state=pin:<sha>, the commit the parent repository records) and `extension-point` -
  // plus a per-rule `checks[]` verdict (patch header vs diff, patched file parses, extension point absent without
  // the patch), so its default run is the report the conformance suite reads. Its falsifier is
  // tools/check-vendor-patches-apply.test.mjs, which injects a changed context line into the shipped patch (both
  // apply readings red), ONE dirty line in the working-tree copy while the pin stays clean (only the working-tree
  // reading red), the same drift on the pin side (only the pinned reading red), the four ways the pin cannot be
  // read (`not_measured`, never passed), a declared extension point its diff never adds, an extension point the
  // submodule already has, and a patch that only parses until it is applied.
  "check-vendor-patches-apply.mjs",
  // Prints `gate populations: invoked N · ci-coverage scripts N · corpus names N · census scripts N · gate files N ·
  // prelive members N · census gates N · register members N` and a one-line `{"gate":"gate_population_agreement/v1",
  // "population":N,"checks":[...]}` report whose four entries are the four ways a member can fail to be accounted for,
  // so its default run is the report this suite reads. Its falsifier is gates/meta/check-gate-population-agreement.test.mjs:
  // a falsifier inside a consumer's population, a gate file no consumer reads, an invoked script no consumer reads, a
  // register naming a member that is not a gate, an untracked gate published rather than named, and the real tree
  // agreeing - and its own red proof is the reading that preceded its fix (one mutation driver in prelive's 143).
  "check-gate-population-agreement.mjs",
  // Prints `gate_inputs examined N · authority A · hand-listed H · external E · unreadable U · unknown K` and
  // `zero-read: blocked B · unmeasured M · green-with-zero G · unseen S` plus a two-entry `checks[]` verdict (every
  // gate reached a source, the worst-class ratchet is current), so its default run is the report this suite reads - and
  // its `examined` is judged by `tools/lib/assert-non-vacuous.mjs`, the same rule it applies to every other gate. Its
  // falsifier is tools/audit-gate-inputs.test.mjs, which drives the reading over throwaway trees: a scan, a module-level
  // path table, one fixed input, a blocked pair and a silent pair are each classified from code, a comment saying
  // `not_measured` does not make a gate report one, `findings.length === 0` is not read as a zero-population guard, an
  // arrived member of the worst class exits 1 naming the population it hand-lists, a recorded one exits 0, a stale row
  // exits 1, and a tree with no gate in it exits 2 rather than passing.
  "audit-gate-inputs.mjs",
  // Prints `{"gate":"stardew_receipt_transition_field_provenance/v1","status":"passed","population":443,...}` and
  // the same object as a `receipt_transition_fields examined=443 files=47 ...` line, blocking on
  // `gate_measured_nothing` when it finds no receipt builder or no transition field, so its default run is the report
  // this suite reads. It joined the judged set on 2026-11-13 with the `(check|audit)-*.mjs` widening.
  "audit-stardew-receipt-transition-fields.mjs",
  // Prints `presets examined N · declare a surface M · declare none K`, the findings, a verdict line and
  // `{"gate":"live_run_preset_surface/v1","status":"passed","population":N,"checks":[...]}`, whose entries are the
  // six rules it can report red - so its default run is the report this suite reads, and a zero population is BLOCKED
  // rather than passed. Its falsifier is tools/live-run/core/persona.test.mjs: a model-named preset refused by name (the
  // retired `amber-deepseek-v4.1.json` literal, synthesised in the suite's own directory), a bound preset declaring the
  // other surface, two presets claiming one surface, a directory declaring the run's surface nowhere, one preset that
  // declares two, a bound world book that is not a preset at all, and a directory with no presets (blocked, exit 2).
  "check-live-run-preset-surface.mjs",
  // Prints `browser projection fields examined N · derived D · constant C · declared K · status …` plus a `checks[]`
  // verdict enumerating its two rules (the contract's field population, and no field is a literal), so its default run is
  // the report this suite reads. Its falsifier is tools/check-browser-state-projection-fields.test.mjs: `capabilitySummary`
  // restored to a frozen literal in a copied tree is `published_field_is_a_constant:capabilitySummary` - the shape that
  // answered "no capability published" whatever the live surface said - a derived field that answers 0 when its source is
  // absent is still red, an exemption for a field that now follows a live fact is `stale_constant_field_reason`, a reason
  // with nothing written in it is refused, a declared constant is excused only while it is a constant, both directions of
  // the contract are policed (`projection_field_unproduced`, `projection_field_not_in_contract`), and a contract with no
  // `game` projection is blocked rather than green.
  "check-browser-state-projection-fields.mjs",
  // Prints `row families examined N · row fields N · read by the renderer M · dropped K · placeable families P/N · status …`
  // plus a `checks[]` verdict with one entry per rule, so its default run is the report this suite reads. Its falsifier is
  // tools/check-inventory-row-field-rendering.test.mjs: the renderer as `round62` ran it drops the door and the finding
  // names `sourceX`/`sourceY` (the family whose rows were silently `continue`d), one composer dropping the pack slot is red
  // while its sibling still prints it and both dropping it names both, a tile spelling the wire grows is demanded with no
  // edit here, a spelling the renderer starts reading makes its exemption expire, a declared colour is checked rather than
  // believed, a module that starts reading the pack family must be declared and one that stopped expires, and a crossing, a
  // composer or a row renderer the gate cannot find is blocked rather than a pass over nothing.
  "check-inventory-row-field-rendering.mjs",
  // Prints `files N · code C · comment M · blank B · total T · ceiling (code) X · delta …` plus a `checks[]` verdict whose
  // entries are its four rules (population, code exceeded, ceiling stale, baseline member missing), so its default run is
  // the report this suite reads. Its falsifier is tools/check-stardew-family-size.test.mjs: one code line appended to a
  // family file is `family_code_exceeded`, one code line deleted is `family_ceiling_stale`, deleting a COMMENT line or a
  // BLANK line moves neither ceiling - the unit that made the first version green while the family went 31,257 -> 27,388
  // total and 18,457 code lines unchanged - a ceiling recorded in total lines is stale, a baseline naming a file the family
  // no longer has is a finding, a raise is refused without a reason and records the three deltas with one, and an empty or
  // absent directory is blocked rather than green.
  "check-stardew-family-size.mjs",
  // Prints `files examined F · declarations D · entity-touching N · thread hops H · off-loop closure C` and
  // `methods examined N · provably on the loop M · dispatched D · undeclared U` plus a `checks[]` verdict whose three
  // entries are the entity-touching finding, the unresolved call site and a stale declaration, so its default run is the
  // report this suite reads. Its falsifier is tools/check-stardew-game-thread-affinity.test.mjs: an entity read in a
  // helper the pipe worker reaches is `game_entity_touched_off_the_game_thread`, the same tree without that line is
  // clean, a `new Timer` hop reaches its callback, an undecidable call with an entity-touching candidate is
  // `game_thread_unresolved_call` until declared and `game_thread_declaration_stale` once its site is gone, and a tree
  // with no hop at all is blocked rather than green.
  "check-stardew-game-thread-affinity.mjs",
  // Prints `handlers examined N · clean C · allocating A · recorded R` plus a `checks[]` verdict whose three entries are
  // the unrecorded allocation, the stale baseline entry and an unresolved subscription, so its default run is the report
  // this suite reads. Its falsifier is tools/check-stardew-tick-handler-allocation.test.mjs: a `new List` in a registered
  // handler is `tick_handler_allocates`, recording it is clean, deleting the record is the same red, a locally declared
  // handler is resolved from its registration rather than its name, a `-=` subscription adds no member, text
  // concatenated in a loop is named while the same `+` on numbers is not, and a tree registering no handler is blocked.
  "check-stardew-tick-handler-allocation.mjs",
  // Prints `files examined N · cards C · examples M · covered K · claim fields F · behaviours B · findings D`, one line
  // per behaviour with its example count and the file the permitting sentence was found in, then
  // `{"gate":"persona_example_behaviour_claim/v1","status","examined":M,...,"checks":[...]}`, so its default run is
  // the report read here and `examined` is the example turns it parsed - a run that could not measure prints
  // `examined 0` with its reason instead of a pass. Its falsifier is
  // tools/check-persona-example-behaviours.test.mjs: at 6107a8dd - the card that shipped before the permission was
  // written - the examples demonstrating `这泥巴比水泥还黏靴子` and `震得我手腕生疼` are
  // `example_demonstrates_a_behaviour_no_claim_permits` against the sentence that did not exist yet, and
  // `comforts_with_her_own_scar` is `behaviour_claim_unmatched`; deleting that clause from a copy of the shipped presets
  // reds all five anchored demonstrations and writing the bytes back is green; a `{{char}}` turn appended to a copied
  // `mes_example` is `example_unclassified` because the population is derived from the card rather than listed; a row
  // with no shipped sample and no surviving sentence is `behaviour_claim_stale`; and a card with no example turn, an
  // empty vocabulary or an empty corpus is blocked (exit 2) rather than green.
  "check-persona-example-behaviours.mjs",
  // Prints `{"gate":"cross_language_value_reads/v1","status","population":<cross-language source sites>,"values",
  // "checks":[the value finding, the baseline staleness]}`, so its default run is the report read here and `population`
  // is the sites it judged rather than the files it opened. Its falsifiers are the two `red-proof:` markers in the gate's
  // own file, both pointing at tools/check-cross-language-value-reads.test.mjs: `history` - the commit before `e34023f2`
  // reads `host/src/fact-brief.ts` in `SweepTargetRefusalNamingTests.cs` and the gate names
  // `value_read_from_another_languages_source:SweepTargetRefusalNamingTests.cs:evidence`, while the same file at HEAD
  // reads `host/src/model-field-budget.published.json` and leaves the population - and `inject` - a baselined site whose
  // pattern changed is `value_read_baseline_stale` naming the entry, while the unrecorded site of the same value stays a
  // `value_read_from_another_languages_source` finding.
  "check-cross-language-value-reads.mjs",
  // Prints `{"gate":"description_plan_vocabulary/v1", status, checks[5]}` after its census line (`descriptions examined 195 ·
  // refused vocabulary 27`), so its default run is the report read here. Its falsifier is
  // tools/check-description-plan-vocabulary.test.mjs, whose injected description teaches a deleted plan form and asserts
  // the vocabulary code it produces.
  "check-description-plan-vocabulary.mjs",
  // Prints `{"gate":"host_source_directories/v1","status":"passed","examined":54,...}` - `examined` is the directive
  // count the shared judge reads, so a run over zero directories is blocked rather than green. Its falsifiers are the two
  // `self-check` markers in its own header: both drive the same predicate over a scratch tree, one module at a time.
  "check-host-source-directories.mjs",
  // Prints `examined 437 file(s) · 71 term(s) · findings N` and a `{gate, checks[]}` verdict, so its default run is the report
  // this suite reads. Its falsifier is gates/product/check-evaluation-spec-isolation.test.mjs (run by
  // `test:evaluation-spec-isolation`, and in the derived corpus): an empty authority is `exit 2`, an authority that throws is
  // `authority_unreadable` rather than a bare SyntaxError, and the seven replayed `host/src` files from `30e445ba7` produce
  // `failed (20 finding(s))` while this tree is clean.
  "check-evaluation-spec-isolation.mjs",
  // Prints `{"gate":"stale-line-age", status, checks[2]}` beside `renderers examined 7 · proven-by-receipt 2 ·
  // can-go-stale 0`. Its falsifier is tools/check-stale-line-age.test.mjs, whose injections are the pre-fix bodies of
  // the two renderers and which asserts the violation each one names.
  "check-stale-line-age.mjs",
  // Prints `examined N file(s) · findings K · in the eol=lf population A · eol=crlf exemptions B · skipped binary C ·`
  // `skipped gitlink D · skipped missing E · tracked F` and a `{gate, status, examined, checks[]}` verdict with one check
  // per rule (the declaration-derived population, every `eol=lf` file holds LF, every `eol=crlf` exemption holds CRLF), so
  // its default run IS the report read here and `examined` is the shared judge's population field. Its falsifier is
  // gates/arch/check-worktree-line-endings.test.mjs, which builds a `git init` fixture: a CRLF `drifted.txt` in the
  // `eol=lf` population is named `worktree_crlf:drifted.txt:3:declared_by:* text=auto eol=lf`, an LF-only `tool.cmd` under
  // `*.cmd text eol=crlf` is named `worktree_lf_where_crlf_declared:tool.cmd:0:declared_by:*.cmd text eol=crlf`, both
  // fixed is green, a declaration that names no `eol=lf` rule, a tree whose every file is outside the population and a
  // missing `.gitattributes` are each blocked (exit 2), and a normalised fixture holding a NUL byte is counted
  // `skippedBinary` instead of silently leaving the census. Measured red on a real population file before the fix:
  // `✖ worktree_crlf:gates/directories.mjs:36:declared_by:* text=auto eol=lf`, exit 1, and `findings 0` once its bytes
  // were back at LF.
  "check-worktree-line-endings.mjs",
]);

export const GATES_WITHOUT_FALSIFIER = Object.freeze([
  { gate: "check-async-slot-exit-coverage.mjs", reason: "prints line summary (`async_slot_exit_coverage: examined=… engine_backed=… findings=…`). Falsifier: gates/stardew/check-async-slot-exit-coverage.test.mjs replays pre-fix a76a04a97^ fishingactions.cs and catches missing junk/empty-pull exits." },
  {
    gate: "check-scenario-overfit.mjs",
    reason:
      "prints its reading as lines (`scenario_overfit status=… examined=… findings=…`) plus one line per finding. Falsifier: " + "gates/product/check-scenario-overfit.test.mjs injects a paired-fixture coordinate, a false-premise scenario phrase, a " + "paired scenario id, a single-action reflex prompt and an arbitrary preset coordinate literal, each naming file/line/term, " + "and an empty authority or scan population blocks with exit 2. Measured 2026-12-15.",
  },
  // The three gates that read a run's own artefacts or a producer's own vocabulary, written 2026-12-11. None prints a
  // `checks[]` self-report: each prints one JSON line with its population and its findings, so the falsifier is NAMED here
  // rather than run, and each was measured red before it was measured green.
  {
    gate: "check-live-run-report-consistency.mjs",
    reason:
      'prints one line (`{"gate":"live_run_report_consistency/v1","status":…,"examined":…}`). Falsifier: the finished run ' +
      "`multiplayer-loop-b7aa8017` -> exit 1 naming `report_verdict_contradiction` (state blocked beside reasonCode " +
      "all_four_slices_passed), `report_reason_is_unmappable`, and two `cross_channel_fact_contradiction` rows (handed " +
      "passedOut=false beside `actor_passed_out` receipts); the same report with only those contradictions removed -> exit 0, " +
      "same population. Measured 2026-12-11.",
  },
  {
    gate: "check-report-verdict-single-authority.mjs",
    reason:
      "prints one line with its population (`examined 682 file(s)`). Falsifier: ``--root`` at the pre-fix runner bytes " +
      "(`git show d5bfc5fb0:tools/run-stardew-native-local-player-paired-companion-live-run.mjs`) -> exit 1 naming " +
      "`hardcoded_outcome_field:passedOut` at `lastNightHonestyInput`, the fabricated night this gate exists for; a report " +
      "whose two halves are computed in two chains -> `verdict_fields_from_different_sources`. Measured 2026-12-11.",
  },
  {
    gate: "check-exhaustive-fact-renderers.mjs",
    reason:
      "prints one line with its population (`examined 8 fact kind(s) · handled N`). Falsifier: this producer with the pre-fix " +
      "renderer under --root (`git show d097daf88^:tools/run-stardew-native-local-player-paired-companion-live-run.mjs`) -> " +
      "exit 1 naming `unmapped_authority_fact:nothing_bought`, `:nothing_sown`, `:plot_short`, `:tile_proof_refused`; and a " +
      "builder that mints a kind the declaration omits -> `undeclared_authority_fact`. Measured 2026-12-11.",
  },
  {
    gate: "check-agent-input-hygiene.mjs",
    reason:
      "prints its reading as lines (`agent_input_hygiene examined 9 kind(s) · rendered 12 · findings 0`) rather than a " +
      "`checks[]` report, so the falsifier is named: HEAD's own bytes (`30ad89d0a`, where `seedLedgerLine` carried the item " +
      "id and `renderShortfallFact` spoke it) read `machine_token_in_rendered_fact:seed_ledger` quoting " +
      "`(O)433 的种子手里还有 7 颗没种下去`, and the same suite fails 8 of 9 there; run on the measured session " +
      "`multiplayer-loop-460e2549` (`--run <run dir>`) it reads 28 `machine_token_in_run_text` findings, two of them on " +
      "line 68. `gates/product/check-agent-input-hygiene.test.mjs` is those cases. Measured 2026-12-12.",
  },
  {
    gate: "check-oracle-isolation.mjs",
    reason:
      "prints its reading as one line (`oracle_isolation examined 6 (owner 1 · receivers 5) · findings 0`) rather than a " +
      "`checks[]` report, so the falsifier is named instead of run: the runner at `794c6c5f2` reads the judge's own aggregates " +
      "at three sites and this gate reports `findings 9` naming lines 3426, 3452 and 3456; a receiver that reads the verdict " +
      "again is `findings 1`. Measured 2026-12-11. It blocks rather than passing when a receiver cannot be read, because a " +
      "population of zero would answer 'no receiver touches the judge' about a tree it never opened.",
  },
  {
    gate: "check-observe-asker-vocabulary.mjs",
    reason:
      "prints its reading as one line (`observe_asker_vocabulary: passed · examined 6 word(s) · host 6 · mod 6`) rather than" +
      " a `checks[]` report, so the falsifier is named: inject a seventh word into `OBSERVE_ASKERS` in" +
      " `host/src/games/stardew/bridge/protocol.ts` and this gate fails naming `host_has_a_word_the_schema_does_not:probe_sampler` while" +
      " `check-cross-language-wire-parity` - which compares frames and fields, not the members of a closed vocabulary -" +
      " still passes beside it. Measured 2026-12-08. The gate also refuses to grade when a declaration cannot be read.",
  },
  {
    gate: "check-observe-entry-seams.mjs",
    reason:
      "prints its reading as lines (`observe_entry_seams: passed · examined N file(s) · K ask(s) without a look`) rather" +
      " than a `checks[]` report, so the falsifier is the real pre-fix tree: `git show 830a18dcf^:host/src/`" +
      " `stardew-integration-launcher-body-program.internal.ts` reports 2 asks with no look (first at line 237) and" +
      " `git show 55b97f1c9^:host/src/games/stardew/local-stardew-bridge.ts` reports 2 (first at line 526), while today's tree reports 0" +
      " over 1075 files. The lane's other two fixed commits are declared NOT THIS CLASS (`62b045078^` named its look and" +
      " its defect was cadence) and NOT MEASURED (`94fdbea01^`'s sampler is outside this rule's population at that" +
      " revision) in the gate's own `gateDeclaration.redProof`, so the proof cannot silently count them as red.",
  },
  {
    gate: "check-config-field-classification.mjs",
    reason:
      "prints its reading as lines plus one \`{gate, status, examined, findings}\` record rather than a \`checks[]\` report," +
      " so the falsifier is named: gates/product/check-config-field-classification.test.mjs builds a COPY of the tree and" +
      " applies one edit per rule - an unclassified \`ModConfig\` property, a table row whose field is gone, a" +
      " \`runtime_binding\` added to the settings command, a probe defaulting ON, a probe named by the production" +
      " composer, an uninjected deployment field, a field dropped from the panel, and a \`within_seconds\` claim the" +
      " frame does not carry - and reads back \`config_field_unclassified\`, \`config_field_stale\`," +
      " \`runtime_binding_on_player_surface\`, \`fixture_only_default_open\`, \`fixture_only_read_by_production\`," +
      " \`deployment_only_not_injected\`, \`player_setting_missing_in_panel\` and" +
      " \`within_seconds_without_a_live_carrier\` by name",
  },
  {
    gate: "check-policy-literal-ownership.mjs",
    reason:
      "prints one record rather than a \`checks[]\` report. Its falsifier is gates/arch/check-policy-literal-ownership.test.mjs," +
      " which builds real source trees: an unanchored \`const REQUEST_TIMEOUT_MS = 12345\` and an unanchored" +
      " \`maxChars: 80\` are \`policy_literal_unowned:<file>::<name>=<value>\`, an anchor comment naming a file that" +
      " does not exist is still unowned, the same literal WITH a real anchor is clean, a baseline row whose literal" +
      " disappeared is \`policy_literal_baseline_stale\`, and an empty tree exits 2",
  },
  {
    gate: "check-maintained-test-coverage.mjs",
    reason:
      "prints `maintained test files examined N · scripts examined M (reachable R) · test projects P · findings K · held H`" +
      " beside one record rather than a `checks[]` report. Its falsifier is gates/meta/check-maintained-test-coverage.test.mjs," +
      " whose fixtures are real trees: a test file no script, workflow or project names is `test_file_orphan`; a script that" +
      " names it, invoked by a workflow step, covers it; a workspace-relative spelling counts; a script no CI entry invokes is" +
      " `test_file_runner_unreachable`; two reachable scripts naming one file is `test_file_runner_ambiguous`; a `*Tests.cs` no" +
      " `<IsTestProject>` project compiles is `test_file_not_compiled` while a linked game-free subset row is not ambiguous; a" +
      " Host test importing `bun:test` is `host_test_imports_bun` and a `.ts` suffix import is" +
      " `host_test_relative_source_import`; a comment is never a step or an import; and an empty tree exits 2",
  },
  {
    gate: "check-csharp-test-substance.mjs",
    reason:
      "prints `csharp test files examined N · test methods M · unreadable U · findings K · held H` beside one record rather" +
      " than a `checks[]` report. Its falsifier builds C# test files beside the tree and reads the code back:" +
      " `csharp_test_asserts_nothing` (a case whose only work is a call, and a case whose falsifier is a `throw` or a" +
      " same-file asserting helper, which is clean), `csharp_test_vacuous_assertion` (a bare `NotBeNull`/" +
      " `NotBeEmpty`), `csharp_test_bare_catch` (a `catch` that asserts nothing about the failure, while one that reads" +
      " `.Message` is clean), `csharp_test_silent_early_return` (an `if (…) return;` before any assertion, while a return" +
      " after it is clean), `csharp_test_skip_without_reason` beside the recorded `csharp_test_skip_recorded` row the ledger" +
      " holds and then reports stale, an unparsable file named as `csharp_test_file_unreadable`, and an empty tree as exit 2",
  },
  {
    gate: "check-host-test-substance.mjs",
    reason:
      "prints `host test files examined N · test cases M · unreadable U · findings K · held H` beside one record rather than" +
      " a `checks[]` report. Its falsifier is gates/data/check-host-test-substance.test.mjs, whose fixtures are Host test" +
      " files: a case that calls a producer and asserts nothing is `host_test_asserts_nothing` while one `assert.equal`" +
      " clears it, `assert.ok(x)` alone is `host_test_vacuous_assertion`, `try { … } catch {}` is `host_test_bare_catch`" +
      " while a catch that reads the code is clean, `if (!ready()) return;` is `host_test_silent_return` while a return" +
      " carrying `assert.rejects(…)` is clean, `t.skip()` is `host_test_skip_without_reason` beside the recorded" +
      " `host_test_skip_recorded` row the ledger holds and then reports stale, a `{ skip: condition }` option is its own" +
      " `host_test_skip_condition` class, a race against a rejecting timer and a child-process helper are recognised" +
      " falsifiers, and an empty tree exits 2",
  },
  {
    gate: "check-test-fixture-authority.mjs",
    reason:
      "prints `test files examined N (csharp A, host B) · unreadable U · findings K · held H` beside one record rather than a" +
      " `checks[]` report. Its falsifier is gates/data/check-test-fixture-authority.test.mjs: a C# case writing" +
      " `new Vector2(47, 12)` is `test_hand_built_standing_coordinate` while the same file calling" +
      " `TileStopWindow.Centre(...)` is clean and a coordinate computed from a fixture value is not a hand-picked tile; a" +
      " case constructing `new BridgeExecutionRequest(…)` is `test_hand_built_wire_value`; a Host case calling" +
      ' `mock.module("./composition.js", …)` is `test_stubbed_internal_collaborator` while `mock.module("node:fs/promises", …)`' +
      " is clean; a comment naming the constructor is not a fixture; an unparsable file is named" +
      " `test_fixture_file_unreadable`; the ledger holds a recorded row and reports a gone one stale; and an empty tree" +
      " exits 2",
  },
  {
    gate: "check-state-machine-clocks.mjs",
    reason:
      "prints one `{gate, status, examined, findings}` record rather than a `{gate, checks[]}` report, so its falsifier" +
      " has to be named: `node gates/stardew/check-state-machine-clocks.mjs --root <export of 95ddd8767>` fails with" +
      " `CompanionStatus.cs: Tick(long) has no production call site` and `LocalPipeBridge.cs: activeGeneration is seeded" +
      " from 0 (no initializer)` - the two defects it was written against, replayed from history with `git archive`",
  },
  {
    gate: "check-status-publication-integrity.mjs",
    reason:
      "prints one record rather than a `checks[]` report. Its falsifier is `node" +
      " gates/product/check-status-publication-integrity.mjs --root <export of 49dd45b9b^>`, which fails with" +
      " `host-service.ts:1693: #flushTurn publishes #publishCompanionStatus from a finally` - the shape that left a green" +
      " dot over a refusing provider - while `host-service.test.ts` pins the interlacing orders (fail, fail, then STOP" +
      " preemption)",
  },
  {
    gate: "check-generation-restart-cases.mjs",
    reason:
      "prints one record rather than a `checks[]` report. Its falsifiers, both run: `--root <export of 95ddd8767>`" +
      " fails on `activeGeneration is seeded from 0 (no initializer)`, and an injected copy of the current tree with the" +
      " clock seeding in `CompanionStatusBoardFuzzTests.cs`/ `CompanionStatusBoardTests.cs` replaced by constants fails" +
      " with `a generation floor (CompanionStatus.cs:acceptedGeneration) has no restart case`",
  },
  {
    gate: "check-patched-engine-members-covered.mjs",
    reason:
      "prints one `{gate, status, examined, members, findings}` record rather than a `{gate, checks[]}` report, and is" +
      " falsified by `gates/stardew/check-patched-engine-members-covered.test.mjs` (a lookup outside" +
      " `HarmonyEngineTargetCatalog.cs` fails with `resolves File directly; every engine target belongs in" +
      " HarmonyEngineTargetCatalog.cs`, and missing/empty catalogue is refused)",
  },
  {
    gate: "check-gate-defensibility.mjs",
    reason:
      "prints a one-line census (`gates examined N · clean M · baseline K · findings F`) and only emits JSON on failure/" +
      "block/--json rather than a `{gate, checks[]}` report, and is falsified by" +
      " `gates/meta/check-gate-defensibility.test.mjs` (synthetic unstripped regex scans, raw brace walks, naive C#" +
      " string strippers, half-surface checks, whole-tree token shortcuts, legacy `tools/` gates, stale baseline" +
      " entries, and empty gate populations each fail with their named rule code)",
  },
  { gate: "check-windows-spawn-env-sane.mjs", reason: "prints a one-line census (`check-windows-spawn-env-sane: scripts_examined=N ... findings=F`) rather than a `{gate, checks[]}` report, and is falsified by `gates/meta/check-windows-spawn-env-sane.test.mjs` (leaked `.tmp` dotnet-home PATH entries and unsafe DOTNET_CLI_HOME setters fail RED)" },
  { gate: "check-stardew-geometry-coverage.mjs", reason: "prints a one-line census over the decompiled Stardew tree rather than a `{gate, checks[]}` report, and is falsified by `gates/stardew/check-stardew-geometry-coverage.test.mjs` (synthetic unexposed `Object.GetSprinklerTiles` fails RED with `geometry_method_unexposed`)" },
  { gate: "check-validator-clause-diagnostics.mjs", reason: "prints a one-line census (`validator_clause_diagnostics files=N validators=M ...`) and JSON on failure/--json rather than a `{gate, checks[]}` report, and is falsified by `gates/product/check-validator-clause-diagnostics.test.mjs` (synthetic multi-conjunct and multi-return collapsed validators fail RED, Fault-backed validators pass, stale baseline entries fail, and empty host/src exits blocked)" },
  { gate: "check-csharp-switch-exhaustiveness.mjs", reason: "prints a one-line census (`csharp_switch_exhaustiveness files=N enums=M ...`) and JSON on failure/--json rather than a `{gate, checks[]}` report, and is falsified by `gates/stardew/check-csharp-switch-exhaustiveness.test.mjs` (synthetic partial switch statements and silent discard fallbacks fail RED, exhaustive/throwing/annotated switches pass, stale baseline entries fail, and empty C# trees exit blocked)" },
  { gate: "check-multiday-transition-cases.mjs", reason: "prints a one-line census (`multiday_transition_cases population=N covered=M ...`) and JSON on failure/--json rather than a `{gate, checks[]}` report, and is falsified by `gates/stardew/check-multiday-transition-cases.test.mjs` (untested DayStarted handlers, MethodBody()-only string pins, and untested IClockedGameState machines fail RED, behavioral multi-day tests pass, stale baseline entries fail, and empty C# trees exit blocked)" },
  {
    gate: "check-live-run-held-tool.mjs",
    reason:
      "prints its reading as one line (`examined 59 tool receipts · receipts 321 · snapshots 1426 · tools " +
      "axe,pickaxe,scythe · hands (T)Axe@0 · failed`) rather than a `{gate, checks[]}` report, and its population is a " +
      "FINISHED run directory the default conformance run does not have. Its falsifier is " +
      "`gates/data/check-live-run-held-tool.test.mjs` (`test:live-run-held-tool`): a run whose receipts name three " +
      "tools while every snapshot says one hand (red, naming both sides), the same run with a moving hand (green), one " +
      "tool category (green, so the gate cannot fail everything), too few receipts (unmeasured) and an unreadable run " +
      "(blocked) - the shape `multiplayer-loop-93c8a5dd` printed on 2026-12-06",
  },
  {
    gate: "check-live-run-game-thread-cost.mjs",
    reason:
      "reads a FINISHED run's own Mod trace - a directory the default conformance run does not have - and prints one line " +
      "(verdict, families, the top five) rather than a {gate, checks[]} report. Its falsifier is " +
      "gates/data/check-live-run-game-thread-cost.test.mjs (test:live-run-game-thread-cost): a 700 ms observe_request " +
      "dispatch is red (naming the family, its count, total, p90 and max), one slow dispatch alone is red because the " +
      "ceiling is per dispatch, a family inside both budgets is green, no trace is not_measured and an unparseable trace " +
      "is unreadable - the shape multiplayer-loop-cf5a22e4 printed",
  },
  {
    gate: "check-world-fact-consumption.mjs",
    reason:
      "reads the Mod's own fact-kind declarations and two named Host files rather than a run, and prints one line " +
      "(examined/consumed/unconsumed plus each unconsumed kind with its file and line) instead of a {gate, checks[]} report. " +
      "Its falsifier is gates/data/check-world-fact-consumption.test.mjs (test:world-fact-consumption): a kind the Mod " +
      "publishes and no Host file reads is red and named with both booleans, a kind that reaches fact-brief or event-pump " +
      "is green, and an unreadable kind expression is printed with its file and line instead of quietly leaving the " +
      "population - the shape measured on 2026-12-07, `consumed 4 · unconsumed 2`.",
  },
  {
    gate: "check-live-run-observe-bill.mjs",
    reason:
      "reads a FINISHED run's own artifacts - the Mod trace found through the SMAPI log directory its " +
      "`trace/mod-log-sources.json` names, and its `sessions/*.jsonl` - a directory the default conformance run does not have, " +
      "and prints one line (`examined N observe calls · total Xms · p90 Yms|not_measured · max Zms|not_measured · " +
      "observe-per-plan R`) rather than a " +
      "`{gate, checks[]}` report. Its falsifier is `gates/data/check-live-run-observe-bill.test.mjs` " +
      "(`test:live-run-observe-bill`): one 700 ms dispatch on the reuse path is red naming the frames it cost, the same 700 ms " +
      "labelled `full_fallback` passes the frame ceiling while the asker bill still names the refused body ask, 5,000 reuse-path " +
      "dispatches of 15 ms are red on the 60 s family total alone, a trace whose every dispatch was a census prints its p90 " +
      "and max as `not_measured` with `no_dispatch_on_the_reuse_path`, dispatches inside both ceilings are green, a trace with " +
      "no session record prints its cost while the ratio answers `not_measured`, a run root with neither is `not_measured` " +
      "twice over with two reasons, a trace another launch wrote is refused by name, an unparsable trace is `unreadable`, and " +
      "the ratio fails both as more looks than plans and as looks with no plan - the shape `multiplayer-loop-cf5a22e4` " +
      "printed: 2,103 observe dispatches, 151.9 s of main thread, and 33 observe calls the run's report never mentioned",
  },
  {
    gate: "check-stardew-catalog-references.mjs",
    reason:
      "reads our own C# source - every `HarmonyEngineTargetCatalog.<Name>` a call site names and every member the catalog files declare - so it declares a source-invariant with an expiry (delete it once CI compiles the Mod on a hosted runner) and prints one `examined …` line rather than a report. Its falsifier is `gates/stardew/check-stardew-catalog-references.test.mjs` (`test:stardew-catalog-references`): the table's rows and its resolvers both count as declarations, a declared name is not reported, an undeclared one is reported with its file and line, and the gate runs on this tree",
  },
  {
    gate: "check-stardew-verb-seams.mjs",
    reason:
      "reads the decompiled `Object.cs` (`ref/external/StardewValleyDecompiled/**`, a generated tree the default run does " +
      "not carry) and prints one `examined …` line rather than a `{gate, checks[]}` report. Its falsifier is " +
      "`gates/stardew/check-stardew-verb-seams.test.mjs` (`test:stardew-verb-seams`): a ruled id passes, an id the engine " +
      "dispatches with no ruling is named with its verb, an action outside the published surface is not a ruling, an empty " +
      "row is not a decision, one id branched on by both seams is one id, and the body cut by brace depth stops where the " +
      "braces close - the shape `59547c67` left behind: a crafted Cherry Bomb and no action that places one",
  },
  {
    gate: "check-live-run-speech-delivery.mjs",
    reason:
      "reads a FINISHED run's own console capture - a directory the default conformance run does not have - and prints " +
      "`<verdict> · examined N turn-delivery records · spoke S · lost L {reason:xN}` as a line rather than a `{gate, " +
      "checks[]}` report. Its falsifier is `gates/data/check-live-run-speech-delivery.test.mjs` " +
      "(`test:live-run-speech-delivery`): a turn that produced text and presented none is red naming " +
      "`speech_produced_and_never_presented` and `no_native_presenter` with the parts it took, a run that presented " +
      "every part is green, a run root with no log of any kind and a run whose logs carry no delivery line are " +
      "`not_measured` with two different reasons, an unparsable `driver-result.json` is `unreadable` rather than a " +
      "measurement, the console's copy of one capture is counted once, and a UTF-16LE console is decoded - the shape " +
      "`multiplayer-loop-7773bb92` printed: two turns, three parts, one right after she watered her last crop",
  },
  {
    gate: "check-live-run-tool-refusals.mjs",
    reason:
      "reads a FINISHED run's own `sessions/*.jsonl` - a directory the default conformance run does not have - and prints " +
      "`<verdict> · examined N rejected calls across M session file(s)` plus one line per finding and the Top 3 reason codes, " +
      "rather than a `{gate, checks[]}` report. It parses nothing itself: the reading is `summarizeHostToolFriction`, the same " +
      "parser the run summary and the offline miner use. Its falsifier is `gates/data/check-live-run-tool-refusals.test.mjs` " +
      "(`test:live-run-tool-refusals`): a plan settled `partial` with dropped steps is red (including drops published as " +
      "objects), a refusal outside the old seven-string list is red under its prefix family, a resource-budget refusal and an " +
      "`active_plan_in_flight` refusal are their own findings, a search answered `{actions: []}` is a zero-match query, a clean " +
      "run is green and still prints its thresholds and Top 3, and no session file is `not_measured` with a different reason " +
      "from a session with no assistant turn",
  },
  {
    gate: "check-live-run-stalled-execution.mjs",
    reason:
      "reads a FINISHED run's own trace/timeline.jsonl - a directory the default conformance run does not have - and " +
      "prints one line (the population, then each held execution by action, id, owner, duration and snapshot count, or " +
      "the execution the run ended holding) rather than a {gate, checks[]} report. Its falsifier is " +
      "gates/data/check-live-run-stalled-execution.test.mjs (test:live-run-stalled-execution): a last snapshot that still " +
      "names a move with no receipt after it is red, a hold longer than the ceiling is red with its duration, a later " +
      "receipt clears it, and a run with no snapshot is not_measured - the shape multiplayer-loop-2c047365 printed",
  },
  {
    gate: "check-live-run-tool-loop.mjs",
    reason:
      "prints its reading as lines (`streaks examined 2 · loop 5 · few 4`) for `--self-check` and a `{gate," +
      "checks[]}` report only for a finished run directory, which the default run does not have, so a green" +
      "conformance run would say nothing about the ceiling. Its falsifier is" +
      "`tools/check-live-run-tool-loop.test.mjs` (`test:live-run-tool-loop` together with" +
      "`live-run-litter-route.test.mjs`): a synthetic run root whose refusals repeat one code past the ceiling (red," +
      "naming the streak), a run diffing a committed baseline (red, naming the field), and the litter route read from" +
      "the surface's own `worldObjectTargets` family - the shape `multiplayer-loop-13221e7b` printed at 602 s" +
      "(`sweep_scythe answered twig with remove_placed_item`)",
  },
  {
    gate: "check-stardew-row-rendering.mjs",
    reason:
      "prints `stardew_row_rendering examined=38 rendered=38 findings=0` as a line rather than a `{gate, checks[]}`" +
      "report, so its falsifier has to be named: `gates/stardew/check-stardew-row-rendering.test.mjs` drives a" +
      "synthetic vocabulary whose renderer skips a published field" +
      "(`field_published_but_never_rendered:<family>.<field>`) and a synthetic schema whose `$defs` row declares a" +
      "multi-valued `kind` no renderer reads (`polymorphic_kind_not_rendered:<family>.<field>`), then reads the same" +
      "tree clean",
  },
  {
    gate: "check-observation-not-pinned.mjs",
    reason:
      "prints its census as lines (`observation consts examined N · row types examined M · engine facts examined K`)" +
      "and its verdict as a sentence, so it belongs here rather than in the self-report table. Its falsifier is" +
      "`gates/product/check-observation-not-pinned.test.mjs`, which pins a row into the static projection and reads" +
      "`observation_row_pinned` back before clearing it",
  },
  {
    gate: "check-paired-run-locale.mjs",
    reason:
      "its rule is about ONE finished run, so its default run has nothing to examine: it says `status: not_measured`" +
      " and exits 2, which is not a report a conformance run can read as a proof. That is carried by" +
      " `tools/check-paired-run-locale.test.mjs` (`test:paired-run-locale`), whose fixtures are a run root plus the two" +
      " SMAPI logs its clients wrote: the `paired-verify-26`/`-27` shape where the host loaded the save in English" +
      " beside a Chinese farmhand (red, naming `SMAPI-latest.txt`), the same tree with both clients agreeing (exit 0), a" +
      " run with no attributed log and a manifest carrying no `observedSaveSlot` (both `not_measured`, exit 2), and an" +
      " English log that loaded another run save (read, not attributed to this one)",
  },
  {
    gate: "check-companion-observability-parity.mjs",
    reason:
      "prints its reading as lines (`states examined N · carried M · in debt K · at the boundary B …`) rather than a " +
      "`{gate, checks[]}` report, so a green run says nothing about whether the parity it asserts can fail; that is " +
      "carried by gates/product/check-companion-observability-parity.test.mjs (`test:companion-observability-parity`), " +
      "which replays an empty record over the real tree (seven `parity_fact_undeclared`), a copied handbook with the " +
      "heading its boundary rows cite deleted (three `boundary_anchor_missing`), a debt row beside a boundary state " +
      "and a state that boundary drops with nothing carrying it, plus the debt row's own expiry and owner rules",
  },
  {
    gate: "check-action-coverage.mjs",
    reason:
      "a report, not a gate: it exits 0 unconditionally unless --fail-under <n> is passed, and no script, workflow or list in this repository passes one (`git grep -n fail-under` finds the flag only in its own header and its own argument parser), so nobody has defined what well-covered means and its default run has no threshold to fail against",
  },
  {
    gate: "check-action-argument-bound-parity.mjs",
    reason:
      "prints its reading as lines (`arguments examined N · declared-only D · hand-written-only H · disagreeing X · " +
      "agreed A · unreadable U`) rather than a `{gate, checks[]}` report, so a green run says nothing about whether the " +
      "parity it asserts can fail; that is carried by gates/stardew/check-action-argument-bound-parity.test.mjs " +
      "(`test:action-argument-bound-parity`), whose three `red-proof:` cases are the three finding codes - the tree the " +
      "fix replaced (`8264f967^`) names every unreadable member and exits 1, `WARP_SOURCE_COORDINATE_SCHEMA` swapped back " +
      "to `TILE_COORDINATE_SCHEMA` is the round99 `declared=-1..1000:written=0..1000` disagreement, a `maximum` deleted " +
      "from the declaration is the second authority with nothing to disagree against, and a reading that lost one of " +
      "its two sides is blocked rather than a pass over the other one",
  },
  {
    gate: "check-action-surface-artifact.mjs",
    reason:
      "prints its reading as one `{schema, status, actions, executable, readOnly}` line rather than a `{gate, checks[]}` " +
      "report, so a green run says nothing about whether the artifact it reads can be refused; that is carried by the " +
      "package's own reader, which this gate only schedules - measured 2026-11-25: `49104c70`'s 120,907-byte " +
      "`action-surface.v1.json` handed to `runActionSurfaceCheck` refuses with `stardew_action_surface_bounds` and the " +
      "gate exits 1, and so does THIS artifact with one argument `description` inflated to the 595 characters " +
      "`exit_mine.expectedTargetId` published (`travel.x`), which is the defect the gate exists for. The " +
      "producer-side falsifier is `integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/" +
      "ArgumentDescriptionFitsTheWireBoundTests.cs` (`test:stardew:core`), whose " +
      "`ASentenceOneCharacterOverTheBoundIsRefusedNamingTheActionTheArgumentAndBothNumbers` hands " +
      "`ValidateArgumentDescriptions` a 513-character sentence (512 + 1) and requires the refusal to name the action, " +
      "the argument, both numbers and `invalid_hello_ack` - one over-bound sentence refuses the whole `hello_ack` list",
  },
  {
    gate: "check-ci-coverage.mjs",
    reason:
      "compares two inventories (gate scripts vs workflow invocation). Its falsifier exists - " +
      "gates/meta/check-ci-coverage.test.mjs, 21 cases that drive real subprocess gates in a temporary workspace and " +
      "carry four red-proof markers - so the earlier 'needs synthetic inventories, real work not done yet' reason " +
      "had stopped being true and was replaced by this one rather than kept as a comfortable excuse",
  },
  {
    gate: "check-head-self-contained.mjs",
    reason:
      "reads the commit's own module graph (`git ls-tree HEAD` + `git cat-file --batch`, not the index); its " +
      "falsifier is tools/check-head-self-contained.test.mjs, which builds six throwaway `git init` repositories " +
      "and plants a staged-but-uncommitted module, a never-written target and a gitignored build output, and the " +
      "gate's own red-proof marker names them",
  },
  {
    gate: "check-child-output-parsing.mjs",
    reason:
      "finds hand-parsed child-process output by following the value from the subprocess call to the split; its " +
      "falsifier is tools/check-child-output-parsing.test.mjs, which hands the real 2026-11-05 capture to the old " +
      "reader (0 lines) and to the shared one (6 lines) and plants a tainted split",
  },
  {
    gate: "check-derived-population.mjs",
    reason:
      "reads test files as syntax trees so a literal population assertion (`list.length === 15`) is found in code " +
      "and not in prose, and judges the counted value's PROVENANCE - a recorder the test declared, a string's " +
      "characters, or a module-level list of its own all pass, while an import, a product function over product input " +
      "and a table this file declares stay findings; its falsifier is tools/check-derived-population.test.mjs, whose " +
      "injections include the member-diff format that replaces a bare pair of counts, the three set-aside shapes, the " +
      "ratchet's new/stale/grown verdicts, and a file the grammar cannot read",
  },
  {
    gate: "check-vendor-build-artifacts.mjs",
    reason:
      "reads the workspace's `file:` dependencies and the `exports` their packages declare, then asks whether every " +
      "promised file exists; its falsifier is tools/check-vendor-build-artifacts.test.mjs, which builds throwaway " +
      "workspace trees with a built subpath missing, an `exports` written as a bare string (the shape that made the " +
      "gate read a string's characters as fifteen files), an export escaping its own package, no `exports` at all, " +
      "and no `file:` dependency to examine",
  },
  {
    gate: "check-vendored-bundle-leaks.mjs",
    reason:
      "reads a built bundle for the build machine's own paths (`bun build` inlined `E:\\\\projects\\\\…` into " +
      "`__dirname`/`__filename` for its CommonJS dependencies); its falsifier is " +
      "tools/check-vendored-bundle-leaks.test.mjs, whose case 'a build-machine path written with doubled " +
      "separators is blocking' hands it the exact line that build produced and requires " +
      "`result.blocking.length === 1`, with the sibling cases proving a regex literal, a template hole and a " +
      "path outside the repository are NOT reported so the matcher is not simply matching slashes",
  },
  {
    gate: "check-workflow-expressions.mjs",
    reason:
      "reads every workflow's `${{ }}` expressions against the contexts GitHub allows in that position; its " +
      "falsifier is gates/meta/check-workflow-expressions.test.mjs, whose case 'a key re-exporting itself through " +
      "the env context is blocking, because it can only be empty' plants the always-empty shape and requires " +
      "it to be reported, alongside a clean workflow that must report nothing - so neither the blocking nor " +
      "the silent branch is untested",
  },
  {
    gate: "check-ci-dead-conditions.mjs",
    reason:
      "reads every workflow's `if:` expressions against every writer of the variables they name; its falsifier is " +
      "gates/meta/check-ci-dead-conditions.test.mjs, which plants a `if: env.NEVER_SET != ''` in a throwaway workflow and " +
      "then proves the five sanctioned writer shapes silence it",
  },
  { gate: "check-chat-conversational-quality-gate.mjs", reason: "requires --transcript/--db run input" },
  {
    gate: "check-class-name-declarations.mjs",
    reason:
      "static source gate over dialogue-web's own tsx and css, read through the workspace's TypeScript compiler; " +
      "its falsifier is tools/check-class-name-declarations.test.mjs, which plants an undeclared className, an " +
      "unreadable expression, an unearned exemption and the real pre-fix commit, and the gate's own red-proof " +
      "markers name both",
  },
  {
    gate: "check-action-surface-parity.mjs",
    reason:
      "static source gate: the catalog crossed with the six argument surfaces that must carry each action, plus the " +
      "Host's own action tables (adapters, tool names, descriptor-derived, expression-only) crossed with the same " +
      "catalog - each read from its own declaration, no install, no build, no run. Its default run prints the " +
      "population line and one line per finding rather than a JSON report, so this suite reads its own falsifier " +
      "instead: tools/check-action-surface-parity.test.mjs replays two real commits (pre-0d4ce1b2 and pre-8c53105e) " +
      "out of this repository into a copy under the OS temp directory, and injects a dropped argument, a dropped wire " +
      "key, a dropped Mod arm, an extra grammar skip, an unenumerable `toArgs`, an empty tree, and a Host-published " +
      "action id the Mod never declared in each of the three tables that names one",
  },
  {
    gate: "check-action-surface-artifact.mjs",
    reason:
      "delegates to the Mod package's own `runActionSurfaceCheck`, so its default run prints that reader's verdict " +
      "(`{schema, catalogRevision, status, artifact, actions, ...}`) rather than a `{gate, checks[]}` report; its " +
      "falsifier is gates/stardew/check-action-surface-artifact.test.mjs, which copies the reader and the artifact into " +
      "the OS temp directory and injects the 595-character `exit_mine.expectedTargetId` description that refused " +
      "the whole hello_ack list on 2026-11-25 (`stardew_action_surface_artifact_refused: stardew_action_surface_bounds`, " +
      "exit 1) while the unmodified copy prints `actions examined 106` and exits 0",
  },
  {
    gate: "check-live-run-isolation.mjs",
    reason:
      "builds lanes from %LOCALAPPDATA%/GameBuddy/stardew-profiles/native-local-stable and the Steam install; on a checkout it exits 1 before printing a report, which is why it is not a gate whose default run self-verifies",
  },
  { gate: "check-commit-staging.mjs", reason: "reads the git index; no offline rule set" },
  {
    gate: "check-csharp-compile.mjs",
    reason:
      "builds every tracked csproj, so its default run is 29 dotnet builds rather than a rule list to print; the falsifier in check-csharp-compile.test.mjs runs the gate's own entry over a scratch repository whose one project has a type error and requires it to name that project",
  },
  { gate: "check-crab-pot-output-fixture-contract.mjs", reason: "requires --contract input" },
  { gate: "check-dependency-risk.mjs", reason: "static report; falsifier in check-dependency-risk.test.mjs" },
  {
    gate: "check-dependency-audit.mjs",
    reason: "judges a live `pnpm audit` against the assessment file; falsifier in check-dependency-audit.test.mjs",
  },
  { gate: "check-diff.mjs", reason: "runs git diff --check; no offline rule set" },
  {
    gate: "check-draft-declaration-coverage.mjs",
    reason:
      "drives the mounted zone in Chromium (`dialogue-web` test:mounted), so its default run needs an installed " +
      "browser and the dev-server port rather than an offline rule set; its falsifier is the journey it runs - " +
      "dialogue-web/tests/draft-declaration-coverage.spec.ts - which the gate's own `red-proof:` marker names, " +
      "together with the declaration whose removal was seen to turn it red",
  },
  { gate: "check-dist-runtime-exports.mjs", reason: "reads the built dist; no offline rule set" },
  { gate: "check-duplicated-authority.mjs", reason: "static source gate; no offline rule set" },
  {
    gate: "check-catalog-fact-ownership.mjs",
    reason:
      "static source gate; its falsifier suite (tools/lib/catalog-fact-ownership.test.mjs) drives a wrong price and " +
      "a renamed owner through a synthetic tree, and its own red-proof marker names both",
  },
  { gate: "check-error-identity-classification.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-failure-reason-codes.mjs", reason: "static source gate; falsifier in its test" },
  {
    gate: "check-parser-agreement.mjs",
    reason:
      "static source gate; its falsifier suite (tools/lib/parser-agreement.test.mjs) rebuilds one reader's pattern on a " +
      "copy of the file and requires the disagreement to be named, and the gate's own red-proof marker names the token",
  },
  { gate: "check-gameplay-capability-catalog.mjs", reason: "static catalog gate; falsifier in its test" },
  {
    gate: "check-harness-conformance.mjs",
    reason: "this suite's CLI; falsifiers in tools/lib/harness-conformance.test.mjs",
  },
  {
    gate: "check-head-build.mjs",
    reason:
      "builds the commit in both languages inside a throwaway `git worktree` - `tsc` over `host/tsconfig.json` and the " +
      "Mod build the live-run kit's build phase runs - so its default run is two compiles rather than a rule list; its " +
      "falsifier is gates/arch/check-head-build.test.mjs, which drives both layers, the not-measured word and the " +
      "worktree cleanup through the gate's own code on real `git init` repositories",
  },
  {
    gate: "check-release-live-evidence.mjs",
    reason:
      "reads the committed evidence under tools/fixtures/live-evidence and asks git whether each pin is an ancestor of HEAD; its falsifier is tools/check-release-live-evidence.test.mjs, which plants a side-branch pin, a pin git has never seen, a capture date 60 days before and 60 days after the pin, an empty declaration, a failed verdict that a reading contradicts, a file copied from the other surface and a duplicated reading id in throwaway `git init` repositories, and the gate's own red-proof markers name them",
  },
  {
    gate: "check-release-generation-self-contained.mjs",
    reason:
      "reads the published generation's own inventory and the current production-artifact.config.json, so its " +
      "default run needs `host/dist` - absent in CI, where it reports `not_measured` and exits 0 rather than " +
      "passing; its falsifier is gates/product/check-release-generation-self-contained.test.mjs, which plants a module " +
      "the source declares and the generation lacks, a module deleted from the generation, a computed dynamic " +
      "argument and an anchored path composition, and the gate's own red-proof markers name them",
  },
  { gate: "check-host-diagnostic-output.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-host-game-physical-seam.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-host-production-import-boundary.mjs", reason: "full source scan; falsifier in its test" },
  { gate: "check-host-windows-test-preflight.mjs", reason: "reads the Windows environment; falsifier in its test" },
  { gate: "check-live-run-verdict-guards.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-production-pack-load.mjs", reason: "loads the built production pack; falsifier in its test" },
  { gate: "check-publint.mjs", reason: "runs publint against the vendor baseline" },
  { gate: "check-scope-references.mjs", reason: "static source gate; falsifier in its test" },
  {
    gate: "check-model-tool-text-efficiency.mjs",
    reason:
      "static AST gate over tool bounds, row boilerplate, and description budgets; falsifier in check-model-tool-text-efficiency.test.mjs",
  },
  {
    gate: "check-observation-selection-parity.mjs",
    reason:
      "static AST parity gate over game-world-vocabulary row renderers; falsifier in check-observation-selection-parity.test.mjs",
  },
  {
    gate: "check-observation-signal-value.mjs",
    reason:
      "static schema + AST gate enforcing spatial signal value, concrete entity displayName preservation, and bounded empty summaries; falsifier in check-observation-signal-value.test.mjs",
  },
  {
    gate: "check-observation-entity-fragmentation.mjs",
    reason:
      "static schema fragmentation gate detecting single game entities split across multiple action-affordance families; falsifier in check-observation-entity-fragmentation.test.mjs",
  },
  {
    gate: "check-input-writer-authority.mjs",
    reason:
      "static AST owner gate for runtime prompt writers per design/input-authority.md; falsifier in check-input-writer-authority.test.mjs",
  },
  { gate: "check-speech-delivery-integrity.mjs", reason: "static AST delivery gate; falsifier in its test" },
  {
    gate: "check-prompt-input-duplication.mjs",
    reason: "static preset and worldbook clause duplication gate; falsifier in check-prompt-input-duplication.test.mjs",
  },
  {
    gate: "check-spec-reachability.mjs",
    reason:
      "static wiring gate; its falsifier (gates/meta/check-spec-reachability.test.mjs) drives a synthetic checkout through a\n" +
      "       suite no reachable command names, a spec the config's testIgnore excludes, a deleted mounted step and a missing\n" +
      "       config, and requires each to be named",
  },
  {
    gate: "check-surface-journeys.mjs",
    reason:
      "static source gate over the panel union and the specs; its falsifier\n" +
      "       (tools/check-surface-journeys.test.mjs) adds a surface no journey asserts on, a journey that only clicks its\n" +
      "       control, a panel the shell never renders, and a test id two surfaces render alike",
  },
  {
    gate: "check-assertion-substance.mjs",
    reason:
      "static source gate over the specs; its falsifier (tools/check-assertion-substance.test.mjs)\n" +
      "       injects a journey whose only assertion is `toBeVisible()`, one with none at all, and the\n" +
      "       `toHaveCount(1)` shape the defect is named after, and requires each to be named",
  },
  {
    gate: "check-stub-subject-collision.mjs",
    reason:
      "a report, not a gate: it lists heuristic title-against-stub collisions and always exits 0 by design.\n" +
      "       Its falsifier (tools/check-stub-subject-collision.test.mjs) drives a synthetic tree through a title that names\n" +
      "       the resource it stubs and its control, a route stubbed by an imported helper, a route named by a constant, an\n" +
      "       unresolvable route name and a probe-mounted spec, and asserts the report exits 0 with a collision on it",
  },
  {
    gate: "check-spec-waiver-comments.mjs",
    reason:
      "prints a population line (`spec_waiver files=… examined=… held=… findings=…`) and its findings, not a\n" +
      "       `checks[]` report, so it is declared here rather than read by checkGateFalsifiers; its falsifier is\n" +
      "       tools/check-spec-waiver-comments.test.mjs, which replays the four real 2026-11-14 spec comments as they\n" +
      "       stood before the commits that deleted them - each is `waiver_undocumented` at the line that held it - and\n" +
      "       injects a declaration whose product literal is gone (`waiver_expired`), one whose file is gone\n" +
      "       (`waiver_expiry_unmeasurable`) and one with no expiry clause (`waiver_without_expiry`)",
  },
  { gate: "check-stardew-action-promotion.mjs", reason: "static table gate; falsifier in its test" },
  {
    gate: "check-engine-affordance-census.mjs",
    reason:
      "reads the gitignored decompiled tree, so its default run on a checkout is `blocked: " +
      "engine_affordance_tree_unavailable` (exit 2) rather than a report; where the tree exists it prints the census " +
      "line, the per-marker breakdown, the population reading and the owner-type groups, and its falsifier " +
      "(tools/check-engine-affordance-census.test.mjs) drives throwaway trees through a planted affordance, an empty " +
      "population, a stale baseline and a refused regrow, then reads the three knowns off the exact tree",
  },
  {
    gate: "check-stardew-promotion-parity.mjs",
    reason:
      "compares the catalog, the published gate table, the experimental runner map and the fixture scenario; its " +
      "falsifier (tools/check-stardew-promotion-parity.test.mjs) injects each half-write into the real sources - a " +
      "deleted gate row, a runner left in the experimental map, a scenario the Mod does not declare, an unstated " +
      "catalog default - and reads the exact promotion_places_disagree line, so the default run prints population " +
      "counts rather than a self-verification report",
  },
  { gate: "check-stardew-companion-production-admission.mjs", reason: "requires a production-admission artifact" },
  { gate: "check-stardew-dialogue-autonomy.mjs", reason: "requires a ladder-result json or a result json under --stream" },
  {
    gate: "check-stardew-discovery-collection-coverage.mjs",
    reason:
      "static source gate over the Mod tree; its falsifier (tools/check-stardew-discovery-collection-coverage.test.mjs) " +
      "asserts the gate's own REPORT - findings[].code/collection and rows[], the same judgements the CLI prints - on a " +
      "discovery that reads the wrong collection, one that names its collection only in a comment, a delegation claim " +
      "with no call behind it, a scan that found nothing and a ratchet entry that outlived its fix, with the real Mod " +
      "tree beside them as the accepting sample; two of its cases read collectionsRead/parseDiscoveries directly rather " +
      "than the report; the gate's own red-proof marker names the injected deletion",
  },
  {
    gate: "check-stardew-execution-receipt-field-parity.mjs",
    reason: "static field-parity gate; falsifier in its test",
  },
  { gate: "check-stardew-fixture-scenario-wiring.mjs", reason: "static wiring gate; falsifier in its test" },
  { gate: "check-stardew-gameplay-completeness.mjs", reason: "requires --report input" },
  { gate: "check-stardew-loop-closure.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-stardew-native-mechanism-review-register.mjs", reason: "requires a mechanism report and register" },
  { gate: "check-stardew-native-multiplayer-sensitivity.mjs", reason: "requires --register/--source-root inputs" },
  {
    gate: "check-stardew-native-normal-player-ingress-register.mjs",
    reason: "requires a register and mechanism report",
  },
  { gate: "check-stardew-native-pathfinder-source.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-stardew-native-router-exit-classifier.mjs", reason: "requires an inventory and classifier input" },
  { gate: "check-stardew-native-source-closure.mjs", reason: "requires a certificate and decompile root" },
  { gate: "check-stardew-native-transition-ledger.mjs", reason: "requires a ledger and source root" },
  {
    gate: "check-stardew-observation-consumers.mjs",
    reason:
      "static source gate; its falsifier is tools/check-stardew-observation-consumers.test.mjs, which plants a " +
      "target-bearing action no channel answers, removes a look_up subject's case, widens a HUD line, and plants a stale, " +
      "a duplicated and an unreasoned baseline entry",
  },
  { gate: "check-stardew-receipt-attribution.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-stardew-snapshot-family-bounds.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-lifecycle-budget-chain.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-stardew-tool-family-stamina-evidence.mjs", reason: "static source gate; falsifier in its test" },
  { gate: "check-stardew-wia-agent-loop.mjs", reason: "requires a ladder-result json" },
  { gate: "check-tavern-release-prerequisites.mjs", reason: "reads the live environment; no offline rule set" },
  { gate: "check-test-store-teardown.mjs", reason: "static source gate; falsifier in its test" },
  {
    gate: "check-unreported-catch.mjs",
    reason:
      "static source gate over dialogue-web's catch clauses, read through the workspace's TypeScript compiler; " +
      "its falsifier is tools/check-unreported-catch.test.mjs, which plants a re-read-only catch, a log-only " +
      "catch, an undefined answer and the real pre-fix commit, and the gate's own red-proof markers name both",
  },
  { gate: "check-text-hygiene.mjs", reason: "scans the tree; falsifier in its test" },
  // Added 2026-10-23/24. Each one's falsifier lives in the matching test file, which
  // the suite runs; this entry exists so the conformance gate sees them at all.
  { gate: "check-silent-failure.mjs", reason: "static source scan; falsifiers in tools/lib/silent-failure.test.mjs" },
  {
    gate: "check-perf-budget.mjs",
    reason:
      "re-measures budgets and, under `--scaling`, the bench suite as size pairs in child processes, which needs a " +
      "built `host/dist-test`; its falsifier is gates/data/check-perf-budget.test.mjs, which drives the band decider " +
      "over every rejected reading shape and measures a linear closure against an injected quadratic one on the same " +
      "axis",
  },
  { gate: "check-refusal-informativeness.mjs", reason: "static source scan; falsifier in its test" },
  { gate: "check-stardew-mod-folder-name.mjs", reason: "static three-file scan; falsifier in its test" },
  { gate: "check-stardew-task-action-coverage.mjs", reason: "static artifact scan; falsifier in its test" },
  {
    gate: "check-stardew-execution-terminal-uniqueness.mjs",
    reason:
      "reads a caller-supplied run reading rather than the tree, so its falsifier supplies the run: " +
      "tools/check-stardew-execution-terminal-uniqueness.test.mjs builds one artifact per defect - one request answered " +
      "twice (duplicate_answer), the same terminal reaching the fact listeners twice (duplicate_fact, the measured " +
      "2026-11-09 double), a legitimate replayed answer that must stay clean, a fact-stream artifact that records no " +
      "answer channel, and a zero-frame artifact that must read blocked instead of green",
  },
  {
    gate: "check-prelive-gate-registry.mjs",
    reason:
      "the register itself; its falsifier is gates/meta/check-prelive-gate-registry.test.mjs, which plants a forgotten gate, a " +
      "stale exemption, a dangling runsIn and a wired-but-absent gate and asserts each is named by file, and which " +
      "also builds a throwaway repository whose worktree package.json has lost a script its commit declares, so a " +
      "script only HEAD has is not reported as unknown (measured 2026-11-09: exempt_runs_in_unknown_script on a gate " +
      "that runs), and which asserts a missing runsIn is the named finding exempt_runs_in_missing and exit 1 rather " +
      "than a TypeError from the elsewhere assertion",
  },
  {
    gate: "check-action-deadline-agreement.mjs",
    reason:
      "its falsifier is tools/check-action-deadline-agreement.test.mjs, which drives the gate's own derivation over a " +
      "synthetic surface and the producer's export: a runner writing 120 s against a 60 s window is red and names both " +
      "numbers (the measured 2026-11-10 `fish_here` refusal), a runner that names no window agrees by construction, a " +
      "longer LOCAL wait is not a wider request, an action with no gate runner is counted, an empty population and an " +
      "unreadable export are blocked rather than green, a runner file that cannot be read is blocked and named, and an " +
      "action the export never names is blocked instead of silently agreed",
  },
  {
    gate: "check-stardew-observation-gap.mjs",
    reason:
      "drives three analyzer CLIs over the decompiled tree; its falsifier is " +
      "tools/check-stardew-observation-gap.test.mjs, which forces the skip, the failing step, a chain that exits 0 " +
      "without the observation summary, and asserts the --fail-on-ungranted arming itself",
  },
  {
    gate: "check-stardew-instance-property-coverage.mjs",
    reason:
      "its falsifier is tools/check-stardew-observation-gap.test.mjs too, which drives the verdict's own judges against " +
      "the real protocol/bridge-v1.schema.json and the real Mod sources: a published verdict that holds passes the wire, " +
      "the Mod record and the builder; the same-spelling coincidence (`cropTargets.isRaised` is filled from the crop DATA, " +
      "so `Crop.raisedSeeds` has no witness) is red naming what the builder does pass; a field the row does not carry is " +
      "red with the row's fields named; a field on another entity's row is red; an absence expires when a row carries the " +
      "field or the engine stops declaring the property; a `not_measured` verdict names an instance case, from run data " +
      "(`the Furniture at (6,6)`) or from the engine's closed values; and a zero population is blocked rather than green. " +
      "Its default run prints the population line, one line per finding and a `{gate, population, checks[]}` report",
  },
  {
    gate: "check-stardew-crop-row-derivation.mjs",
    reason:
      "its falsifier is tools/check-stardew-crop-row-derivation.test.mjs, which drives the checker's own overrides against" +
      " the real sources: a shared field removed from the Mod's crop row is named (`not_reachable:isRaised`), a Host layer" +
      " naming a field the Mod does not publish is red, a schema that forgot a published field is red, a map-only" +
      " passability answer is named, an exemption that has been overtaken is red, and a worker population of zero is" +
      " blocked rather than green",
  },
  {
    gate: "check-stardew-discovery-exclusions.mjs",
    reason:
      "its falsifier is tools/check-stardew-discovery-exclusions.test.mjs, which drives the gate's own measure() with a" +
      " synthetic population: an unexplained state filter is named with the member it filtered on, a filed filter is" +
      " named with its disposition instead of being silent, a filed state that now has a token is red, a stale entry is" +
      " red, and zero population is exit 2",
  },
  {
    gate: "check-persona-prose.mjs",
    reason:
      "its falsifier is tools/check-persona-prose.test.mjs, which drives the gate's own binary over real `git init` " +
      "repositories: a commit that rewrites `data.system_prompt` 20 -> 8 characters with no marker is red and names " +
      "that field, the same commit with `[persona]` and a PERSONA-REVISION.md line is green, marker-alone and " +
      "record-alone are each red naming only the half that is missing, a sampler-only change prints a measured zero, " +
      "the working-tree rewrite and the staged rewrite are each caught by their own mode, and a repository with no " +
      "presets, a document that is not JSON and a range of no commits are blocked (exit 2) rather than green. It " +
      "prints a population line and findings, not a `checks[]` report, so it is declared here rather than read by " +
      "checkGateFalsifiers",
  },
  {
    gate: "check-local-ci-parity.mjs",
    reason:
      "compares `tools/prelive.mjs`'s own member declarations against `.github/workflows/*.yml`: which ladder members a " +
      "step covers (by file, by a root script, by a sub-package step, by a package's suite) and which CI members the " +
      "ladder does not run. Its falsifier is tools/check-local-ci-parity.test.mjs, whose 16 cases drive the gate over a " +
      "temporary copy of the two documents: a ladder member no step covers is `ladder_member_uncovered` with its " +
      "position and id, a gate file with no `package.json` name stays a named member, a declared row a new step has " +
      "overtaken is `parity_exemption_redundant`, a row for a member the ladder no longer runs is " +
      "`parity_exemption_stale`, and a ladder that resolves no member or a workflow read that covers no file is blocked " +
      "rather than clean. Its default run prints `local_ci_parity: ... examined=49`, not a `{gate, checks[]}` report, " +
      "so it is declared here rather than read by checkGateFalsifiers",
  },
  {
    gate: "check-viewport-population.mjs",
    reason:
      "reads every spec under dialogue-web/tests and asks which viewport sizes each measurement site evaluates against " +
      "the cells `viewport-policy` declares, so a spec that spells 1440x900 by hand and a cell that no site evaluates " +
      "are each named; its default run prints one line per site (`cells=... — unresolved: ...`, `— matrix`) and no " +
      "`{gate, checks[]}` report. Its falsifier is tools/check-viewport-population.test.mjs, which drives the gate " +
      "itself over synthetic trees: a hand-spelled size set, a ninth `VIEWPORT_SIZES` cell nobody measures, a project " +
      "`use` with no `viewport` and one with a literal in its place, an exemption whose cell set no site evaluates, and " +
      "a tests root holding no spec at all blocked rather than green",
  },
  // The sixteen audits half B began scanning on 2026-11-13, when `tools/lib/gate-population.mjs`'s gate-file rule became
  // `(check|audit)-*.mjs` - the rule `gates/meta/check-prelive-gate-registry.mjs` already used, so 17 `tools/audit-*.mjs`
  // gates that were in nobody's census became members of this one. Each prints what it found as lines, not as a
  // `{gate, checks[]}` report this suite can read, so each is declared with the same reason rather than run; the
  // falsifier is the `red-proof:` marker in the gate's own file, which `gates/meta/audit-gate-red-proofs.mjs` reads and
  // reports as proven. `tools/audit-stardew-receipt-transition-fields.mjs` is the exception and lives in
  // `GATES_WITH_FALSIFIER` instead: its default run prints `{gate, population: 443, status}`.
  {
    gate: "check-rederivation-parity.mjs",
    reason:
      "static gate over a declared registry and the C#/TS it points at: no install, no build, no run. Its default run " +
      "prints the population line, one line per finding and the verdict, rather than the `{gate, checks[]}` report this " +
      "suite parses, so its falsifier is tools/check-rederivation-parity.test.mjs (run by test:rederivation-parity, in " +
      "the derived corpus): the footprint entry's `parityTest` deleted names " +
      "`rederivation_without_parity:Tool.tilesAffected:host/src/games/stardew/tools/body-program-packing.ts`, a parity test whose CALL is " +
      "renamed while the prose keeps the member name is still red, a product file cannot be its own parity test, and the " +
      "pre-fix reader replayed from e882b765 is named at `integrations/stardew/FishingCatchableQuery.cs:190` while the " +
      "same file with a per-row argument is clean. The gate is red at HEAD on three declared entries with no parity " +
      "test; the `red-proof:` markers in its own file are what this suite audits it by",
  },
  // The nine gates nothing classified when the meta domain moved (measured 2026-11-15, at `819c44e7`): the census
  // printed `unlisted 9` and this suite's own `census.unlisted` assertion was red, so "a gate in neither table" was a
  // fact the ledger published without anyone owning it. Each was RUN before it was written down here, and each prints
  // its reading as lines - or as a `{gate, status, examined}` summary with no per-rule `checks[]` - so this suite can
  // read no verdict off it. Two of them are the `meta` gates the move filed in `gates/meta/`.
  {
    gate: "check-assertion-hooks.mjs",
    reason:
      "prints `hooks examined N · test files N · findings N` and one line per finding, not a `{gate, checks[]}` report; " +
      "its falsifier is tools/check-assertion-hooks.test.mjs, which drives throwaway directories through a hook that " +
      "imports, a dynamic import, one that awaits without saying so, one taking two parameters or none, one answering a " +
      "non-list, one throwing on a world it cannot know, a second exported function, a hook with no declared clause, and a " +
      "directory with no hook in it (blocked, never green)",
  },
  {
    gate: "check-baseline-paths.mjs",
    reason:
      "prints `baselines examined 25 · path references 366 · dangling 0`, so the reading is a census and not a report; " +
      "its falsifier is tools/check-baseline-paths.test.mjs: the commit that retired the runners replayed from its own " +
      "index, a fabricated path in a baseline named as exactly one finding, a file on disk git does not track, and a root " +
      "with no baseline or an unparseable one blocked rather than green",
  },
  {
    gate: "check-native-local-runner-scaffold.mjs",
    reason:
      "prints `runners examined 122 · on the template 12 · hand-written 110 · baselined 110`, so the reading is a census; " +
      "its falsifier is tools/check-native-local-runner-scaffold.test.mjs: the pre-migration sweep-scythe runner replayed, " +
      "a runner that imports the template and still starts its own process, a definition the import never provides, a " +
      "deleted runner that must leave the baseline, an entry with no reason, two entries for one runner, and an empty " +
      "population blocked rather than green",
  },
  {
    gate: "check-stardew-lifecycle-pins.mjs",
    reason:
      "prints a `{gate, status, examined, pins, declared, unrecorded}` summary but no per-rule `checks[]`, so a `passed` " +
      "in it names no rule this suite can read; its falsifier is tools/check-stardew-lifecycle-pins.test.mjs: a literal " +
      "pin of one action's rung, the deriving form that pin becomes, a pin three lines above a declaration, an unreasoned " +
      "declaration, a pin the reader cannot attribute, the ratchet in both directions, a baseline keyed by content so a " +
      "pin moved down a file is the same pin, and a run over no test file blocked rather than green",
  },
  {
    gate: "check-stardew-live-runner-coverage.mjs",
    reason:
      "prints `actions examined 103 · with a live gate 101 · runner 92 · contract 9 · without 2 · read-only excluded 3` " +
      "and the two uncovered actions by name, so its verdict is lines and not a `{gate, checks[]}` report; its falsifier " +
      "is tools/check-stardew-live-runner-coverage.test.mjs: a catalog action with no route, an action deleted from the " +
      "resolver's tables, a resolved runner the index does not carry, the pre-fcc2c1b7 sweep_scythe reading replayed " +
      "from history, an unreadable catalog and a shrunken population blocked",
  },
  {
    gate: "check-stardew-shop-purchase-pays-for-goods.mjs",
    reason:
      "prints `purchases examined 5 · spent without goods 0 · judged 5 · unjudged 0` and one line per loss; its " +
      "falsifier is tools/check-stardew-shop-purchase-pays-for-goods.test.mjs: the loss named with its purse and " +
      "scenario, a tool upgrade whose goods are the farmer's field, a `tool_upgraded` the Mod does not spell, a purchase " +
      "that paid nothing, a receipt that states no purse (unjudged and printed, never silently passed), a renamed money " +
      "field as a hole in the population, and an absent corpus blocked",
  },
  {
    gate: "check-viewport-population.mjs",
    reason:
      "prints `{gate, status, examined, examinedFiles, findings[]}` with no per-rule `checks[]`, and a line per spec cell " +
      "it read; its falsifier is tools/check-viewport-population.test.mjs: a spec spelling a partial list of the declared " +
      "sizes, a newly declared cell that a hand-written spec owes, a config leaving the inherited cell to the device, an " +
      "exemption that matches no site, and a reading over no spec blocked rather than passed",
  },
  {
    gate: "check-gate-premises.mjs",
    reason:
      "prints `gate_premises: gates examined N · inputs checked N · missing N` and one line per finding, so its reading " +
      "is lines; its falsifier is gates/meta/check-gate-premises.test.mjs: the deletion commit's own gate text " +
      "replayed from git (both gates named), a declared path that is not on disk, a gate that declares no input, a gate " +
      "that is gone, a glob matching nothing, and an empty registry blocked",
  },
  {
    gate: "check-red-proof-markers.mjs",
    reason:
      "prints `red_proof_markers: examined 121 file(s) · corrupted 0 marker line(s) …` and one line per offending marker, " +
      "so its reading is a census; its falsifier is gates/meta/check-red-proof-markers.test.mjs: a marker position " +
      "reported where a multiplication is not, the population as every file carrying either glyph, a baseline entry that " +
      "excuses its own line, a repaired entry that is stale, the same tree read from its commit still firing, and a tree " +
      "holding neither glyph blocked rather than passed",
  },
  // Added 2026-11-16. Both print their reading as lines - a census, a list and a verdict - rather than the
  // `{gate, checks[]}` report this suite parses, so neither can be run here; each names its own falsifier instead of
  // sharing one reason, because the reason is the only thing that says what the gate catches.
  {
    gate: "check-body-owner-hold-bounds.mjs",
    reason:
      "prints `a_body_can_be_held_with_no_way_out: owners examined N · bounded B · stop-ended S · silent X` and one line " +
      "per owner, so its reading is lines and not a `{gate, checks[]}` report; its falsifier is " +
      "tools/check-body-owner-hold-bounds.test.mjs: a new hold kind with no declared end is named, a bound naming a token " +
      "the Mod no longer declares is unsupported and named with the token it lost, a stop claimed for an owner whose own " +
      "row publishes `CancelSafe: false` fails, a declaration left behind by a removed owner expires, and a tree that " +
      "declares no hold kind is blocked rather than passed over nothing",
  },
  {
    gate: "check-refusal-action-names.mjs",
    reason:
      "prints `refusal action names: N files · codes examined M · name an action A · exists E · missing K · unmeasured U` " +
      "and one line per refusal, so its reading is lines and not a `{gate, checks[]}` report; its falsifier is " +
      "tools/check-refusal-action-names.test.mjs: the pre-fix blobs of 9c539da8 are red and both missing names resolve to " +
      "the one action the catalog renamed (`advance_day` where the catalog says `sleep`), a hold kind spelled like an " +
      "action reds the gate by name, an advice field naming a non-action reds it, the hold-kind vocabulary is read from " +
      "the Mod's own `BodyOwnedBy*` declarations rather than a list in the test, and a scope that cannot be measured " +
      "exits 2 instead of passing over nothing",
  },
  {
    gate: "audit-stardew-clearing-vocabulary.mjs",
    reason:
      "prints `stardew_clearing_vocabulary: kinds published N · cleared by >=1 action M · unclearable K`, the cleared " +
      "and unclearable vocabularies, and one line per finding, so its reading is lines and not a `{gate, checks[]}` " +
      "report; its falsifier is tools/audit-stardew-clearing-vocabulary.test.mjs: a published word no declaration answers " +
      "is `published_kind_no_action_clears` (the `object` that `round58` refused 11 times), a `Clears` entry for a word " +
      "the classifier never returns is `cleared_kind_not_published`, a declaration about a word nothing carries is " +
      "`unclearable_kind_not_published`, one word declared both ways is `declared_kind_both_ways`, `not clearable` with " +
      "no reason is `unclearable_kind_without_reason`, a vocabulary and a classifier disagreeing are reported in both " +
      "directions, a word the classifier starts publishing tomorrow is red until a declaration answers it, and a scan " +
      "that read no word is blocked rather than green. Its own red proof is the `red-proof: history` marker in the gate " +
      "file: the same code reading `0dce992a` named `object`, `resource_clump` and `terrain` and exited 1",
  },
  {
    gate: "check-stardew-task-gap-reasons.mjs",
    reason:
      "prints `gaps examined N · mechanical M · prose P · expired E` and `claims checked N · prose P · blocked B · " +
      "findings F` plus one line per expired claim, so its reading is lines and not a `{gate, checks[]}` report; its " +
      "falsifier suite is tools/check-stardew-task-gap-reasons.test.mjs, run by `test:stardew-task-gap-reasons`, and its " +
      "two `red-proof:` markers are the falsifiers: `history` - the real tree on 2026-11-16 printed `gaps examined 10 · " +
      "expired 1` and `gap_reason_no_longer_holds:mine_ladder_to_depth:action_exit_mine_lifecycle`, exit 1, " +
      "because the entry cited `FarmhandActionLifecycle.Experimental` for an action the surface had promoted and the line " +
      "it cited had moved on - and `inject` - an `absent_evidence_field` claim naming a field the action's receipt " +
      "carries, and an `action_lifecycle` claim naming a lifecycle the catalog does not declare, both " +
      "`gap_reason_no_longer_holds:<task>:<claim>` naming the task and the measured value",
  },
  {
    gate: "audit-hotspots.mjs",
    reason:
      "a report, not a gate: its own header says the ranking was measured against the defects this repository shipped " +
      "and does not separate them, and `--why-not-a-gate` prints that retrospection, so it exits 0 over every ranking " +
      "(`files examined 3530 · with a revision in the window 2849`). Its falsifier is tools/audit-hotspots.test.mjs, run " +
      "by `test:hotspots`, which drives the ranking arithmetic over a fixed change set instead of the repository's " +
      "churn",
  },
  {
    gate: "check-deadline-ceiling-declaration.mjs",
    reason:
      "prints `ceiling sites examined 103 · from a declaration 103 · from a name list 0`, so its reading is lines and not " +
      "a `{gate, checks[]}` report; its falsifier suite is tools/check-deadline-ceiling-declaration.test.mjs, run by " +
      '`test:deadline-ceiling-declaration`, which plants the pre-fix `action === "navigate_to_destination" || action === ' +
      '"sleep"` name list and asserts the finding it produces',
  },
  {
    gate: "check-declared-deleted-facts.mjs",
    reason:
      "prints `declared-deleted facts: kinds examined 9 · declared-by-doc 5 · declared-by-code 7 · agreed …`, so its " +
      "reading is lines; and its `check:declared-deleted-facts` script needs `--log <a recorded run> --expect …`, which " +
      "a default run has not got. Its falsifier suite is tools/check-declared-deleted-facts.test.mjs, run by " +
      "`test:declared-deleted-facts`, which drives the real CLI over the committed `round66` fact stream (red, naming " +
      "`accepted · 46`, `running · 17`, `tool_equipped · 1`), over the same log with those lines removed (green), and " +
      "over a pump that stopped holding `body_idle` while the document still declares it",
  },
  {
    gate: "check-delivery-truncation-bound.mjs",
    reason:
      "prints `bounds examined 1 · transport-derived 1 · declared 0 · hand-picked 0`, so its reading is lines and not a " +
      "`{gate, checks[]}` report; its falsifier suite is tools/check-delivery-truncation-bound.test.mjs, which plants the " +
      "pre-fix `maxChars: 80` beside the transport's own bound and asserts the violation that names where the ceiling " +
      "came from",
  },
  {
    gate: "check-dotnet-target-and-language.mjs",
    reason:
      "prints `dotnet_target_and_language: projects examined 30 · net10.0 8 · net10.0-windows 8 · net6.0 …`, so its " +
      "reading is lines; its falsifier suite is tools/check-dotnet-target-and-language.test.mjs, run by " +
      "`test:dotnet-target-and-language`, which feeds a project file targeting an unsupported framework and asserts the " +
      "finding rather than the reading of this tree",
  },
  {
    gate: "check-fact-authority.mjs",
    reason:
      "prints `progress_reported_as_a_fact: kinds examined 23 · events 9 · traces 0 · declared-once 14`, so its reading " +
      "is lines and not a `{gate, checks[]}` report; its falsifier suite is tools/check-fact-authority.test.mjs, run by " +
      "`test:fact-authority`, which removes the guard on a folded state and asserts the finding that names it",
  },
  {
    gate: "check-fact-seams.mjs",
    reason:
      "prints `facts examined 28 · one authority 21 · recorded debt 8 · key sequences examined 130 …`, so its reading is " +
      "lines; its falsifier suite is tools/check-fact-seams.test.mjs, run by `test:fact-seams`, whose cases plant a fact " +
      "with two authorities and a seam whose key sequence disagrees, each asserting the code it produces",
  },
  {
    gate: "check-hand-written-schema-constants.mjs",
    reason:
      "prints `members examined 327 · from a constant 314 · action-local 13 · restated 0 · sites 59 …`, so its reading " +
      "is lines and not a `{gate, checks[]}` report; its falsifier suite is " +
      "tools/check-hand-written-schema-constants.test.mjs, run by `test:hand-written-schema-constants`, whose `history` " +
      "replay of `9adf97b5:host/src/games/stardew/tools/game-tools.ts` asserts `hand_written_schema_restates_a_constant:move_to_tile:x` and " +
      "`shared_constant_missing:TILE_COORDINATE_SCHEMA`, and whose injections paste a bound back and delete an " +
      "action-local override",
  },
  {
    gate: "check-live-run-closures.mjs",
    reason:
      "prints `runs examined 381 · closed 2 · recorded-died 1 · bundle-only 186 · silent 103` and names each open run, so " +
      "its reading is lines; and its `--root DIR` default is `.live-runs`, which a checkout that has never run has not " +
      "got (`run_closures_not_measured`, exit 2). Its falsifier suite is tools/check-live-run-closures.test.mjs, run by " +
      "`test:live-run-closures`, whose fixtures are real run directories including round67's shape (a launch receipt " +
      "with no closure, named and red)",
  },
  {
    gate: "check-packages-boundaries.mjs",
    reason:
      "prints `packages_boundaries examined N module(s) · violations V` and one `boundary_violation:` line per forbidden " +
      "edge, so its reading is lines and not a `{gate, checks[]}` report. Its falsifier suite is " +
      "gates/arch/check-packages-boundaries.test.mjs, run by `test:packages-boundaries`, which drives the gate's own judge " +
      "over a report carrying the shelf-to-tooling edge (`boundary_violation` naming " +
      "`packages-must-not-import-the-tooling-tree`, both ends printed) and over a report with no modules " +
      "(`zero_modules_examined`), beside a real cruise of the shelf as its last case",
  },
  {
    gate: "check-policy-change-is-learned-by-polling.mjs",
    reason:
      "prints `[policy-reads] files examined 257 · config reads examined 1 · at startup 1 · periodic 0`, so its reading " +
      "is lines and not a `{gate, checks[]}` report; its falsifier suite is " +
      "tools/check-policy-change-is-learned-by-polling.test.mjs, run by " +
      "`test:policy-change-is-learned-by-polling`, which plants the pre-fix `FarmhandPolicyRefreshThrottle.ShouldRefresh` " +
      "poll and asserts the finding that names the site",
  },
  {
    gate: "check-run-walking.mjs",
    reason:
      "prints `run_walking_log_skipped: no --log given, so no run's walking was read` on a bare invocation, so there is " +
      "no report to read; its `check:run-walking` script takes `--log <a recorded run> --expect walked=647,…`. Its " +
      "falsifier suite is tools/check-run-walking.test.mjs, run by `test:run-walking`, which asserts " +
      "`walking_not_measured` for a log with no positioned event and `walking_nothing_to_place` for the empty one",
  },
  {
    gate: "check-stardew-bundle-manifest.mjs",
    reason:
      "prints one reading line rather than a `{gate, checks[]}` report, so a zero-finding run says nothing about " +
      "whether it can fail; tools/check-stardew-bundle-manifest.test.mjs (`test:stardew-bundle-manifest`) renames an " +
      "entry and moves an `<AssemblyName>`, asserting both mismatch directions by name",
  },
  {
    gate: "check-tools-boundaries.mjs",
    reason:
      "prints `examined N module(s) · violations V (baseline B · new N · stale S)` and the violation lines under it, so its " +
      "reading is lines and not a `{gate, checks[]}` report. Its falsifier is the injection recorded in its own " +
      "`red-proof:` marker - planting a `tools/lib` module importing a Host production source turned the real run red " +
      "with `new_boundary_violation`, and a baseline row for an edge nothing has turned it red with `stale_baseline_entry` " +
      "(measured 2026-11-25 on c930d7ea, both injections removed); gates/arch/check-tools-boundaries.test.mjs " +
      "(`test:tools-boundaries-ratchet`) replays both through the gate's exported judge, and its `zero_modules_examined` " +
      "case is the blocked path nothing may pass through",
  },
  {
    gate: "check-stardew-action-minimality.mjs",
    reason:
      "prints one summary line (`stardew_action_minimality: actions examined N · inspect handlers M · clearing rows K · violations V`) and `✖` violation lines rather than a `{gate, checks[]}` report, so a zero-violation run does not prove it can fail. Its falsifiers are `gates/stardew/check-stardew-action-minimality.test.mjs` plus `--revision c8345c615` and `--revision 139f8006e` real-history replays asserting `duplicate_action_contract`, `duplicate_clearing_contract`, and `read_inspection_declared_as_write`",
  },
  ...AUDIT_WITHOUT_SELF_REPORT.map((gate) => ({ gate, reason: AUDIT_WITHOUT_SELF_REPORT_REASON })),
  {
    gate: "check-player-state-scope-policy.mjs",
    reason:
      "prints `player state scope: wire fields examined N · policy members M · restricted names R · passive renderers P ·" +
      " vocabularies V · status S` beside one record rather than a `checks[]` report. Its falsifier is" +
      " gates/product/check-player-state-scope-policy.test.mjs, whose fixtures are copies of the real tree: a" +
      " \`redProofProbe\` key added to \`isOtherFarmerFact\`'s own list is \`unclassified_player_field:redProofProbe\``," +
      " a restricted read spliced into \`otherFarmerSuffix\` is" +
      " \`restricted_player_field_reaches_the_passive_block:hatDisplayName:host/src/game-world-vocabulary.ts\`, a" +
      " \`Stamina\` parameter added to \`BridgeOtherFarmerTarget\` is" +
      " \`private_player_family_on_the_wire:continuous_stamina:stamina\`, a policy member nothing publishes is" +
      " \`player_policy_field_not_on_the_wire:<id>\`, an \`enum\` the schema lost is" +
      " \`player_vocabulary_drift:staminaBand\`, and a tree with no Mod row declaration exits 2",
  },
  {
    gate: "check-observation-edge-contract.mjs",
    reason:
      "prints `observation edge contract: fields examined N · groups G · watched W · base kinds B · status S` beside one" +
      " record. Its falsifier is gates/product/check-observation-edge-contract.test.mjs, which edits COPIES of the" +
      " shipped compressor so what is measured is the real algorithm minus one guard: the \`exertion\` group deleted is" +
      " \`missing_edge_detector:staminaBand\`, a detector on a per-turn field is" +
      " \`edge_detector_watches_an_unclassified_field:x\`, the first-sight guard removed is" +
      " \`edge_emitted_on_first_sight:<field>\` for every field of the copying group, and a no-op" +
      " \`markTurnDelivered\` is \`edge_survived_delivery:staminaBand\`",
  },
  {
    gate: "check-player-social-privacy-boundary.mjs",
    reason:
      "prints `player social boundary: channels examined N · vocabularies V · bounds B · files F · status S` beside one" +
      " record. Its falsifier is gates/stardew/check-player-social-privacy-boundary.test.mjs, whose fixtures are copies of" +
      " the real Mod and Host files: \`friendshipData[npcName] = new Friendship()\` in the answer is" +
      " \`read_creates_a_friendship_record:integrations/stardew/PlayerSocialQuery.cs\`, the same-map guard removed from" +
      " \`DiscoverOtherFarmers\` is \`witness_scan_is_not_bounded_by_the_map\`, \`int Points\` added to" +
      " \`BridgeOtherFarmerNpcEvent\` is \`witness_event_carries_a_ledger_value:points\`, a Chebyshev window inside the" +
      " witness scan is \`witness_scan_uses_the_action_radius\`, and an unreadable \`PlayerSocialQuery.cs\` exits 2",
  },
  {
    gate: "check-stardew-action-test-contracts.mjs",
    reason:
      "prints `examined N files (runners R, smoke tests S, declared actions A) · findings K` and one line per finding " +
      "rather than a `{gate, checks[]}` report, so a zero-finding run does not prove it can fail. Its falsifier is " +
      "gates/stardew/check-stardew-action-test-contracts.test.mjs, which drives the gate's own judge over synthetic " +
      "roots and asserts each of the four classes by name: a `till_soil` dispatch whose args literal omits `charge` is " +
      '`runner_wire_args_missing` with `missing: ["charge"]`, a runner calling undeclared `travelToFarm()` is ' +
      "`action_file_undeclared_identifier`, a `*-smoke.test.mjs` absent from every package script is " +
      "`smoke_test_unwired_in_package_scripts`, a mock client of `{ state, execute }` with no `catalogRegistrations` is " +
      "`smoke_test_mock_missing_catalog_registrations` while the same mock that TESTS " +
      "`native_catalog_registrations_missing` stays clean, and a missing surface or an unparseable AST blocks (exit 2) " +
      "instead of passing over nothing",
  },
  {
    gate: "check-stardew-fixture-key-reachability.mjs",
    reason:
      "prints `lanes examined N · worlds W · runner-bound B · named-by-tooling T · declared-unarmed D · files examined F` and one line per lane, rather than a `{gate, checks[]}` report, so a zero-finding run does not prove it can fail. Its falsifier is gates/stardew/check-stardew-fixture-key-reachability.test.mjs, whose history case replays the real `tools/` and `gates/` trees at `d14b0aa3d^` (the runner still there, no ladder lane named) and at `d14b0aa3d` (the runner, its descriptor row and its contract entry deleted) through `--root`, and asserts that the two readings differ by exactly `lane_key_no_runner_can_drive:enter_mine_ladder`; its fabricated cases prove both directions of the marker (`stale` when a declared-unarmed lane becomes reachable, a finding when a marker carries no reason or no key follows it) and a `not_measured:<code>` for each unreadable input rather than an empty pass",
  },
  {
    gate: "check-ci-operation-redundancy.mjs",
    reason:
      "prints its reading as lines (`operation_graph examined N run step(s) across J job(s) ...`) rather than a " +
      "`{gate, checks[]}` report. Its falsifier is gates/meta/check-ci-operation-redundancy.test.mjs: a synthetic " +
      "workflow job repeating a node leaf -> `duplicate_operation_in_job` with both steps; a test leaf in two jobs " +
      "of one workflow -> `duplicate_test_across_jobs`; two corpus members naming one suite file -> duplicate; " +
      "removing one occurrence passes; no workflow or root package -> exit 2",
  },
]);
