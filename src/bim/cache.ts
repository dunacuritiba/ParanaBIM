import type { CachedModelRecord } from '../types/bim';

const DB_NAME = 'paranabim_react_cache_v1';
const DB_VERSION = 1;
const STORE_SCENES = 'scenes';

class BimCacheService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB indisponível neste navegador.'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SCENES)) {
          const store = db.createObjectStore(STORE_SCENES, { keyPath: 'id' });
          store.createIndex('fingerprint', 'fingerprint', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Falha ao abrir IndexedDB'));
    });
    return this.dbPromise;
  }

  computeFingerprint(fileName: string, sizeBytes: number, lastModified = 0): string {
    return `${fileName.toLowerCase()}::${sizeBytes}::${lastModified}`;
  }

  async findByFingerprint(fingerprint: string): Promise<CachedModelRecord | null> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readonly');
        const index = tx.objectStore(STORE_SCENES).index('fingerprint');
        const req = index.get(fingerprint);
        req.onsuccess = () => resolve((req.result as CachedModelRecord | undefined) || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async getById(id: string): Promise<CachedModelRecord | null> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readonly');
        const req = tx.objectStore(STORE_SCENES).get(id);
        req.onsuccess = () => resolve((req.result as CachedModelRecord | undefined) || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async listRecords(): Promise<Omit<CachedModelRecord, 'scene' | 'glbBytes'>[]> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readonly');
        const req = tx.objectStore(STORE_SCENES).getAll();
        req.onsuccess = () => {
          const items = (req.result as CachedModelRecord[] | undefined) || [];
          resolve(
            items
              .map(({ scene: _s, glbBytes: _g, ...meta }) => meta)
              .sort((a, b) => b.savedAtIso.localeCompare(a.savedAtIso))
          );
        };
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  }

  async putRecord(record: CachedModelRecord): Promise<boolean> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readwrite');
        tx.objectStore(STORE_SCENES).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
    } catch {
      return false;
    }
  }

  async deleteById(id: string): Promise<boolean> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readwrite');
        tx.objectStore(STORE_SCENES).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch {
      return false;
    }
  }

  async clearAll(): Promise<boolean> {
    try {
      const db = await this.open();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_SCENES, 'readwrite');
        tx.objectStore(STORE_SCENES).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch {
      return false;
    }
  }
}

export const bimCache = new BimCacheService();
