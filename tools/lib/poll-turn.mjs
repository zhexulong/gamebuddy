/**
 * One turn of a wait loop's poll, at the interval the caller named.
 *
 * <p>
 * A ZERO INTERVAL IS THE HOST'S TIMER FLOOR, NOT A FASTER POLL. `setTimeout(resolve, 0)` still costs a tick of the
 * platform's clock resolution - ~15 ms on Windows - so a wait whose deadline is read off an INJECTED clock pays that floor
 * once per iteration. A harness that hands the run a clock advancing one second per read therefore turns a 480 s budget
 * into 480 real turns, and a budget the fixture never satisfies is seconds of wall clock per case: MEASURED
 * `run-stardew-native-local-player-paired-companion-live-run.test.mjs` 1 071 such turns in one case, 479 of them in this
 * module's own `awaitHostPlayerRecords`.
 * </p>
 * <p>
 * SO THE INTERVAL DECIDES THE MECHANISM, NOT THE PLATFORM. A caller naming a positive interval gets the timer it asked for
 * (`pollMs` defaults to 250 in the paired run and 250 here), and only an explicit zero - a fixture saying "poll as fast as
 * the event loop allows" - polls on the loop's own turn. That turn is still a full pass: due timers fire and pending I/O is
 * served between iterations, so a record written during the wait is still seen, which is what the zero interval is for.
 * </p>
 */
export function pollTurn(pollMs) {
  return new Promise((resolveTurn) => {
    if (Number.isFinite(pollMs) && pollMs > 0) setTimeout(resolveTurn, pollMs);
    else setImmediate(resolveTurn);
  });
}
