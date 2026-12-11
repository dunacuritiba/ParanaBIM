/// <reference lib="webworker" />
import { buildGlbFromParsedScene } from './glbCodec';
import { parseIfcBuffer } from './ifcParser';
import type { IfcWorkerOutboundMessage, ParseIfcWorkerRequest } from './workerProtocol';

function collectTransferables(
  batches: Array<{
    positions: Float32Array;
    normals: Float32Array;
    colors: Float32Array;
    indices: Uint32Array;
    edgePositions: Float32Array | null;
  }>,
  glbBytes?: ArrayBuffer
): Transferable[] {
  const transfer: Transferable[] = [];
  for (const b of batches) {
    transfer.push(b.positions.buffer, b.normals.buffer, b.colors.buffer, b.indices.buffer);
    if (b.edgePositions) {
      transfer.push(b.edgePositions.buffer);
    }
  }
  if (glbBytes) {
    transfer.push(glbBytes);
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
        const mappedPct = msg.encodeGlbForCache ? Math.round(percent * 0.9) : percent;
        const progressMsg: IfcWorkerOutboundMessage = {
          type: 'progress',
          taskId: msg.taskId,
          percent: mappedPct,
          stage
        };
        self.postMessage(progressMsg);
      }
    });

    // Libera imediatamente referência ao buffer bruto na mensagem do Worker
    (msg as { buffer?: ArrayBuffer }).buffer = undefined;

    let glbBytes: ArrayBuffer | undefined;
    if (msg.encodeGlbForCache) {
      self.postMessage({
        type: 'progress',
        taskId: msg.taskId,
        percent: 93,
        stage: 'Compactando cache local GLB (Meshopt) no Web Worker...'
      } satisfies IfcWorkerOutboundMessage);

      try {
        const encoded = await buildGlbFromParsedScene(scene);
        glbBytes =
          encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength
            ? (encoded.buffer as ArrayBuffer)
            : (encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer);
        scene.summary.glbByteLength = glbBytes.byteLength;
        scene.summary.sourceFormat = scene.summary.format;
      } catch {
        glbBytes = undefined;
      }
    }

    const resultMsg: IfcWorkerOutboundMessage = {
      type: 'result',
      taskId: msg.taskId,
      scene,
      glbBytes
    };
    self.postMessage(resultMsg, collectTransferables(scene.batches, glbBytes));
  } catch (err) {
    const errMsg: IfcWorkerOutboundMessage = {
      type: 'error',
      taskId: msg.taskId,
      error: err instanceof Error ? err.message : String(err)
    };
    self.postMessage(errMsg);
  }
};
