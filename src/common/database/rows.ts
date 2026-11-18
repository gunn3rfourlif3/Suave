/**
 * The rows of a raw `manager.query()`.
 *
 * TypeORM's Postgres driver returns `[rows, rowCount]` for UPDATE and DELETE,
 * but plain rows for everything else, so `const [row] = await
 * q('UPDATE … RETURNING id')` silently binds the whole rows array, and
 * `row.id` is undefined. Every raw-SQL service's `q()` goes through this so
 * RETURNING reads the same whatever the statement.
 *
 * Unambiguous: a row is always an object, never an array, so a result whose
 * first element is an array can only be the UPDATE/DELETE pair.
 */
export function rowsOf<T = any>(raw: unknown): T[] {
  if (Array.isArray(raw) && raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === 'number') return raw[0] as T[];
  return (raw ?? []) as T[];
}
