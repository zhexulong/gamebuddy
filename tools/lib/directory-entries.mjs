/**
 * A directory's entries in NAME ORDER, or none when the directory cannot be read.
 *
 * Three gates walk a tree and each spelled the same six lines for the first step: read the directory, treat an
 * unreadable one as "no entries" rather than a crash, and sort by name so two runs over one tree see the same order.
 * The order is not decoration - every one of those gates sorts its output, so an unsorted walk would make a report
 * depend on the filesystem's own ordering.
 *
 * What is NOT here is the rest of those walks: which extensions are kept, which directories are skipped, and what a
 * kept file becomes are three different populations, and a helper parameterised over all three would be a function of
 * four callbacks pretending to be a seam.
 *
 * `readdir` is a seam because one caller already takes its reader as a parameter (`jsonDocumentsUnder`'s `list`), so
 * the sort and the empty-on-error rule can be exercised without writing a tree.
 */
import { readdirSync } from "node:fs";

/** The `Dirent`s of `directory`, sorted by name; `[]` when the directory is absent or unreadable. */
export function sortedDirents(directory, { readdir = readdirSync } = {}) {
  try {
    return readdir(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}
