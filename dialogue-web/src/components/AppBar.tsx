import { MoreHorizontal, PanelLeft, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type Ref, type RefObject } from "react";
import { CompanionAvatar } from "./CompanionAvatar";

/**
 * The shared application bar (design/26 §4.1, design/104 §2).
 *
 * Reading order starts directly with the active companion (avatar + name,
 * preceded by the surface name while the bar is narrow), then the
 * connection/turn status, and finally the affordances for the contextual
 * panels. It is a single 56 px row (`--appbar-height`) so the conversation
 * below keeps its height.
 *
 * - `surfaceName` is the surface occupying the main region, drawn in the
 *   companion block only while the bar is too narrow to name a surface with its
 *   entries (below 861 px of BAR, style.css). A narrow bar keeps no second band
 *   above the conversation: the word the surface used to draw in its own header
 *   is here instead, so there is exactly one pinned row at that width and the
 *   surface is still named by a word rather than by an icon alone. Above that
 *   width the entries carry their labels and this says nothing.
 *
 * Two deliberate properties:
 *
 * - `entries` is a prop, not a fixed list. Design/26 §1 and §8.1 require a
 *   control to be *absent* rather than presented as a disabled Tavern
 *   lookalike, so a profile that mounts no Chats/Characters/World Info/Settings
 *   panel passes no entry for them instead of a greyed-out button.
 * - The status text is a catalog value, never a literal: the entry is visible
 *   at every locale (design/26 §5.1).
 * - `fold` moves the bar's trailing entries into one disclosure on a narrow
 *   bar instead of shrinking them. The owner's 400 px strip carries six peers,
 *   which is more control than bar: at that width the rail squeezed the
 *   companion's own name down to a bracket, which is the opposite of the point.
 *   Folding is a container behaviour - the bar's own width, not the window's, so a
 *   bar docked beside the game folds at the same width one in a narrow window does
 *   (the shell is the container, style.css) - and never a capability change: every
 *   entry keeps its name, its target and its surface, and on a wide bar the row is
 *   exactly the one it always was (`display: contents` makes the wrapper no box at
 *   all, style.css).
 */

export type AppBarGameTone = "connected" | "connecting" | "failed" | "none";

export type AppBarEntry = Readonly<{
  id: string;
  /** The visible and accessible name; the same string is the tooltip. */
  label: string;
  icon: LucideIcon;
  /** True while this entry's surface is the one occupying the main region. */
  active: boolean;
  onClick: () => void;
  /** The entry's own button, so a closed drawer can restore focus to it. */
  ref?: Ref<HTMLButtonElement>;
}>;

export type AppBarProps = Readonly<{
  companionName: string;
  /**
   * The surface occupying the main region, by its catalogue word (`labels().chatPanel`).
   *
   * Drawn only below 861 px of bar width, where the entries are icons: it is the word the
   * retired surface band carried (owner ruling 2026-10-21, kept by moving the word into this
   * row instead of restoring the band). Empty at a wide bar, where nothing draws it.
   */
  surfaceName: string;
  /**
   * The companion's own opaque roster handle, which is also the address of her
   * picture: the same `CompanionAvatar` every other surface draws her with, so a
   * companion who has one is never a letter in the bar while she is a face in the
   * conversation. `null` for a bar with no companion at all.
   */
  companionHandle: string | null;
  /**
   * The digest of the picture the player last gave her, when the shell knows one: the reload key her
   * avatar needs so a new picture appears without a reload (`CompanionAvatar.digest`). The bar is one
   * of the places a player looks right after an upload, so it takes the same fact the roster and the
   * transcript are handed.
   */
  companionDigest?: string;
  /** Localized status word: online, or the turn state while one is in flight. */
  statusLabel: string;
  /**
   * What the dot beside that word is a claim about: whether *this conversation* can send.
   *
   * - `idle` - the Host answered and nothing is generating, so the next turn has a route.
   *   This is the only state that gets the shared `.status-dot`'s own `--success` paint.
   * - `progress` - a turn is in flight; the accent dot pulses.
   * - `cannot-send` - no connection or model, so nothing leaves this conversation. It takes
   *   the shared neutral tone, never the success one, and it deliberately does not say
   *   "not configured": a conversation whose connection exists but whose model is wrong is
   *   this same state, and `statusLabel` is what names it.
   * - `unknown` - the route read did not answer, so the dot has no claim to make and none is
   *   drawn. A grey dot would say "we established that there is no route", which is the part
   *   that is not known; the badge keeps the word as its accessible name at every width, so
   *   omitting the dot omits no information.
   */
  statusTone?: "idle" | "progress" | "cannot-send" | "unknown";
  /**
   * The bar's second fact, and its own name: the game behind the companion.
   *
   * The badge above is the conversation's - whether a reply can reach a model - and it used to be
   * the bar's only claim, so a game that had disconnected or crashed left the bar saying `Online`
   * (audit item 4). These are two facts, so they are two badges with two words; a reader that hears
   * one is never guessing which half of the product it is about.
   *
   *  - `connected` - the game is attached: the success dot, the bar's only "the game is here".
   *  - `connecting` - it is on its way (launching, attaching, syncing, reconnecting): the warning
   *    dot, never the success one.
   *  - `failed` - it was here and is gone (stopped, failed, disconnected): the danger dot.
   *  - `none` - there is no game session at all. It gets NO dot: nothing is lit for a game that was
   *    never started, and the word says so instead.
   *
   * Absent in a profile that mounts no game projection, where a badge would claim a game the product
   * does not have.
   */
  gameStatus?: Readonly<{ label: string; tone: AppBarGameTone }>;
  entries: readonly AppBarEntry[];
  /** The accessible name of the bar's peer-entry landmark. */
  navLabel: string;
  /**
   * Where the bar folds its trailing entries behind one `More` disclosure. The
   * entries from `from` on keep every property they have - same control, same
   * name, same 44 px target - and are only moved inside the panel on a narrow
   * bar, which is what gives the companion block its width back. Absent means
   * the bar never folds, which is the whole bar at any width.
   */
  fold?: Readonly<{ from: number; label: string }>;
  sessionsDrawer?: Readonly<{
    label: string;
    open: boolean;
    onToggle: () => void;
    ref: RefObject<HTMLButtonElement | null>;
  }>;
}>;

export function AppBar({
  companionName,
  surfaceName,
  companionHandle,
  companionDigest,
  statusLabel,
  statusTone = "idle",
  gameStatus,
  entries,
  navLabel,
  fold,
  sessionsDrawer,
}: AppBarProps) {
  // The monogram is derived from the name as before (design/26 §4.1): the first
  // character by code point, not by UTF-16 unit, so a name starting with an emoji
  // or an extension-area character is never half a surrogate pair - and an unnamed
  // companion falls back to the brand mark, which is a name this bar already has.
  // `CompanionAvatar` owns the picture-or-monogram choice itself.
  const avatarName = companionName.trim().length === 0 ? surfaceName.trim() : companionName.trim();

  // The shared dot's paint for this bar's claim (style.css). `undefined` leaves the base
  // `.status-dot` rule - which is `--success` - and is right in exactly one case, `idle`.
  const statusDotTone = statusTone === "progress" ? "progress" : statusTone === "cannot-send" ? "neutral" : undefined;
  // The same rule for the game's dot, in its own vocabulary: `connected` leaves the base rule (the
  // shared success paint), and `none` draws no dot at all - an unlit dot and a green one are not the
  // only two answers when the fact is "there is no game".
  const gameDotTone =
    gameStatus?.tone === "connecting" ? "warning" : gameStatus?.tone === "failed" ? "danger" : undefined;

  const foldAt = fold?.from ?? entries.length;
  const visibleEntries = entries.slice(0, foldAt);
  const foldedEntries = entries.slice(foldAt);
  // The disclosure is all the player sees of a folded entry, so it takes the
  // current state of the entry it is hiding: on a 400 px strip four peers are
  // inside it, and a `More` that looked the same on all four would say nothing
  // about which surface is occupying the main region. The trigger carries the
  // `active` presentation only - never `aria-current`, which would claim the
  // disclosure itself is the page - and its own `aria-expanded` is untouched.
  const foldedActive = foldedEntries.some((entry) => entry.active);
  const morePanelId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLElement>(null);

  // The folded entries are the same peer controls, so nothing is covered and nothing
  // is modal: there is no backdrop, no dimming and no `aria-modal`, and selecting an
  // entry replaces the surface exactly as a visible entry does. Its keyboard behaviour
  // is a closed loop all the same, because that is what the panel is for at 400 px:
  // opening moves focus onto its first entry, Tab wraps inside it (last -> first, and
  // first -> last with Shift), Escape closes it and returns focus to the button that
  // opened it, and a click outside closes it. Tab is wrapped rather than allowed to
  // leave: these four peers exist nowhere else in a 400 px bar, so a Tab that escaped
  // would make the panel a one-way trip to the page behind it - measured before this,
  // the fifth Tab left the panel for the conversation below.
  useEffect(() => {
    if (!moreOpen) return;
    // The trigger's own next Tab would land behind the panel the player just opened.
    moreMenuRef.current?.querySelector<HTMLElement>("button")?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        // Escape belongs to this disclosure while it is open: closing the panel
        // must not also step the shell back to the conversation behind it.
        event.stopPropagation();
        setMoreOpen(false);
        moreTriggerRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const menu = moreMenuRef.current;
      // Focus on the trigger (or anywhere outside the panel) is not the panel's to hold:
      // the trigger's own Tab already leads into it.
      if (menu === null || !menu.contains(document.activeElement)) return;
      const panelEntries = [...menu.querySelectorAll<HTMLElement>("button")];
      if (panelEntries.length === 0) return;
      const first = panelEntries[0];
      const last = panelEntries[panelEntries.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (moreRef.current !== null && !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [moreOpen]);

  useEffect(() => {
    const bar = barRef.current;
    const trigger = moreTriggerRef.current;
    if (bar === null || trigger === null || typeof ResizeObserver === "undefined") return;
    const closeWhenUnfolded = (): void => {
      if (getComputedStyle(trigger).display === "none") setMoreOpen(false);
    };
    closeWhenUnfolded();
    const observer = new ResizeObserver(closeWhenUnfolded);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [foldAt, entries.length]);

  const renderEntry = (entry: AppBarEntry) => {
    const Icon = entry.icon;
    return (
      <button
        key={entry.id}
        ref={entry.ref}
        type="button"
        className={entry.active ? "nav-button active" : "nav-button"}
        // `active` is presentation; the selection is stated in `aria-current`.
        // These entries are peers within one addressable set - the URL names the
        // selected surface and Back returns to the previous one (design/104 §2) -
        // which is exactly what `aria-current="page"` marks. Not `aria-selected`,
        // which needs a widget role such as `tab`/`option` a plain button does not
        // have; not `aria-pressed`, a toggle that can be released while exactly one
        // of these can be current; and not `aria-expanded`, which described a drawer
        // opening when selecting a peer surface opens nothing - the surface is
        // replaced.
        aria-current={entry.active ? "page" : undefined}
        aria-label={entry.label}
        title={entry.label}
        onClick={entry.onClick}
      >
        <Icon size={18} aria-hidden="true" />
        <span className="nav-label">{entry.label}</span>
      </button>
    );
  };

  return (
    <header className="app-bar" ref={barRef}>
      <div className="app-bar-companion">
        {sessionsDrawer !== undefined && (
          <button
            ref={sessionsDrawer.ref}
            type="button"
            className="icon-button-small sessions-drawer-trigger"
            data-testid="sessions-drawer-trigger"
            aria-label={sessionsDrawer.label}
            aria-expanded={sessionsDrawer.open}
            title={sessionsDrawer.label}
            onClick={sessionsDrawer.onToggle}
          >
            <PanelLeft size={18} aria-hidden="true" />
          </button>
        )}
        <CompanionAvatar handle={companionHandle} name={avatarName} className="avatar-small" digest={companionDigest} />
        {surfaceName.trim().length > 0 && <span className="visually-hidden">{surfaceName}</span>}
        <span className="app-bar-title">{companionName}</span>
        {/* One polite live region announces the connection/turn status once
            (design/26 §7.3); `role="status"` is that region. The word is a child
            of its own so a narrow bar can retire the visible copy to the status
            dot (style.css) - and `aria-label` and `title` on the region itself
            name it at every width, so retiring the word never retires the fact
            and "a coloured dot" is never the whole of it. */}
        {statusTone !== "idle" && (
          <span
            className="app-bar-status"
            role="status"
            aria-label={statusLabel}
            title={statusLabel}
            data-status-tone={statusTone}
            data-testid="app-bar-model-status"
          >
            {statusTone !== "unknown" && <span className="status-dot" data-tone={statusDotTone} aria-hidden="true" />}
            <span className="app-bar-status-label">{statusLabel}</span>
          </span>
        )}
        {/* The companion's other half: whether the game she lives in is there. Its own class, so a
            reader that means "the model's badge" keeps naming exactly one element. */}
        {gameStatus !== undefined && gameStatus.tone !== "none" && (
          <span
            className="app-bar-game-status"
            role="status"
            aria-label={gameStatus.label}
            title={gameStatus.label}
            data-testid="app-bar-game-status"
          >
            <span className="status-dot" data-tone={gameDotTone} aria-hidden="true" />
            <span className="app-bar-game-status-label">{gameStatus.label}</span>
          </span>
        )}
      </div>

      <nav className="app-bar-actions" aria-label={navLabel}>
        {visibleEntries.map(renderEntry)}
        {foldedEntries.length > 0 && (
          // One row of peers on a wide bar; one `More` on a 400 px strip. The
          // panel's entries are the same controls, named the same way, and they
          // leave the strip the width its companion block needs.
          <div className="app-bar-more" ref={moreRef} data-folded-active={foldedActive ? "true" : "false"}>
            <button
              ref={moreTriggerRef}
              type="button"
              className={foldedActive ? "nav-button app-bar-more-trigger active" : "nav-button app-bar-more-trigger"}
              aria-expanded={moreOpen}
              aria-controls={morePanelId}
              aria-label={fold?.label}
              title={fold?.label}
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal size={18} aria-hidden="true" />
            </button>
            <div
              className="app-bar-more-menu"
              ref={moreMenuRef}
              id={morePanelId}
              {...(moreOpen ? { "data-open": "true" as const } : {})}
            >
              {foldedEntries.map((entry) =>
                renderEntry({
                  ...entry,
                  onClick: () => {
                    setMoreOpen(false);
                    entry.onClick();
                  },
                }),
              )}
            </div>
          </div>
        )}
      </nav>
    </header>
  );
}
