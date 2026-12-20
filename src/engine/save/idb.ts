import { decode, encode } from './codec';
import { AccountSaveDef, newAccount, type AccountSave } from './schema';

export interface KV {
  get(key: string): Promise<unknown>;
  set(key: string, v: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

const STORE = 'kv';
/** Storage key of the account save. */
export const ACCOUNT_KEY = 'account';

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function openKV(dbName = 'openascii'): Promise<KV> {
  const open = indexedDB.open(dbName, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await done(open);
  const store = (mode: IDBTransactionMode) => db.transaction(STORE, mode);
  return {
    get: (key) => done(store('readonly').objectStore(STORE).get(key)),
    async set(key, v) {
      const tx = store('readwrite');
      tx.objectStore(STORE).put(v, key);
      await txDone(tx);
    },
    async del(key) {
      const tx = store('readwrite');
      tx.objectStore(STORE).delete(key);
      await txDone(tx);
    },
    async keys(prefix) {
      const all = await done(store('readonly').objectStore(STORE).getAllKeys());
      return all.filter((k): k is string => typeof k === 'string' && k.startsWith(prefix));
    },
  };
}

/** Empty store → fresh account. A corrupt/unknown value rejects with SaveError and is left untouched. */
export async function loadAccount(kv: KV): Promise<AccountSave> {
  const raw = await kv.get(ACCOUNT_KEY);
  if (raw === undefined) return newAccount();
  return decode(AccountSaveDef, raw);
}

export async function saveAccount(kv: KV, a: AccountSave): Promise<void> {
  await kv.set(ACCOUNT_KEY, encode(AccountSaveDef, a));
}
