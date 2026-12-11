import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { buildGlbFromParsedScene } from '../src/bim/glbCodec';
import { parseIfcBuffer } from '../src/bim/ifcParser';
import type { ServerModelInfo } from '../src/types/bim';

export interface ConvertWorkerInput {
  jobId: string;
  modelId: string;
  fileName: string;
  format: string;
  originalBytes: number;
  inputFilePath: string;
  outputGlbPath: string;
}

export type ConvertWorkerMessage =
  | { type: 'progress'; percent: number; stage: string }
  | { type: 'done'; model: ServerModelInfo }
  | { type: 'error'; error: string };

async function run(): Promise<void> {
  const input = workerData as ConvertWorkerInput;
  const startedAt = Date.now();

  const emitProgress = (percent: number, stage: string) => {
    parentPort?.postMessage({
      type: 'progress',
      percent: Math.max(0, Math.min(99, Math.round(percent))),
      stage
    } satisfies ConvertWorkerMessage);
  };

  try {
    emitProgress(5, 'Lendo arquivo IFC no worker dedicado');
    const rawBuf = await fs.promises.readFile(input.inputFilePath);
    const arrayBuffer = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);

    const scene = await parseIfcBuffer({
      blockId: input.modelId,
      fileName: input.fileName,
      fileSizeBytes: input.originalBytes || rawBuf.byteLength,
      buffer: arrayBuffer,
      onProgress: (pct, stage) => {
        // Mapeia 0-100 do parser para 8-78% da conversão no servidor
        emitProgress(8 + (pct / 100) * 70, stage);
      }
    });

    emitProgress(82, 'Quantizando e comprimindo geometria GLB (Meshopt)');
    const glbBytes = await buildGlbFromParsedScene(scene);

    emitProgress(95, 'Gravando arquivo GLB otimizado em disco');
    await fs.promises.mkdir(path.dirname(input.outputGlbPath), { recursive: true });
    const tmpOut = `${input.outputGlbPath}.tmp`;
    await fs.promises.writeFile(tmpOut, glbBytes);
    await fs.promises.rename(tmpOut, input.outputGlbPath);

    // Limpa arquivo temporário bruto após conversão bem-sucedida
    await fs.promises.unlink(input.inputFilePath).catch(() => undefined);

    const originalBytes = input.originalBytes || rawBuf.byteLength;
    const savingsPercent =
      originalBytes > 0
        ? Math.round(((originalBytes - glbBytes.byteLength) / originalBytes) * 1000) / 10
        : 0;

    const modelInfo: ServerModelInfo = {
      id: input.modelId,
      fileName: input.fileName,
      format: input.format,
      originalBytes,
      glbBytes: glbBytes.byteLength,
      savingsPercent,
      elementCount: scene.summary.elementCount,
      elementsWithGeometry: scene.summary.elementsWithGeometry,
      triangleCount: scene.summary.triangleCount,
      createdAtIso: new Date().toISOString(),
      durationMs: Math.max(1, Date.now() - startedAt)
    };

    parentPort?.postMessage({
      type: 'done',
      model: modelInfo
    } satisfies ConvertWorkerMessage);
  } catch (err) {
    parentPort?.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : String(err)
    } satisfies ConvertWorkerMessage);
  }
}

void run();
