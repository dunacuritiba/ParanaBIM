/**
 * Optimized BIM Upload Manager:
 * 1) Compresses plain-text STEP .ifc files in the browser via native CompressionStream('gzip').
 * 2) Slices payload into 5 MB chunks (file.slice()) to avoid monolithic POST memory/IO bottlenecks.
 * 3) Coordinates concurrent HTTP chunk PUT requests through a shared bounded pool (max 3 connections)
 *    so Chrome's 6-connection domain limit never saturates UI/scene API requests.
 */
export const CHUNK_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_HTTP_CONCURRENCY = 3;

export class HttpSlotPool {
  constructor(maxConcurrent = MAX_HTTP_CONCURRENCY) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.active = 0;
    this.waiters = [];
  }

  async run(taskFn) {
    if (this.active >= this.maxConcurrent) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await taskFn();
    } finally {
      this.active--;
      if (this.waiters.length > 0) {
        this.waiters.shift()();
      }
    }
  }
}

export async function prepareUploadPayload(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'ifc' && typeof CompressionStream !== 'undefined' && typeof file.stream === 'function') {
    try {
      const compressedStream = file.stream().pipeThrough(new CompressionStream('gzip'));
      const compressedBlob = await new Response(compressedStream).blob();
      if (compressedBlob.size > 0 && compressedBlob.size < file.size) {
        return {
          payloadBlob: compressedBlob,
          compressedCodec: 'gzip',
          originalBytes: file.size,
          transferBytes: compressedBlob.size
        };
      }
    } catch {
      // Fallback safely to uncompressed .ifc if browser stream compression fails
    }
  }

  return {
    payloadBlob: file,
    compressedCodec: null,
    originalBytes: file.size,
    transferBytes: file.size
  };
}

function sendChunkXhr(url, chunkBlob, onByteProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        onByteProgress?.(e.loaded);
      }
    });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onByteProgress?.(chunkBlob.size);
        resolve();
      } else {
        let msg = `Falha no envio do chunk (${xhr.status}).`;
        try {
          const err = JSON.parse(xhr.responseText);
          if (err?.error) msg = err.error;
        } catch {
          // ignore JSON parse error
        }
        reject(new Error(msg));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('Erro de rede ao enviar parte do arquivo.')));
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.send(chunkBlob);
  });
}

export async function uploadFileInChunks(file, httpPool, onProgress) {
  onProgress?.({
    phase: 'compress',
    loaded: 0,
    total: file.size || 1,
    originalBytes: file.size || 1,
    transferBytes: file.size || 1,
    compressedCodec: null,
    completedChunks: 0,
    totalChunks: 1
  });

  const { payloadBlob, compressedCodec, originalBytes, transferBytes } = await prepareUploadPayload(file);
  const totalChunks = Math.max(1, Math.ceil(payloadBlob.size / CHUNK_SIZE_BYTES));

  const initRes = await fetch('/api/uploads/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      totalChunks,
      totalBytes: transferBytes,
      compressedCodec
    })
  });

  if (!initRes.ok) {
    const errBody = await initRes.json().catch(() => null);
    throw new Error(errBody?.error || `Falha ao iniciar upload de "${file.name}".`);
  }

  const { uploadId } = await initRes.json();
  const chunkLoaded = new Array(totalChunks).fill(0);
  let completedChunks = 0;

  const emitTransferProgress = (phase = 'upload') => {
    let loaded = 0;
    for (let i = 0; i < totalChunks; i++) loaded += chunkLoaded[i];
    onProgress?.({
      phase,
      loaded: Math.min(loaded, transferBytes),
      total: Math.max(1, transferBytes),
      originalBytes,
      transferBytes,
      compressedCodec,
      completedChunks,
      totalChunks
    });
  };

  try {
    emitTransferProgress('upload');

    const chunkPromises = Array.from({ length: totalChunks }, (_, idx) =>
      httpPool.run(async () => {
        const start = idx * CHUNK_SIZE_BYTES;
        const end = Math.min(payloadBlob.size, start + CHUNK_SIZE_BYTES);
        const sliceBlob = payloadBlob.slice(start, end);
        await sendChunkXhr(
          `/api/uploads/${encodeURIComponent(uploadId)}/chunks/${idx}`,
          sliceBlob,
          (bytesSent) => {
            chunkLoaded[idx] = bytesSent;
            emitTransferProgress('upload');
          }
        );
        chunkLoaded[idx] = sliceBlob.size;
        completedChunks++;
        emitTransferProgress('upload');
      })
    );

    await Promise.all(chunkPromises);

    emitTransferProgress('server');
    const completeRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST'
    });

    if (!completeRes.ok) {
      const errBody = await completeRes.json().catch(() => null);
      throw new Error(errBody?.detail || errBody?.error || `Falha ao processar "${file.name}" (${completeRes.status}).`);
    }

    const summary = await completeRes.json();
    return {
      summary,
      compressedCodec,
      originalBytes,
      transferBytes,
      totalChunks
    };
  } catch (err) {
    fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}
