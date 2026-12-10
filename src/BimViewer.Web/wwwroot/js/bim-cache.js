/**
 * Persistent Browser IndexedDB Cache for converted ParanaBIM scenes & binary WebGL geometry buffers.
 * Eliminates repeat network downloads when reopening previously loaded IFC/NWC models.
 */
const DB_NAME = 'paranabim_scene_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'models';
const MAX_CACHED_MODELS = 16;

let dbPromise = null;

function openCacheDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('cachedAt', 'cachedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

export async function getCachedModel(id, expectedUploadedAt = null) {
  const db = await openCacheDb();
  if (!db || !id) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const rec = req.result;
        if (!rec || !rec.scenePayload || !(rec.bufferData instanceof ArrayBuffer)) {
          resolve(null);
          return;
        }
        if (expectedUploadedAt && rec.uploadedAt && rec.uploadedAt !== expectedUploadedAt) {
          resolve(null);
          return;
        }
        resolve({ scenePayload: rec.scenePayload, bufferData: rec.bufferData });
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function putCachedModel(id, scenePayload, bufferData) {
  const db = await openCacheDb();
  if (!db || !id || !scenePayload || !(bufferData instanceof ArrayBuffer)) return;

  try {
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        id,
        uploadedAt: scenePayload?.summary?.uploadedAt || null,
        cachedAt: Date.now(),
        scenePayload,
        bufferData
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await pruneOldEntries(db, MAX_CACHED_MODELS);
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export async function deleteCachedModels(ids) {
  const db = await openCacheDb();
  if (!db || !Array.isArray(ids) || ids.length === 0) return;

  try {
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        if (id) store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore cleanup errors cleanly
  }
}

async function pruneOldEntries(db, maxEntries) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - maxEntries;
        if (excess <= 0) {
          resolve();
          return;
        }
        const index = store.index('cachedAt');
        let deleted = 0;
        index.openCursor().onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor && deleted < excess) {
            store.delete(cursor.primaryKey);
            deleted++;
            cursor.continue();
          }
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
