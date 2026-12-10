/**
 * Per-File Dedicated Web Worker Pool for ParanaBIM.
 * Spawns Web Workers lazily up to maxThreads (1 dedicated worker thread per concurrent file),
 * ensuring each file is processed sequentially on its own isolated thread without cross-thread splitting.
 */
export class BimWorkerPool {
  constructor(maxThreads = 6) {
    const hw = typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 4;
    this.workerSupported = typeof Worker !== 'undefined';
    this.maxThreads = this.workerSupported ? Math.max(2, Math.min(maxThreads, hw)) : 1;
    this.workers = [];
    this.idleWorkers = [];
    this.queue = [];
    this.pendingById = new Map();
    this.nextTaskId = 1;
    this.workerFailed = !this.workerSupported;
  }

  get isMultiThreaded() {
    return !this.workerFailed && this.maxThreads > 1;
  }

  get spawnedCount() {
    return this.workers.length;
  }

  #spawnOneWorker() {
    const w = new Worker('/js/mesh-worker.js?v=10');
    w.onmessage = (e) => this.#onWorkerMessage(w, e.data);
    w.onerror = () => {
      this.workerFailed = true;
      this.#rejectAll(new Error('Web Worker initialization failed'));
    };
    this.workers.push(w);
    return w;
  }

  #acquireWorker() {
    if (this.idleWorkers.length > 0) {
      return this.idleWorkers.pop();
    }
    if (this.workers.length < this.maxThreads) {
      try {
        return this.#spawnOneWorker();
      } catch {
        this.workerFailed = true;
        return null;
      }
    }
    return null;
  }

  run(type, data, transfer = []) {
    if (this.workerFailed) {
      return Promise.reject(new Error('Workers unavailable'));
    }

    return new Promise((resolve, reject) => {
      const id = this.nextTaskId++;
      this.queue.push({ id, type, data, transfer, resolve, reject });
      this.#pump();
    });
  }

  #pump() {
    while (this.queue.length > 0) {
      const worker = this.#acquireWorker();
      if (!worker) break;
      const task = this.queue.shift();
      this.pendingById.set(task.id, { worker, resolve: task.resolve, reject: task.reject });
      try {
        worker.postMessage({ id: task.id, type: task.type, data: task.data }, task.transfer || []);
      } catch (err) {
        this.pendingById.delete(task.id);
        this.idleWorkers.push(worker);
        task.reject(err);
      }
    }
  }

  #onWorkerMessage(worker, msg) {
    const entry = this.pendingById.get(msg.id);
    if (!entry) return;
    this.pendingById.delete(msg.id);
    this.idleWorkers.push(worker);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error || 'Worker task error'));
    }
    this.#pump();
  }

  #rejectAll(err) {
    for (const entry of this.pendingById.values()) {
      entry.reject(err);
    }
    this.pendingById.clear();
    while (this.queue.length > 0) {
      this.queue.shift().reject(err);
    }
  }

  dispose() {
    for (const w of this.workers) {
      w.terminate();
    }
    this.workers = [];
    this.idleWorkers = [];
  }
}
