/** Confirm DELETE responses without treating a missing/hidden row as success. */
export async function deleteSchoolRows(
  client: any,
  table: 'school_courses' | 'school_course_sessions',
  column: 'id' | 'course_id',
  value: string,
): Promise<void> {
  const { data, error } = await client.from(table).delete().eq(column, value).select('id');
  if (error) throw error;
  if (!Array.isArray(data) || (column === 'id' && (data.length !== 1 || data[0]?.id !== value))) {
    throw new Error('未能確認刪除結果。請重新載入並核對伺服器記錄後再操作。');
  }
}
