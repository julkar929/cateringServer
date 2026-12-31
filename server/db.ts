import { MongoClient, type Db } from 'mongodb';
import { store } from './store.ts';

const names = ['users', 'categories', 'packages', 'bookings', 'transactions', 'reviews',
  'notifications', 'contactMessages'] as const;
const saved = new Map<string, Map<string, string>>(); // last persisted copy of each document
let database: Db;
let queue: Promise<void> = Promise.resolve();

export const db = () => database;

function snapshot(name: string): { id: string }[] {
  if (name === 'wishlists') return [...store.wishlists].map(([id, set]) => ({ id, packageIds: [...set] }));
  if (name === 'meta') return [{ id: 'app', adminClaimed: store.adminClaimed }] as { id: string }[];
  return (store as any)[name];
}

async function write(): Promise<void> {
  for (const name of [...names, 'wishlists', 'meta']) {
    const before = saved.get(name) ?? new Map<string, string>();
    const now = new Map(snapshot(name).map((d) => [d.id, JSON.stringify(d)]));
    const ops: any[] = [];
    for (const [id, json] of now) {
      if (before.get(id) !== json) ops.push({ replaceOne: { filter: { _id: id }, replacement: JSON.parse(json), upsert: true } });
    }
    for (const id of before.keys()) if (!now.has(id)) ops.push({ deleteOne: { filter: { _id: id } } });
    if (ops.length) await database.collection(name).bulkWrite(ops);
    saved.set(name, now);
  }
}

// Saves run one at a time so an older state never overwrites a newer one.
export function saveStore(): Promise<void> {
  const run = queue.then(write);
  queue = run.catch((err) => console.error('[db] save failed', err));
  return run;
}

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  const client = await new MongoClient(uri, { ignoreUndefined: true }).connect();
  database = client.db(process.env.DB_NAME || 'caterpro');
  await reloadStore();
  await database.collection('users').createIndex({ email: 1 }, { unique: true });
}

// Serverless instances do not share memory, so read the latest data before each request.
export async function reloadStore(): Promise<void> {
  await queue;
  const meta = await database.collection<any>('meta').findOne({ _id: 'app' });
  if (!meta) await saveStore(); // first run: store the starter data
  else {
    store.adminClaimed = meta.adminClaimed;
    for (const name of [...names, 'wishlists']) {
      const docs: any[] = (await database.collection(name).find().toArray()).map(({ _id, ...d }) => d);
      if (name === 'wishlists') store.wishlists = new Map(docs.map((d) => [d.id, new Set<string>(d.packageIds)]));
      else {
        // Newest first, matching how the app adds records.
        docs.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
        (store as any)[name] = docs;
      }
      saved.set(name, new Map(snapshot(name).map((d) => [d.id, JSON.stringify(d)])));
    }
    saved.set('meta', new Map(snapshot('meta').map((d) => [d.id, JSON.stringify(d)])));
  }
}
