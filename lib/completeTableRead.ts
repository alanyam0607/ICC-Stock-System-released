interface ReadClient { from(table: string): any }
export interface ReadOrder { column: string; ascending?: boolean }

/** Complete, deterministic pages. A short server-capped page is not the end. */
export async function readCompleteTable(
  client: ReadClient, table: string,
  selectOrModifier: string | ((query: any) => any) = '*',
  order?: ReadOrder, signal?: AbortSignal,
): Promise<{ data: any[]; error: any }> {
  const rows: any[] = [], seen = new Set<string>();
  const keys = table === 'stocks' ? ['branch_id', 'item_id'] : ['id'];
  try {
    for (let page = 0; page < 1000; page++) {
      signal?.throwIfAborted();
      let query = client.from(table).select(typeof selectOrModifier === 'string' ? selectOrModifier : '*');
      if (typeof selectOrModifier === 'function') query = selectOrModifier(query);
      if (order) query = query.order(order.column, { ascending: order.ascending ?? false });
      for (const key of keys) if (key !== order?.column) query = query.order(key, { ascending: true });
      query = query.range(rows.length, rows.length + 999);
      if (signal) query = query.abortSignal(signal);
      const { data, error } = await query;
      signal?.throwIfAborted();
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('資料回應不完整，請重新載入。');
      if (!data.length) return { data: rows, error: null };
      for (const row of data) {
        if (!row || keys.some(key => row[key] === undefined || row[key] === null)) {
          throw new Error('資料缺少識別欄位，請重新載入。');
        }
        const identity = JSON.stringify(keys.map(key => row[key]));
        if (seen.has(identity)) throw new Error('資料在分頁讀取期間有變動，請重新載入。');
        seen.add(identity);
        rows.push(row);
      }
    }
    throw new Error('資料超出安全讀取範圍，請聯絡管理員。');
  } catch (error) {
    // Never make a failed partial page look like a complete empty/successful read.
    return { data: [], error };
  }
}
