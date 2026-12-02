/** Public names only. The server remains authoritative for every row and operation. */
export const PORTAL_BUSINESS_TABLES = [
  'announcements',
  'inventory_items',
  'stocks',
  'stock_movements',
  'applications',
  'distribution_records',
  'attendance_logs',
  'competitions',
  'competition_registrations',
  'expense_claims',
  'school_courses',
  'school_course_sessions',
  'tutor_shifts',
  'teaching_resources',
  'demo_assets',
  'demo_asset_logs',
  'tquk_exam_dates',
  'stocktake_records',
  'tutor_training_modules',
  'tutor_training_questions',
  'tutor_training_submissions',
] as const;
export const PORTAL_PROTECTED_TABLES: readonly string[] = [
  'users',
  'branches',
  'tutor_invites',
  ...PORTAL_BUSINESS_TABLES,
];
export const PORTAL_REALTIME_ENABLED = false;

/** Cookie-authenticated data must not reconnect through the anonymous Realtime client. */
export function disablePortalRealtime<
  T extends {
    channel: (...args: any[]) => any;
    removeChannel: (...args: any[]) => any;
    removeAllChannels: (...args: any[]) => any;
    getChannels: (...args: any[]) => any;
  },
>(client: T): T {
  const disabled = new WeakSet<object>();
  const originalRemove = client.removeChannel.bind(client);
  client.channel = ((name: string) => {
    const channel = {
      topic: `realtime:${name}`,
      state: 'closed',
      on() {
        return channel;
      },
      subscribe() {
        return channel;
      },
      unsubscribe: async () => 'ok',
      send: async () => 'error',
      track: async () => 'error',
      untrack: async () => 'error',
      presenceState: () => ({}),
    };
    disabled.add(channel);
    return channel;
  }) as T['channel'];
  client.removeChannel = ((channel: object) =>
    disabled.has(channel) ? Promise.resolve('ok') : originalRemove(channel)) as T['removeChannel'];
  return client;
}
