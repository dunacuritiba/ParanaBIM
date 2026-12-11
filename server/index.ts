import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { ServerModelInfo } from '../src/types/bim';
import type { ConvertWorkerInput, ConvertWorkerMessage } from './convertWorker';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 5178);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const MODELS_DIR = path.join(DATA_DIR, 'models');
const MODELS_INDEX_PATH = path.join(MODELS_DIR, 'index.json');
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

const TOTAL_RAM_MB = Math.round(os.totalmem() / (1024 * 1024));
const DEFAULT_MAX_WORKERS =
  process.env.RENDER || TOTAL_RAM_MB <= 1024
    ? 1
    : Math.max(1, Math.min(4, os.cpus().length || 2));
const MAX_WORKERS = Math.max(
  1,
  Math.min(4, Number(process.env.MAX_WORKERS) || DEFAULT_MAX_WORKERS)
);

interface UploadSessionMeta {
  uploadId: string;
  fileName: string;
  fileSizeBytes: number;
  totalChunks: number;
  gzipped: boolean;
  receivedChunks: number[];
  createdAtIso: string;
}

interface ConversionJobState {
  id: string;
  modelId: string;
  fileName: string;
  format: string;
  originalBytes: number;
  inputFilePath: string;
  outputGlbPath: string;
  status: 'queued' | 'converting' | 'done' | 'error';
  percent: number;
  stage: string;
  model?: ServerModelInfo;
  error?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '');
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw || 'modelo.ifc').replace(/[<>:"/\\|?*]/g, '_');
  return base || 'modelo.ifc';
}

function padChunkIndex(idx: number): string {
  return String(idx).padStart(6, '0');
}

async function ensureStorageDirs(): Promise<void> {
  await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
  await fs.promises.mkdir(MODELS_DIR, { recursive: true });
}

async function readModelsIndex(): Promise<ServerModelInfo[]> {
  try {
    const raw = await fs.promises.readFile(MODELS_INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw) as ServerModelInfo[];
    if (!Array.isArray(parsed)) return [];
    const verified: ServerModelInfo[] = [];
    for (const item of parsed) {
      const glbPath = path.join(MODELS_DIR, `${sanitizeId(item.id)}.glb`);
      if (fs.existsSync(glbPath)) {
        verified.push(item);
      }
    }
    return verified.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  } catch {
    return [];
  }
}

let indexWriteChain: Promise<void> = Promise.resolve();

function updateModelsIndex(mutator: (current: ServerModelInfo[]) => ServerModelInfo[]): Promise<ServerModelInfo[]> {
  const run = indexWriteChain.then(async () => {
    const current = await readModelsIndex();
    const next = mutator(current);
    const tmpPath = `${MODELS_INDEX_PATH}.tmp`;
    await fs.promises.writeFile(tmpPath, JSON.stringify(next, null, 2), 'utf8');
    await fs.promises.rename(tmpPath, MODELS_INDEX_PATH);
    return next;
  });
  indexWriteChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

const jobs = new Map<string, ConversionJobState>();
const jobQueue: string[] = [];
let activeWorkers = 0;

function resolveWorkerEntryUrl(): URL {
  const ext = __filename.endsWith('.ts') ? '.ts' : '.js';
  return new URL(`./convertWorker${ext}`, import.meta.url);
}

function pumpConversionQueue(): void {
  while (activeWorkers < MAX_WORKERS && jobQueue.length > 0) {
    const jobId = jobQueue.shift()!;
    const job = jobs.get(jobId);
    if (!job) continue;

    activeWorkers++;
    job.status = 'converting';
    job.percent = 2;
    job.stage = 'Iniciando thread dedicada para o arquivo';
    job.updatedAtIso = new Date().toISOString();

    const workerData: ConvertWorkerInput = {
      jobId: job.id,
      modelId: job.modelId,
      fileName: job.fileName,
      format: job.format,
      originalBytes: job.originalBytes,
      inputFilePath: job.inputFilePath,
      outputGlbPath: job.outputGlbPath
    };

    const worker = new Worker(resolveWorkerEntryUrl(), { workerData });

    const releaseWorkerSlot = () => {
      activeWorkers = Math.max(0, activeWorkers - 1);
      pumpConversionQueue();
    };

    worker.on('message', (msg: ConvertWorkerMessage) => {
      const target = jobs.get(jobId);
      if (!target) return;
      target.updatedAtIso = new Date().toISOString();

      if (msg.type === 'progress') {
        target.percent = msg.percent;
        target.stage = msg.stage;
      } else if (msg.type === 'done') {
        target.status = 'done';
        target.percent = 100;
        target.stage = 'GLB Meshopt pronto para carregamento em GPU';
        target.model = msg.model;
        void updateModelsIndex((list) => [
          msg.model,
          ...list.filter((item) => item.id !== msg.model.id)
        ]);
        void fs.promises.rm(path.dirname(target.inputFilePath), { recursive: true, force: true }).catch(() => undefined);
      } else if (msg.type === 'error') {
        target.status = 'error';
        target.error = msg.error;
        target.stage = 'Falha na conversão GLB';
        void fs.promises.rm(path.dirname(target.inputFilePath), { recursive: true, force: true }).catch(() => undefined);
      }
    });

    worker.on('error', (err: unknown) => {
      const target = jobs.get(jobId);
      if (target && target.status !== 'done') {
        target.status = 'error';
        target.error = err instanceof Error ? err.message : String(err);
        target.stage = 'Erro na thread de conversão';
        target.updatedAtIso = new Date().toISOString();
      }
      void fs.promises.rm(path.dirname(job.inputFilePath), { recursive: true, force: true }).catch(() => undefined);
    });

    worker.on('exit', (code) => {
      const target = jobs.get(jobId);
      if (target && target.status === 'converting') {
        target.status = 'error';
        target.error = `Worker finalizado inesperadamente (código ${code}).`;
        target.stage = 'Erro na thread de conversão';
        target.updatedAtIso = new Date().toISOString();
        void fs.promises.rm(path.dirname(target.inputFilePath), { recursive: true, force: true }).catch(() => undefined);
      }
      releaseWorkerSlot();
    });
  }
}

async function assembleChunksToFile(
  chunksDir: string,
  totalChunks: number,
  destPath: string,
  gzipped: boolean
): Promise<void> {
  const combinedTmp = `${destPath}.gzpart`;
  const targetForRaw = gzipped ? combinedTmp : destPath;

  const outStream = fs.createWriteStream(targetForRaw);
  try {
    for (let i = 0; i < totalChunks; i++) {
      const chunkPath = path.join(chunksDir, `chunk_${padChunkIndex(i)}.bin`);
      await pipeline(fs.createReadStream(chunkPath), outStream, { end: false });
    }
    outStream.end();
    await new Promise<void>((resolve, reject) => {
      outStream.once('finish', () => resolve());
      outStream.once('error', reject);
    });

    if (gzipped) {
      await pipeline(
        fs.createReadStream(combinedTmp),
        zlib.createGunzip(),
        fs.createWriteStream(destPath)
      );
      await fs.promises.unlink(combinedTmp).catch(() => undefined);
    }
  } catch (err) {
    outStream.destroy();
    await fs.promises.unlink(combinedTmp).catch(() => undefined);
    await fs.promises.unlink(destPath).catch(() => undefined);
    throw err;
  }
}

async function createServerApp() {
  await ensureStorageDirs();

  const app = express();

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', async (_req, res) => {
    const models = await readModelsIndex();
    res.json({
      ok: true,
      service: 'paranabim-converter',
      maxWorkers,
      maxThreadsPerFile: 1,
      activeWorkers,
      queuedJobs: jobQueue.length,
      modelsCount: models.length
    });
  });

  app.post('/api/uploads/init', async (req, res) => {
    try {
      const fileName = sanitizeFileName(String(req.body?.fileName || 'modelo.ifc'));
      const ext = path.extname(fileName).toLowerCase();
      if (!['.ifc', '.ifczip'].includes(ext)) {
        res.status(400).json({ error: 'Formato não suportado para conversão no servidor. Envie .IFC ou .IFCZIP.' });
        return;
      }

      const fileSizeBytes = Math.max(0, Number(req.body?.fileSizeBytes) || 0);
      const totalChunks = Math.max(1, Number(req.body?.totalChunks) || 1);
      const gzipped = Boolean(req.body?.gzipped);
      const uploadId = `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

      const sessionDir = path.join(UPLOADS_DIR, uploadId);
      const chunksDir = path.join(sessionDir, 'chunks');
      await fs.promises.mkdir(chunksDir, { recursive: true });

      const meta: UploadSessionMeta = {
        uploadId,
        fileName,
        fileSizeBytes,
        totalChunks,
        gzipped,
        receivedChunks: [],
        createdAtIso: new Date().toISOString()
      };
      await fs.promises.writeFile(path.join(sessionDir, 'meta.json'), JSON.stringify(meta), 'utf8');

      res.json({ uploadId, maxConcurrentChunks: 3 });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put(
    '/api/uploads/:uploadId/chunk/:index',
    express.raw({ type: 'application/octet-stream', limit: '32mb' }),
    async (req, res) => {
      try {
        const uploadId = sanitizeId(String(req.params.uploadId || ''));
        const idx = Number(req.params.index);
        if (!uploadId || !Number.isInteger(idx) || idx < 0) {
          res.status(400).json({ error: 'Parâmetros de chunk inválidos.' });
          return;
        }

        const sessionDir = path.join(UPLOADS_DIR, uploadId);
        const chunksDir = path.join(sessionDir, 'chunks');
        if (!fs.existsSync(chunksDir)) {
          res.status(404).json({ error: 'Sessão de upload não encontrada.' });
          return;
        }

        const body = req.body as Buffer;
        if (!Buffer.isBuffer(body)) {
          res.status(400).json({ error: 'Payload binário esperado.' });
          return;
        }

        const chunkPath = path.join(chunksDir, `chunk_${padChunkIndex(idx)}.bin`);
        await fs.promises.writeFile(chunkPath, body);

        res.json({ ok: true, index: idx, bytesReceived: body.byteLength });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.post('/api/uploads/:uploadId/complete', async (req, res) => {
    try {
      const uploadId = sanitizeId(String(req.params.uploadId || ''));
      const sessionDir = path.join(UPLOADS_DIR, uploadId);
      const metaPath = path.join(sessionDir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        res.status(404).json({ error: 'Sessão de upload não encontrada.' });
        return;
      }

      const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8')) as UploadSessionMeta;
      const chunksDir = path.join(sessionDir, 'chunks');

      for (let i = 0; i < meta.totalChunks; i++) {
        const chunkPath = path.join(chunksDir, `chunk_${padChunkIndex(i)}.bin`);
        if (!fs.existsSync(chunkPath)) {
          res.status(400).json({ error: `Chunk ${i + 1}/${meta.totalChunks} ausente.` });
          return;
        }
      }

      const ext = path.extname(meta.fileName).toLowerCase();
      const format = ext === '.ifczip' ? 'IFCZIP' : 'IFC';
      const modelId = `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

      const assembledPath = path.join(sessionDir, `assembled_${meta.fileName}`);
      await assembleChunksToFile(chunksDir, meta.totalChunks, assembledPath, meta.gzipped);
      await fs.promises.rm(chunksDir, { recursive: true, force: true }).catch(() => undefined);

      const outputGlbPath = path.join(MODELS_DIR, `${modelId}.glb`);
      const nowIso = new Date().toISOString();
      const job: ConversionJobState = {
        id: jobId,
        modelId,
        fileName: meta.fileName,
        format,
        originalBytes: meta.fileSizeBytes || fs.statSync(assembledPath).size,
        inputFilePath: assembledPath,
        outputGlbPath,
        status: 'queued',
        percent: 1,
        stage: 'Na fila para conversão em thread dedicada',
        createdAtIso: nowIso,
        updatedAtIso: nowIso
      };

      jobs.set(jobId, job);
      jobQueue.push(jobId);
      pumpConversionQueue();

      res.json({ jobId, modelId, status: job.status });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/jobs/:jobId', (req, res) => {
    const jobId = sanitizeId(String(req.params.jobId || ''));
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Job de conversão não encontrado.' });
      return;
    }
    res.json({
      id: job.id,
      modelId: job.modelId,
      fileName: job.fileName,
      format: job.format,
      originalBytes: job.originalBytes,
      status: job.status,
      percent: job.percent,
      stage: job.stage,
      model: job.model,
      error: job.error
    });
  });

  app.get('/api/models', async (_req, res) => {
    const models = await readModelsIndex();
    res.json({ models });
  });

  app.get('/api/models/:modelId/model.glb', async (req, res) => {
    const modelId = sanitizeId(String(req.params.modelId || ''));
    const glbPath = path.join(MODELS_DIR, `${modelId}.glb`);
    if (!fs.existsSync(glbPath)) {
      res.status(404).json({ error: 'Arquivo GLB não encontrado.' });
      return;
    }

    const models = await readModelsIndex();
    const meta = models.find((m) => m.id === modelId);
    const downloadBaseName = (meta?.fileName || modelId).replace(/\.[^.]+$/, '') + '.glb';
    const stat = await fs.promises.stat(glbPath);

    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `inline; filename="${downloadBaseName}"`);
    res.setHeader('Cache-Control', 'public, max-age=86400');

    fs.createReadStream(glbPath).pipe(res);
  });

  app.delete('/api/models/:modelId', async (req, res) => {
    const modelId = sanitizeId(String(req.params.modelId || ''));
    const glbPath = path.join(MODELS_DIR, `${modelId}.glb`);
    await fs.promises.unlink(glbPath).catch(() => undefined);
    await updateModelsIndex((list) => list.filter((item) => item.id !== modelId));
    res.json({ ok: true, id: modelId });
  });

  if (fs.existsSync(DIST_DIR)) {
    app.use(
      express.static(DIST_DIR, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.wasm')) {
            res.setHeader('Content-Type', 'application/wasm');
          }
        }
      })
    );

    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  return app;
}

const maxWorkers = MAX_WORKERS;

createServerApp()
  .then((app) => {
    app.listen(PORT, HOST, () => {
      console.log(
        `[ParanaBIM Converter] Servidor GLB/Meshopt online em http://${HOST}:${PORT} (${MAX_WORKERS} workers máx, 1 thread/arquivo)`
      );
    });
  })
  .catch((err) => {
    console.error('[ParanaBIM Converter] Falha ao iniciar servidor:', err);
    process.exit(1);
  });
