import type { ParsedBimScene } from '../types/bim';
import type { IfcWorkerOutboundMessage, ParseIfcWorkerRequest } from './workerProtocol';

export interface FileParseTaskOptions {
  blockId: string;
  fileName: string;
  fileSizeBytes: number;
  buffer: ArrayBuffer;
  isDemo?: boolean;
  encodeGlbForCache?: boolean;
  onProgress?: (percent: number, stage: string) => void;
}

export interface WorkerParseResult {
  scene: ParsedBimScene;
  glbBytes?: ArrayBuffer;
}

function resolveWasmBaseUrl(): string {
  if (import.meta.env.DEV) {
    return new URL(/* @vite-ignore */ '../../wasm/', import.meta.url).href;
  }
  return new URL(/* @vite-ignore */ '../wasm/', import.meta.url).href;
}

/**
 * Dedicated per-file Web Worker Pool.
 * Strictly guarantees 1 dedicated Web Worker thread processes each file end-to-end
 * (keeping the browser UI thread completely free and preventing geometry corruption).
 */
export class BimFileWorkerPool {
  readonly maxThreads: number;
  private activeCount = 0;
  private nextTaskId = 1;
  private queue: Array<() => void> = [];

  constructor(maxConcurrency?: number) {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    this.maxThreads = maxConcurrency ?? Math.min(Math.max(2, cores), 4);
  }

  get busyThreads(): number {
    return this.activeCount;
  }

  parseFile(options: FileParseTaskOptions): Promise<WorkerParseResult> {
    return new Promise((resolve, reject) => {
      const startTask = () => {
        this.activeCount++;
        const taskId = this.nextTaskId++;
        const worker = new Worker(new URL('./ifcWorker.ts', import.meta.url), { type: 'module' });

        const cleanup = () => {
          worker.terminate();
          this.activeCount = Math.max(0, this.activeCount - 1);
          const next = this.queue.shift();
          if (next) next();
        };

        worker.onmessage = (event: MessageEvent<IfcWorkerOutboundMessage>) => {
          const data = event.data;
          if (!data || data.taskId !== taskId) return;
          if (data.type === 'progress') {
            options.onProgress?.(data.percent, data.stage);
          } else if (data.type === 'result') {
            cleanup();
            resolve({ scene: data.scene, glbBytes: data.glbBytes });
          } else if (data.type === 'error') {
            cleanup();
            reject(new Error(data.error));
          }
        };

        worker.onerror = (ev) => {
          cleanup();
          reject(new Error(ev.message || `Falha na thread de parsing para "${options.fileName}".`));
        };

        const payload: ParseIfcWorkerRequest = {
          type: 'parse_file',
          taskId,
          blockId: options.blockId,
          fileName: options.fileName,
          fileSizeBytes: options.fileSizeBytes,
          isDemo: options.isDemo,
          encodeGlbForCache: options.encodeGlbForCache,
          wasmBaseUrl: resolveWasmBaseUrl(),
          buffer: options.buffer
        };

        worker.postMessage(payload, [options.buffer]);
      };

      if (this.activeCount < this.maxThreads) {
        startTask();
      } else {
        this.queue.push(startTask);
      }
    });
  }
}

export const bimWorkerPool = new BimFileWorkerPool();
