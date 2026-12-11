import type { ServerModelInfo } from '../types/bim';

const CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB por chunk
const MAX_CONCURRENT_CHUNKS = 3;

export interface BackendHealthInfo {
  ok: boolean;
  service: string;
  maxWorkers: number;
  maxThreadsPerFile: number;
  activeWorkers: number;
  queuedJobs: number;
  modelsCount: number;
}

interface JobPollResponse {
  id: string;
  modelId: string;
  fileName: string;
  format: string;
  originalBytes: number;
  status: 'queued' | 'converting' | 'done' | 'error';
  percent: number;
  stage: string;
  model?: ServerModelInfo;
  error?: string;
}

function resolveApiBase(): string | null {
  const configured = (import.meta.env.VITE_BIM_API_URL as string | undefined)?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.onrender.com') ||
      import.meta.env.VITE_SAME_ORIGIN_API === 'true'
    ) {
      return '';
    }
  }
  return null;
}

async function tryGzipCompressBlob(
  fileName: string,
  rawBuffer: ArrayBuffer
): Promise<{ payload: Blob; gzipped: boolean }> {
  const rawBlob = new Blob([rawBuffer], { type: 'application/octet-stream' });
  const isAsciiIfc = fileName.toLowerCase().endsWith('.ifc');

  if (!isAsciiIfc || typeof CompressionStream === 'undefined') {
    return { payload: rawBlob, gzipped: false };
  }

  try {
    const compressedStream = rawBlob.stream().pipeThrough(new CompressionStream('gzip'));
    const compressedBlob = await new Response(compressedStream).blob();
    if (compressedBlob.size > 0 && compressedBlob.size < rawBlob.size) {
      return { payload: compressedBlob, gzipped: true };
    }
  } catch {
    // Fallback para upload sem gzip
  }

  return { payload: rawBlob, gzipped: false };
}

export async function checkBackendHealth(timeoutMs?: number): Promise<BackendHealthInfo | null> {
  const apiBase = resolveApiBase();
  if (apiBase === null) return null;

  const isRemoteHost =
    apiBase.length > 0 ||
    (typeof window !== 'undefined' && window.location.hostname.endsWith('.onrender.com'));
  const resolvedTimeout = timeoutMs ?? (isRemoteHost ? 6000 : 1500);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), resolvedTimeout);
  try {
    const res = await fetch(`${apiBase}/api/health`, {
      method: 'GET',
      signal: ctrl.signal,
      cache: 'no-store'
    });
    if (!res.ok) return null;
    const json = (await res.json()) as BackendHealthInfo;
    return json?.ok ? json : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function listServerModels(): Promise<ServerModelInfo[]> {
  const apiBase = resolveApiBase();
  if (apiBase === null) return [];
  try {
    const res = await fetch(`${apiBase}/api/models`, { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: ServerModelInfo[] };
    return Array.isArray(data.models) ? data.models : [];
  } catch {
    return [];
  }
}

export async function downloadServerGlbBytes(modelId: string): Promise<ArrayBuffer> {
  const apiBase = resolveApiBase();
  if (apiBase === null) {
    throw new Error('Backend conversor indisponível neste host.');
  }
  const res = await fetch(`${apiBase}/api/models/${encodeURIComponent(modelId)}/model.glb`);
  if (!res.ok) {
    throw new Error(`Falha ao baixar GLB convertido (${res.status}).`);
  }
  return res.arrayBuffer();
}

export async function deleteServerModel(modelId: string): Promise<boolean> {
  const apiBase = resolveApiBase();
  if (apiBase === null) return false;
  try {
    const res = await fetch(`${apiBase}/api/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE'
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function uploadAndConvertToGlbOnBackend(params: {
  fileName: string;
  fileSizeBytes: number;
  buffer: ArrayBuffer;
  onProgress: (percent: number, stage: string) => void;
}): Promise<{ glbBytes: ArrayBuffer; modelInfo: ServerModelInfo }> {
  const apiBase = resolveApiBase();
  if (apiBase === null) {
    throw new Error('Backend conversor não configurado neste ambiente.');
  }

  params.onProgress(6, 'Comprimindo IFC em Gzip no navegador...');
  const { payload, gzipped } = await tryGzipCompressBlob(params.fileName, params.buffer);
  const totalChunks = Math.max(1, Math.ceil(payload.size / CHUNK_SIZE_BYTES));

  const compRatioText =
    gzipped && params.fileSizeBytes > 0
      ? ` (Gzip -${Math.max(1, Math.round((1 - payload.size / params.fileSizeBytes) * 100))}%)`
      : '';
  params.onProgress(12, `Iniciando upload em ${totalChunks} chunk(s)${compRatioText}...`);

  const initRes = await fetch(`${apiBase}/api/uploads/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: params.fileName,
      fileSizeBytes: params.fileSizeBytes || params.buffer.byteLength,
      totalChunks,
      gzipped
    })
  });
  if (!initRes.ok) {
    const errJson = (await initRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error || `Erro ao iniciar upload (${initRes.status}).`);
  }

  const { uploadId } = (await initRes.json()) as { uploadId: string };

  let uploadedChunks = 0;
  let nextChunkIdx = 0;
  const concurrency = Math.min(MAX_CONCURRENT_CHUNKS, totalChunks);

  const runWorkerLoop = async () => {
    while (true) {
      const idx = nextChunkIdx++;
      if (idx >= totalChunks) return;

      const start = idx * CHUNK_SIZE_BYTES;
      const end = Math.min(payload.size, start + CHUNK_SIZE_BYTES);
      const slice = payload.slice(start, end);

      const chunkRes = await fetch(
        `${apiBase}/api/uploads/${encodeURIComponent(uploadId)}/chunk/${idx}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: slice
        }
      );
      if (!chunkRes.ok) {
        const errJson = (await chunkRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `Falha no envio do chunk ${idx + 1}/${totalChunks}.`);
      }

      uploadedChunks++;
      const uploadPct = 14 + Math.round((uploadedChunks / totalChunks) * 26);
      params.onProgress(
        uploadPct,
        `Enviando chunks${compRatioText}: ${uploadedChunks}/${totalChunks}`
      );
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorkerLoop()));

  params.onProgress(42, 'Montando arquivo e abrindo thread de conversão GLB no servidor...');
  const completeRes = await fetch(
    `${apiBase}/api/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: 'POST' }
  );
  if (!completeRes.ok) {
    const errJson = (await completeRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error || `Falha ao finalizar upload (${completeRes.status}).`);
  }

  const { jobId } = (await completeRes.json()) as { jobId: string; modelId: string };

  let completedModel: ServerModelInfo | null = null;
  while (!completedModel) {
    await new Promise((r) => setTimeout(r, 220));
    const pollRes = await fetch(`${apiBase}/api/jobs/${encodeURIComponent(jobId)}`, {
      cache: 'no-store'
    });
    if (!pollRes.ok) {
      throw new Error(`Falha ao consultar conversão no servidor (${pollRes.status}).`);
    }
    const job = (await pollRes.json()) as JobPollResponse;
    if (job.status === 'error') {
      throw new Error(job.error || 'Erro ao converter IFC para GLB no servidor.');
    }
    if (job.status === 'done' && job.model) {
      completedModel = job.model;
      break;
    }
    const mappedPct = 44 + Math.round((job.percent / 100) * 44);
    params.onProgress(mappedPct, job.stage || 'Convertendo IFC -> GLB Meshopt...');
  }

  params.onProgress(90, `Baixando GLB otimizado (${(completedModel.glbBytes / 1024).toFixed(0)} KB)...`);
  const glbBytes = await downloadServerGlbBytes(completedModel.id);
  params.onProgress(95, 'Carregando malhas comprimidas direto na GPU...');

  return {
    glbBytes,
    modelInfo: completedModel
  };
}
