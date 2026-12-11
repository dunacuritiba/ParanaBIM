/// <reference lib="webworker" />
import { parseIfcBuffer } from './ifcParser';
import type { IfcWorkerOutboundMessage, ParseIfcWorkerRequest } from './workerProtocol';

function collectTransferables(batches: Array<{
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  edgePositions: Float32Array | null;
}>): Transferable[] {
  const transfer: Transferable[] = [];
  for (const b of batches) {
    transfer.push(b.positions.buffer, b.normals.buffer, b.colors.buffer, b.indices.buffer);
    if (b.edgePositions) {
      transfer.push(b.edgePositions.buffer);
    }
  }
  return transfer;
}

self.onmessage = async (event: MessageEvent<ParseIfcWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'parse_file') return;

  try {
    const scene = await parseIfcBuffer({
      blockId: msg.blockId,
      fileName: msg.fileName,
      fileSizeBytes: msg.fileSizeBytes,
      buffer: msg.buffer,
      isDemo: msg.isDemo,
      wasmBaseUrl: msg.wasmBaseUrl,
      onProgress: (percent, stage) => {
        const progressMsg: IfcWorkerOutboundMessage = {
          type: 'progress',
          taskId: msg.taskId,
          percent,
          stage
        };
        self.postMessage(progressMsg);
      }
    });

    const resultMsg: IfcWorkerOutboundMessage = {
      type: 'result',
      taskId: msg.taskId,
      scene
    };
    self.postMessage(resultMsg, collectTransferables(scene.batches));
  } catch (err) {
    const errMsg: IfcWorkerOutboundMessage = {
      type: 'error',
      taskId: msg.taskId,
      error: err instanceof Error ? err.message : String(err)
    };
    self.postMessage(errMsg);
  }
};
