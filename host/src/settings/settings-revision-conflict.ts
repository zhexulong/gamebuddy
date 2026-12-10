/**
 * A compare-and-swap write refused because the record moved after the caller read it.
 *
 * <p>
 * ONE TYPE, EVERY SETTINGS STORE. The browser maps this to the one refusal a player can act on - the record moved under
 * them, so the next step is to read it again - and it maps it by TYPE rather than by message, so no other failure can
 * ever be mistaken for it. A store that owns a settings record (whichever integration's) throws this; the surface that
 * renders the refusal catches it, and neither imports the other.
 * </p>
 */
export class SettingsRevisionConflict extends Error {
  public constructor() {
    super("settings_revision_conflict");
    this.name = "SettingsRevisionConflict";
  }
}
