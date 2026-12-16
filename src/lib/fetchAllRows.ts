// PostgREST can cap a range below the requested size. Only an exact count
// establishes completeness. Callers must order by a unique final key.
export async function fetchAllRows<T>(
  read: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    count: number | null;
    error: { message: string } | null;
  }>,
  getKey: (row: T) => string = (row) => (row as { id: string }).id
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let total: number | null = null;
  do {
    const { data, count, error } = await read(rows.length, rows.length + 999);
    if (error) throw new Error(error.message);
    if (!data || count == null || (total !== null && total !== count) ||
        (!data.length && rows.length < count) || rows.length + data.length > count) {
      throw new Error('Incomplete or inconsistent query result');
    }
    total = count;
    for (const row of data) {
      const key = getKey(row);
      if (seen.has(key)) throw new Error('Overlapping query ranges');
      seen.add(key);
      rows.push(row);
    }
  } while (rows.length < total);
  return rows;
}
