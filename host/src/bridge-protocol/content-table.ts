/**
 * The answer to one engine content-table query: the three shapes a table, a row or a refusal arrives in.
 *
 * <p>
 * The kernel asks the question (`look_up`'s `data` subject) and the game answers it, so the answer's shape is wire
 * vocabulary. `DataQueryRequest` stays with the game's observation frames: only the answer crosses into the kernel.
 * </p>
 */

/**
 * A projected field value. Scalars, string arrays and null only: a row is never a nested document.
 *
 * `null` is a real answer - `FarmAnimalData.HarvestTool` is null for a hen - and it is distinct from an ABSENT key,
 * which means the projection does not carry that field at all. Two different facts must not share one spelling.
 */
export type DataQueryFieldValue = string | number | boolean | null | readonly (string | number | boolean)[];

/** One content-table row, projected by the Mod to the fields that decide an action. */
export type DataQueryRow = Readonly<{ id: string; fields: Readonly<Record<string, DataQueryFieldValue>> }>;

/**
 * The answer to one content-table query.
 *
 * `population` is how many rows the table has, and it is -1 exactly when no table was found to count. That is what
 * keeps "the table is empty", "the table has no such row" and "there is no such table" three different answers.
 */
export type DataQueryResult =
  | Readonly<{
      status: "index";
      table: string;
      population: number;
      ids: readonly string[];
      row: null;
      detail: null;
    }>
  | Readonly<{
      status: "row";
      table: string;
      population: number;
      ids: null;
      row: DataQueryRow;
      detail: null;
    }>
  | Readonly<{
      status: "absent_row" | "unknown_table" | "not_projectable";
      table: string;
      population: number;
      ids: null;
      row: null;
      detail: string;
    }>;
