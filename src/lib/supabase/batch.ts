// Helpers for reads that can outgrow a single PostgREST request.
// - pagedSelect: walks .range() pages so results aren't cut at the 1000-row cap.
// - chunks: splits id lists so .in(...) filters stay well under the URL length limit
//   (~650 UUIDs in one .in() already returns 400 Bad Request).
// - limiter: runs reads side by side, a few at a time.

export const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
export const ID_CHUNK = 200;

export async function pagedSelect<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
  throw new Error("pagedSelect: too many rows");
}

export function chunks<T>(values: T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

/** At most `limit` of the tasks given to it run at a time; the others wait their turn, in the order given. */
export function limiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (task) => {
    if (running >= limit) await new Promise<void>((go) => waiting.push(go));
    else running += 1;
    try {
      return await task();
    } finally {
      // A finished task hands its place to the next one waiting.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
