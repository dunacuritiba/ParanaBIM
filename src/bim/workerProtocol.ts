import type { ParsedBimScene } from '../types/bim';

export interface ParseIfcWorkerRequest {
  type: 'parse_file';
  taskId: number;
  blockId: string;
  fileName: string;
  fileSizeBytes: number;
  isDemo?: boolean;
  encodeGlbForCache?: boolean;
  wasmBaseUrl: string;
  buffer: ArrayBuffer;
}

export type IfcWorkerOutboundMessage =
  | {
      type: 'progress';
      taskId: number;
      percent: number;
      stage: string;
    }
  | {
      type: 'result';
      taskId: number;
      scene: ParsedBimScene;
      glbBytes?: ArrayBuffer;
    }
  | {
      type: 'error';
      taskId: number;
      error: string;
    };
