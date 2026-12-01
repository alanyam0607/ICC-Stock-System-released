import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const root = new URL('../', import.meta.url);
const source = fs.readFileSync(new URL('App.tsx', root), 'utf8');
const start = source.indexOf('  useEffect(() => {\n    let refreshTimer');
const end = source.indexOf('  useEffect(() => {\n    if (isDarkMode)', start);
const code = transformSync(source.slice(start, end), { loader: 'tsx', target: 'es2022' }).code;

test('idle portal has no Realtime subscriptions or automatic network polling', () => {
  const paths = ['App.tsx', ...fs.readdirSync(new URL('pages/', root)).filter(name => name.endsWith('.tsx')).map(name => `pages/${name}`)];
  for (const path of paths) assert.doesNotMatch(fs.readFileSync(new URL(path, root), 'utf8'), /\.channel\s*\(/, path);
  const f = fixture();
  assert.equal(f.reads.length, 0);
  assert.equal(f.timers.size, 0);
  f.cleanup();
});

function fixture() {
  const listeners = new Map<string, Function>();
  const timers = new Map<number, Function>();
  const reads: unknown[][] = [], invalidations: unknown[] = [];
  let timerId = 0, cleanup = () => {};
  const document = { visibilityState: 'visible', addEventListener: (key: string, fn: Function) => listeners.set(key, fn), removeEventListener: (key: string) => listeners.delete(key) };
  const sandbox = { document,
    window: { addEventListener: document.addEventListener, removeEventListener: document.removeEventListener },
    useEffect: (effect: () => () => void) => { cleanup = effect(); },
    dataScopeRef: { current: { tables: ['stocks', 'users'] } }, currentUserRef: { current: { id: 'tutor' } },
    loadCoordinator: { current: { invalidate: (options: unknown) => invalidations.push(options) } },
    setIsSyncing() {}, setIsLoading() {},
    loadData: (...args: unknown[]) => { reads.push(args); return Promise.resolve(true); },
    setTimeout: (fn: Function, delay: number) => { assert.equal(delay, 250); timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  };
  vm.runInNewContext(code, sandbox);
  return { listeners, timers, reads, invalidations, document, cleanup: () => cleanup(),
    write: (table: string) => listeners.get('icc-cloud-write-complete')?.({ detail: { table } }),
    flush: () => { const jobs = [...timers.values()]; timers.clear(); jobs.forEach(fn => fn()); },
  };
}

test('confirmed active-table writes immediately invalidate old reads then coalesce one scoped refresh', () => {
  const f = fixture();
  f.write('expense_claims'); assert.equal(f.invalidations.length, 0);
  f.write('stocks'); assert.equal(f.invalidations.length, 1); assert.equal(f.reads.length, 0);
  f.write('stocks'); f.write('users');
  assert.equal(f.timers.size, 1);
  assert.ok(f.invalidations.every((value: any) => value.preserveCooldown === true));
  f.flush(); assert.deepEqual(f.reads, [[false, true]]);
  f.cleanup(); assert.equal(f.listeners.size, 0);
});

test('cleanup cancels pending refresh; hidden tabs do not refresh when network returns', () => {
  const f = fixture();
  f.document.visibilityState = 'hidden'; f.listeners.get('online')?.(); f.listeners.get('visibilitychange')?.();
  assert.equal(f.reads.length, 0);
  f.write('stocks'); f.cleanup(); f.flush();
  assert.equal(f.reads.length, 0);
});
