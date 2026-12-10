import { initTheme } from '/js/theme.js?v=10';
import { BimViewer3D } from '/js/viewer3d.js?v=10';
import { BimUiPanels } from '/js/ui-panels.js?v=10';
import { CalcToolbox } from '/js/calc-toolbox.js?v=10';
import { GeminiAssistant } from '/js/gemini-assistant.js?v=10';
import { getCachedModel, putCachedModel, deleteCachedModels } from '/js/bim-cache.js?v=10';
import { HttpSlotPool, uploadFileInChunks, MAX_HTTP_CONCURRENCY } from '/js/upload-manager.js?v=10';

const sharedUploadHttpPool = new HttpSlotPool(MAX_HTTP_CONCURRENCY);
const blockLoadSource = new Map();

const ACTIVE_BLOCKS_KEY = 'paranabim-active-blocks';
const LEGACY_BLOCKS_KEY = 'bimforge-active-blocks';

const canvas = document.getElementById('bim-canvas');
const modelSelect = document.getElementById('model-select');
const libraryCountBadge = document.getElementById('library-count-badge');
const libraryTbody = document.getElementById('library-tbody');
const libraryDialog = document.getElementById('library-dialog');
const confirmDeleteDialog = document.getElementById('confirm-delete-dialog');
const confirmDeleteMessage = document.getElementById('confirm-delete-message');
const chkLibSelectAll = document.getElementById('chk-lib-select-all');
const btnLibDeleteChecked = document.getElementById('btn-lib-delete-checked');
const fileInput = document.getElementById('bim-file-input');
const emptyOverlay = document.getElementById('empty-overlay');
const dragOverlay = document.getElementById('drag-overlay');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');
const loadingDetail = document.getElementById('loading-detail');
const loadingPercent = document.getElementById('loading-percent');
const loadingProgress = document.getElementById('loading-progress');
const statusFile = document.getElementById('status-file');
const statusMode = document.getElementById('status-mode');
const statusStats = document.getElementById('status-stats');

let uiPanels;
let calcToolbox;
let geminiAssistant;
let serverModelsCache = [];
let pendingDeleteIds = [];

const viewer = new BimViewer3D(canvas, {
  onElementSelected: (compositeId) => {
    uiPanels?.renderInspector(compositeId);
  },
  onMeasured: (result) => {
    calcToolbox?.handleMeasurementResult(result);
  },
  onPerformanceModeChanged: ({ lightweight, shadows, edges }) => {
    document.getElementById('btn-lightweight')?.setAttribute('aria-pressed', String(lightweight));
    document.getElementById('btn-shadows')?.setAttribute('aria-pressed', String(shadows));
    document.getElementById('btn-edges')?.setAttribute('aria-pressed', String(edges));
  },
  onClipAxesChanged: (axesState, axisBounds, clipValues) => {
    uiPanels?.syncClipAxesUi(axesState, axisBounds, clipValues);
  },
  onPickClipPlaneModeChanged: (active) => {
    if (active && calcToolbox?.isOpen) {
      calcToolbox.close();
    }
    uiPanels?.syncPickClipModeUi(active);
  }
});

calcToolbox = new CalcToolbox(viewer);

uiPanels = new BimUiPanels(viewer, {
  onSceneChanged: (agg) => updateStatusBar(agg),
  onTreeElementPicked: (compositeId) => {
    if (calcToolbox.isOpen && calcToolbox.activeTool === 'element') {
      const res = viewer.measureElement(compositeId);
      if (res) calcToolbox.handleMeasurementResult(res);
    }
  },
  onRemoveBlock: (blockId) => {
    viewer.removeBlock(blockId, true);
    persistActiveBlocks();
    uiPanels.refreshScene();
    renderLibraryTable();
    if (viewer.blockOrder.length === 0) {
      emptyOverlay.hidden = false;
      uiPanels.setFloorHudVisible(false);
    } else {
      viewer.fitToModel();
    }
  },
  onDeleteModel: (blockId, fileName) => {
    requestDeleteModels([blockId], `O arquivo "${fileName}" será excluído permanentemente do servidor ParanaBIM.`);
  }
});

geminiAssistant = new GeminiAssistant(viewer, uiPanels, calcToolbox, {
  onViewModeChanged: (mode) => setViewModeUi(mode)
});

initTheme((theme) => viewer.setTheme(theme));

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function setLoading(isLoading, message = 'Processando arquivo BIM...', detail = '', percent = null) {
  loadingText.textContent = message;
  loadingDetail.textContent = detail;

  if (percent == null) {
    loadingProgress.removeAttribute('value');
    loadingPercent.textContent = '...';
  } else {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    loadingProgress.value = clamped;
    loadingProgress.textContent = `${clamped}%`;
    loadingPercent.textContent = `${clamped}%`;
  }

  loadingOverlay.hidden = !isLoading;
}

function persistActiveBlocks() {
  try {
    localStorage.setItem(ACTIVE_BLOCKS_KEY, JSON.stringify(viewer.blockOrder));
  } catch {
    // Ignore storage quota issues
  }
}

function updateStatusBar(agg) {
  if (!agg || agg.totalBlocks === 0) {
    statusFile.textContent = 'Pronto para carregar um ou mais arquivos .ifc ou .nwc';
    statusStats.textContent = `0 blocos • 0 elementos • 0 triângulos • 1 thread/arquivo (máx. ${viewer.maxFileThreads})`;
    return;
  }

  const names = viewer.blockOrder
    .map(id => viewer.blocks.get(id)?.fileName)
    .filter(Boolean);

  statusFile.textContent = names.length === 1
    ? names[0]
    : `${names.length} blocos carregados (${names.slice(0, 2).join(' + ')}${names.length > 2 ? '…' : ''})`;

  const activeThreads = Math.max(1, viewer.threadCount || 1);
  const allFromCache = viewer.blockOrder.length > 0 && viewer.blockOrder.every(id => blockLoadSource.get(id) === 'IndexedDB');
  const anyFromCache = viewer.blockOrder.some(id => blockLoadSource.get(id) === 'IndexedDB');
  const cacheLabel = allFromCache ? ' • Cache IndexedDB' : (anyFromCache ? ' • Cache parcial' : '');
  statusStats.textContent =
    `${agg.visibleBlocks}/${agg.totalBlocks} blocos visíveis • ${agg.elementsWithGeometry} elementos • ${agg.triangleCount.toLocaleString('pt-BR')} triângulos • 1 thread/arquivo (${activeThreads}/${viewer.maxFileThreads} workers)${cacheLabel}`;
}

async function refreshModelLibrary(selectedId = null) {
  const res = await fetch('/api/models');
  if (!res.ok) return [];
  const list = await res.json();
  serverModelsCache = Array.isArray(list) ? list : [];

  if (libraryCountBadge) {
    libraryCountBadge.textContent = String(serverModelsCache.length);
  }

  modelSelect.replaceChildren();
  if (serverModelsCache.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Biblioteca vazia';
    modelSelect.appendChild(opt);
    renderLibraryTable();
    return serverModelsCache;
  }

  for (const m of serverModelsCache) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = `[${m.format}] ${m.fileName}`;
    if (selectedId && m.id === selectedId) {
      opt.selected = true;
    }
    modelSelect.appendChild(opt);
  }

  renderLibraryTable();
  return serverModelsCache;
}

function renderLibraryTable() {
  if (!libraryTbody) return;
  libraryTbody.replaceChildren();
  if (chkLibSelectAll) chkLibSelectAll.checked = false;

  if (serverModelsCache.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'empty-hint';
    td.textContent = 'Nenhum arquivo armazenado no servidor.';
    tr.appendChild(td);
    libraryTbody.appendChild(tr);
    if (btnLibDeleteChecked) btnLibDeleteChecked.disabled = true;
    return;
  }

  for (const m of serverModelsCache) {
    const tr = document.createElement('tr');
    const isLoaded = viewer.blocks.has(m.id);

    const tdChk = document.createElement('td');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'lib-row-chk';
    chk.value = m.id;
    chk.setAttribute('aria-label', `Selecionar ${m.fileName}`);
    chk.addEventListener('change', syncLibCheckedState);
    tdChk.appendChild(chk);

    const thFile = document.createElement('th');
    thFile.scope = 'row';
    thFile.textContent = m.fileName;

    const tdFmt = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = 'format-pill';
    pill.textContent = m.format;
    tdFmt.appendChild(pill);

    const tdStats = document.createElement('td');
    tdStats.textContent = `${m.elementsWithGeometry} elem • ${Number(m.triangleCount).toLocaleString('pt-BR')} tri`;

    const tdStatus = document.createElement('td');
    tdStatus.textContent = isLoaded ? 'Aberto na cena' : 'Salvo em disco';

    const tdActs = document.createElement('td');
    tdActs.className = 'tbl-actions-cell';

    if (!isLoaded) {
      const btnLoad = document.createElement('button');
      btnLoad.type = 'button';
      btnLoad.className = 'mini-btn';
      btnLoad.textContent = '+ Abrir';
      btnLoad.addEventListener('click', async () => {
        libraryDialog?.close();
        try {
          await fetchAndAddBlock(m.id, true);
        } catch (err) {
          alert(err.message || 'Erro ao abrir modelo.');
        } finally {
          setLoading(false);
        }
      });
      tdActs.appendChild(btnLoad);
    }

    const dlLink = document.createElement('a');
    dlLink.className = 'mini-btn';
    dlLink.href = `/api/models/${encodeURIComponent(m.id)}/download`;
    dlLink.textContent = '⬇';
    dlLink.title = 'Baixar arquivo original';
    dlLink.setAttribute('aria-label', `Baixar ${m.fileName}`);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'mini-btn mini-btn-danger';
    btnDel.textContent = '🗑';
    btnDel.title = 'Excluir arquivo permanentemente do servidor';
    btnDel.setAttribute('aria-label', `Excluir ${m.fileName} do servidor`);
    btnDel.addEventListener('click', () => {
      requestDeleteModels([m.id], `O arquivo "${m.fileName}" será excluído permanentemente do servidor.`);
    });

    tdActs.append(dlLink, btnDel);
    tr.append(tdChk, thFile, tdFmt, tdStats, tdStatus, tdActs);
    libraryTbody.appendChild(tr);
  }
  syncLibCheckedState();
}

function syncLibCheckedState() {
  const checked = Array.from(document.querySelectorAll('.lib-row-chk:checked'));
  if (btnLibDeleteChecked) {
    btnLibDeleteChecked.disabled = checked.length === 0;
    btnLibDeleteChecked.textContent = checked.length > 0
      ? `🗑 Excluir (${checked.length})`
      : '🗑 Excluir Selecionados';
  }
}

function requestDeleteModels(ids, message) {
  const cleanIds = (ids || []).filter(Boolean);
  if (cleanIds.length === 0) return;
  pendingDeleteIds = cleanIds;
  if (confirmDeleteMessage) {
    confirmDeleteMessage.textContent = message;
  }
  if (confirmDeleteDialog) {
    confirmDeleteDialog.returnValue = '';
    confirmDeleteDialog.showModal();
  }
}

async function executeDeleteModels(ids) {
  if (!ids || ids.length === 0) return;
  try {
    const res = await fetch('/api/models/delete-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    if (!res.ok) throw new Error('Falha ao excluir arquivos do servidor.');

    let removedFromScene = false;
    for (const id of ids) {
      blockLoadSource.delete(id);
      if (viewer.blocks.has(id)) {
        viewer.removeBlock(id, false);
        removedFromScene = true;
      }
    }
    deleteCachedModels(ids).catch(() => {});

    if (removedFromScene) {
      persistActiveBlocks();
      viewer.refreshVisualState();
      if (viewer.blockOrder.length > 0) {
        viewer.fitToModel();
      } else {
        emptyOverlay.hidden = false;
        uiPanels.setFloorHudVisible(false);
      }
    }

    uiPanels.refreshScene();
    await refreshModelLibrary();
  } catch (err) {
    alert(err.message || 'Erro ao excluir arquivo do servidor.');
  }
}

async function downloadBufferWithProgress(url, fileName, showProgress = true) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error('Falha ao baixar buffer de malhas.');
  }

  const contentLength = Number(res.headers.get('Content-Length') || '0');
  if (!res.body || !contentLength || !showProgress) {
    return await res.arrayBuffer();
  }

  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    const pct = Math.round((received / contentLength) * 100);
    setLoading(
      true,
      `Carregando malhas 3D: "${fileName}"`,
      `${formatBytes(received)} / ${formatBytes(contentLength)}`,
      pct
    );
  }

  const combined = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

async function fetchAndAddBlock(id, fitAfter = true, showProgress = true) {
  const expectedUploadedAt = serverModelsCache.find(m => m.id === id)?.uploadedAt || null;
  const cached = await getCachedModel(id, expectedUploadedAt);

  let scenePayload;
  let bufferData;

  if (cached) {
    scenePayload = cached.scenePayload;
    bufferData = cached.bufferData;
    blockLoadSource.set(id, 'IndexedDB');
    if (showProgress) {
      setLoading(
        true,
        `Cache IndexedDB instantâneo (1 thread): "${scenePayload.summary.fileName}"`,
        '0 bytes baixados da rede — montando malhas no Web Worker',
        100
      );
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  } else {
    if (showProgress) {
      setLoading(true, 'Baixando cena e geometria 3D...', 'Download comprimido em andamento', null);
    }
    const encodedId = encodeURIComponent(id);
    const scenePromise = fetch(`/api/models/${encodedId}/scene`).then(async (res) => {
      if (!res.ok) throw new Error('Falha ao carregar metadados da cena.');
      return await res.json();
    });
    const bufferPromise = downloadBufferWithProgress(
      `/api/models/${encodedId}/buffers.bin`,
      'geometria BIM',
      showProgress
    );

    [scenePayload, bufferData] = await Promise.all([scenePromise, bufferPromise]);
    blockLoadSource.set(id, 'Rede');
    putCachedModel(id, scenePayload, bufferData).catch(() => {});

    if (showProgress) {
      setLoading(
        true,
        `Montando vista 3D (1 thread dedicada): "${scenePayload.summary.fileName}"`,
        'Processando arquivo sequencialmente em Worker isolado',
        100
      );
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }

  const entry = await viewer.addBlockAsync(scenePayload, bufferData);
  if (!entry) return;
  persistActiveBlocks();
  uiPanels.refreshScene();
  updateStatusBar(viewer.getAggregatedData());
  renderLibraryTable();
  emptyOverlay.hidden = true;

  if (fitAfter) {
    if (viewer.viewMode === 'plan-3d' || viewer.viewMode === '2d-plan') {
      uiPanels.applyFloorPlanCut();
    } else if (viewer.viewMode === '2d-section') {
      uiPanels.applyVerticalSectionCut();
    }
    viewer.fitToModel();
  }
}

async function uploadFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (files.length === 0) return;

  const valid = [];
  const invalid = [];
  for (const f of files) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (['ifc', 'ifczip', 'nwc', 'nwd', 'nwf'].includes(ext)) {
      valid.push(f);
    } else {
      invalid.push(f.name);
    }
  }

  if (invalid.length > 0) {
    alert(`Formato inválido ignorado: ${invalid.join(', ')}. Envie apenas .ifc, .ifczip, .nwc ou .nwd.`);
  }
  if (valid.length === 0) return;

  const fileConcurrency = Math.max(1, Math.min(viewer.maxFileThreads, valid.length));
  const progressState = valid.map(f => ({
    name: f.name,
    phase: 'queued',
    loaded: 0,
    total: Math.max(1, f.size || 1),
    originalBytes: f.size || 1,
    transferBytes: f.size || 1,
    compressedCodec: null,
    completedChunks: 0,
    totalChunks: 1
  }));
  let completedFiles = 0;

  const updateBatchProgress = () => {
    let totalBytes = 0;
    let loadedBytes = 0;
    let activeServerCount = 0;
    let activeChunkCount = 0;
    let totalChunkCount = 0;
    let doneChunkCount = 0;
    for (const s of progressState) {
      totalBytes += s.total;
      loadedBytes += Math.min(s.loaded, s.total);
      totalChunkCount += s.totalChunks;
      doneChunkCount += s.completedChunks;
      if (s.phase === 'server' || s.phase === 'ingest') activeServerCount++;
      if (s.phase === 'upload') activeChunkCount++;
    }
    const pct = totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 100) : null;

    if (valid.length === 1) {
      const s = progressState[0];
      const gzipNote = s.compressedCodec === 'gzip'
        ? ` • Gzip ${formatBytes(s.originalBytes)} → ${formatBytes(s.transferBytes)}`
        : '';
      if (s.phase === 'compress') {
        setLoading(true, `Comprimindo "${s.name}" (Gzip nativo)...`, 'Reduzindo tamanho de texto STEP antes do envio', null);
      } else if (s.phase === 'server') {
        setLoading(
          true,
          `Processando "${s.name}" (1 thread dedicada)...`,
          `Remontando chunks e extraindo geometria no servidor .NET${gzipNote}`,
          100
        );
      } else if (s.phase === 'ingest') {
        setLoading(
          true,
          `Montando "${s.name}" (1 thread Worker)...`,
          'Preparando buffers 3D e gravando cache IndexedDB',
          100
        );
      } else {
        setLoading(
          true,
          `Enviando "${s.name}" (${s.completedChunks}/${s.totalChunks} chunks • pool ${MAX_HTTP_CONCURRENCY} HTTP)`,
          `Upload: ${formatBytes(s.loaded)} / ${formatBytes(s.total)}${gzipNote}`,
          pct
        );
      }
      return;
    }

    setLoading(
      true,
      `Carregando ${valid.length} arquivos isolados (${completedFiles}/${valid.length} • pool ${MAX_HTTP_CONCURRENCY} chunks HTTP)`,
      `Transferido: ${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)} (${doneChunkCount}/${totalChunkCount} chunks)${activeServerCount > 0 ? ` • ${activeServerCount} thread(s) .NET/Worker` : (activeChunkCount > 0 ? ' • Gzip ativo em .IFC' : '')}`,
      pct
    );
  };

  setLoading(true, `Preparando envio em chunks (5 MB) — ${valid.length} arquivo(s)...`, '0%', 0);
  try {
    let lastId = null;
    const failures = [];

    // Each selected file keeps its own isolated processing thread while sharing the bounded 3-connection HTTP pool
    await runConcurrent(valid, fileConcurrency, async (file, idx) => {
      try {
        const result = await uploadFileInChunks(file, sharedUploadHttpPool, (ev) => {
          const st = progressState[idx];
          st.phase = ev.phase;
          st.loaded = ev.loaded;
          if (ev.total > 0) st.total = ev.total;
          st.originalBytes = ev.originalBytes;
          st.transferBytes = ev.transferBytes;
          st.compressedCodec = ev.compressedCodec;
          st.completedChunks = ev.completedChunks;
          st.totalChunks = ev.totalChunks;
          updateBatchProgress();
        });
        const summary = result.summary;
        lastId = summary.id;
        progressState[idx].phase = 'ingest';
        updateBatchProgress();
        await fetchAndAddBlock(summary.id, false, false);
        progressState[idx].phase = 'done';
      } catch (fileErr) {
        progressState[idx].phase = 'error';
        failures.push(`${file.name}: ${fileErr?.message || 'falha no carregamento'}`);
      } finally {
        completedFiles++;
        updateBatchProgress();
      }
    });

    await refreshModelLibrary(lastId);
    if (viewer.blockOrder.length > 0) {
      viewer.fitToModel();
    }
    if (failures.length > 0) {
      alert(`Alguns arquivos falharam isoladamente sem interromper os demais:\n• ${failures.join('\n• ')}`);
    }
  } catch (err) {
    alert(err.message || 'Erro ao processar upload.');
  } finally {
    setLoading(false);
  }
}

async function loadDemoModel(format) {
  setLoading(
    true,
    `Gerando modelo BIM de demonstração (.${format.toUpperCase()})...`,
    'Processando no servidor .NET',
    null
  );
  try {
    const res = await fetch(`/api/models/demo/${encodeURIComponent(format)}`, { method: 'POST' });
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      throw new Error(errBody?.error || 'Não foi possível gerar o modelo demo.');
    }
    const summary = await res.json();
    await refreshModelLibrary(summary.id);
    await fetchAndAddBlock(summary.id, true);
  } catch (err) {
    alert(err.message || 'Erro ao carregar modelo de demonstração.');
  } finally {
    setLoading(false);
  }
}

function setViewModeUi(mode) {
  const map = {
    '3d': { btnId: 'btn-mode-3d', label: 'Modo: 3D Perspectiva', floorHud: false },
    'plan-3d': { btnId: 'btn-mode-plan3d', label: 'Modo: Planta 3D (Corte em Perspectiva)', floorHud: true },
    '2d-plan': { btnId: 'btn-mode-2d', label: 'Modo: 2D Planta Baixa (Ortográfica)', floorHud: true },
    '2d-section': { btnId: 'btn-mode-2d-front', label: 'Modo: 2D Corte Frontal (Ortográfica)', floorHud: false }
  };

  for (const [k, info] of Object.entries(map)) {
    const btn = document.getElementById(info.btnId);
    const active = k === mode;
    btn?.classList.toggle('active', active);
    btn?.setAttribute('aria-pressed', String(active));
  }

  statusMode.textContent = map[mode].label;
  uiPanels.setFloorHudVisible(map[mode].floorHud);
}

// Header & Sidebar Upload Triggers
document.getElementById('btn-upload')?.addEventListener('click', () => fileInput.click());
document.getElementById('btn-overlay-upload')?.addEventListener('click', () => fileInput.click());
document.getElementById('btn-blocks-add')?.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  const files = fileInput.files;
  if (files && files.length > 0) {
    uploadFiles(files);
  }
  fileInput.value = '';
});

document.getElementById('btn-add-from-library')?.addEventListener('click', async () => {
  const id = modelSelect.value;
  if (!id) return;
  try {
    await fetchAndAddBlock(id, true);
  } catch (err) {
    alert(err.message || 'Erro ao adicionar bloco.');
  } finally {
    setLoading(false);
  }
});

document.getElementById('btn-delete-selected')?.addEventListener('click', () => {
  const id = modelSelect.value;
  if (!id) return;
  const label = modelSelect.selectedOptions?.[0]?.textContent || id;
  requestDeleteModels([id], `Deseja excluir permanentemente "${label}" do servidor para liberar espaço?`);
});

document.getElementById('btn-open-library')?.addEventListener('click', () => {
  renderLibraryTable();
});

chkLibSelectAll?.addEventListener('change', () => {
  for (const chk of document.querySelectorAll('.lib-row-chk')) {
    chk.checked = chkLibSelectAll.checked;
  }
  syncLibCheckedState();
});

btnLibDeleteChecked?.addEventListener('click', () => {
  const ids = Array.from(document.querySelectorAll('.lib-row-chk:checked')).map(c => c.value);
  if (ids.length === 0) return;
  requestDeleteModels(ids, `Excluir permanentemente ${ids.length} arquivo(s) selecionado(s) do servidor?`);
});

document.getElementById('btn-lib-purge-unused')?.addEventListener('click', () => {
  const unusedIds = serverModelsCache.filter(m => !viewer.blocks.has(m.id)).map(m => m.id);
  if (unusedIds.length === 0) {
    alert('Todos os arquivos salvos no servidor já estão abertos na cena.');
    return;
  }
  requestDeleteModels(unusedIds, `Excluir ${unusedIds.length} arquivo(s) antigo(s) que não está(ão) aberto(s) na cena?`);
});

confirmDeleteDialog?.addEventListener('close', () => {
  const val = confirmDeleteDialog.returnValue;
  confirmDeleteDialog.returnValue = '';
  const ids = [...pendingDeleteIds];
  pendingDeleteIds = [];
  if (val === 'confirm' && ids.length > 0) {
    executeDeleteModels(ids);
  }
});

document.getElementById('btn-demo-ifc')?.addEventListener('click', () => loadDemoModel('ifc'));
document.getElementById('btn-overlay-demo-ifc')?.addEventListener('click', () => loadDemoModel('ifc'));
document.getElementById('btn-demo-nwc')?.addEventListener('click', () => loadDemoModel('nwc'));
document.getElementById('btn-overlay-demo-nwc')?.addEventListener('click', () => loadDemoModel('nwc'));

// View Mode Switching (3D / Planta 3D / 2D Planta / 2D Corte)
document.getElementById('btn-mode-3d')?.addEventListener('click', () => {
  uiPanels.resetSlicing();
  viewer.setViewMode('3d');
  setViewModeUi('3d');
});

document.getElementById('btn-mode-plan3d')?.addEventListener('click', () => {
  uiPanels.applyFloorPlanCut();
  viewer.setViewMode('plan-3d');
  setViewModeUi('plan-3d');
});

document.getElementById('btn-mode-2d')?.addEventListener('click', () => {
  uiPanels.applyFloorPlanCut();
  viewer.setViewMode('2d-plan');
  setViewModeUi('2d-plan');
});

document.getElementById('btn-mode-2d-front')?.addEventListener('click', () => {
  uiPanels.applyVerticalSectionCut();
  viewer.setViewMode('2d-section');
  setViewModeUi('2d-section');
});

// Viewport Floating Tools & Compass Quick Buttons
for (const btn of document.querySelectorAll('[data-cam]')) {
  btn.addEventListener('click', () => viewer.setCameraPreset(btn.dataset.cam));
}

document.getElementById('btn-fit')?.addEventListener('click', () => viewer.fitToModel());

const btnShadows = document.getElementById('btn-shadows');
btnShadows?.addEventListener('click', () => {
  const next = btnShadows.getAttribute('aria-pressed') !== 'true';
  btnShadows.setAttribute('aria-pressed', String(next));
  viewer.setShadowsEnabled(next);
});

const btnEdges = document.getElementById('btn-edges');
btnEdges?.addEventListener('click', () => {
  const next = btnEdges.getAttribute('aria-pressed') !== 'true';
  btnEdges.setAttribute('aria-pressed', String(next));
  viewer.setEdgesVisible(next);
});

const btnGrid = document.getElementById('btn-grid');
btnGrid?.addEventListener('click', () => {
  const next = btnGrid.getAttribute('aria-pressed') !== 'true';
  btnGrid.setAttribute('aria-pressed', String(next));
  viewer.setGridVisible(next);
});

const btnLightweight = document.getElementById('btn-lightweight');
btnLightweight?.addEventListener('click', () => {
  const next = btnLightweight.getAttribute('aria-pressed') !== 'true';
  btnLightweight.setAttribute('aria-pressed', String(next));
  viewer.setLightweightMode(next, false);
});

document.getElementById('chk-section-guide')?.addEventListener('change', (e) => {
  viewer.setSectionGuideVisible(e.target.checked);
});

// Left CAD/BIM Rail Quick Actions & Collapsible Left / Right Sidebars
const LEFT_PANEL_COLLAPSED_KEY = 'paranabim-left-collapsed';
const RIGHT_PANEL_COLLAPSED_KEY = 'paranabim-right-collapsed';
const appShell = document.getElementById('app-shell');
const sidebarLeft = document.getElementById('sidebar-left');
const btnCollapseLeft = document.getElementById('btn-collapse-left');
const btnExpandLeft = document.getElementById('btn-expand-left');
const sidebarRight = document.getElementById('sidebar-right');
const btnCollapseRight = document.getElementById('btn-collapse-right');
const btnExpandRight = document.getElementById('btn-expand-right');

function setLeftSidebarCollapsed(collapsed, persist = true) {
  appShell?.classList.toggle('left-collapsed', collapsed);
  if (sidebarLeft) sidebarLeft.hidden = collapsed;
  if (btnExpandLeft) {
    btnExpandLeft.hidden = !collapsed;
    btnExpandLeft.setAttribute('aria-expanded', String(!collapsed));
  }
  btnCollapseLeft?.setAttribute('aria-expanded', String(!collapsed));

  if (persist) {
    try {
      localStorage.setItem(LEFT_PANEL_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage quota errors
    }
  }
}

btnCollapseLeft?.addEventListener('click', () => setLeftSidebarCollapsed(true));
btnExpandLeft?.addEventListener('click', () => setLeftSidebarCollapsed(false));

try {
  if (localStorage.getItem(LEFT_PANEL_COLLAPSED_KEY) === '1') {
    setLeftSidebarCollapsed(true, false);
  }
} catch {
  // Ignore storage access errors
}

function setRightSidebarCollapsed(collapsed, persist = true) {
  appShell?.classList.toggle('right-collapsed', collapsed);
  if (sidebarRight) sidebarRight.hidden = collapsed;
  if (btnExpandRight) {
    btnExpandRight.hidden = !collapsed;
    btnExpandRight.setAttribute('aria-expanded', String(!collapsed));
  }
  btnCollapseRight?.setAttribute('aria-expanded', String(!collapsed));

  if (persist) {
    try {
      localStorage.setItem(RIGHT_PANEL_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage quota errors
    }
  }
}

btnCollapseRight?.addEventListener('click', () => setRightSidebarCollapsed(true));
btnExpandRight?.addEventListener('click', () => setRightSidebarCollapsed(false));

try {
  if (localStorage.getItem(RIGHT_PANEL_COLLAPSED_KEY) === '1') {
    setRightSidebarCollapsed(true, false);
  }
} catch {
  // Ignore storage access errors
}

document.getElementById('btn-rail-fit')?.addEventListener('click', () => viewer.fitToModel());

document.getElementById('btn-rail-info')?.addEventListener('click', () => {
  setRightSidebarCollapsed(false);
  const inspectorBody = document.getElementById('inspector-body');
  const accordion = inspectorBody?.closest('details');
  if (accordion) accordion.open = true;
  inspectorBody?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

document.getElementById('btn-rail-hide-el')?.addEventListener('click', () => {
  if (viewer.hideSelectedElement()) {
    uiPanels.renderInspector(null);
  }
});

document.getElementById('btn-rail-show-all-el')?.addEventListener('click', () => {
  viewer.showAllHiddenElements();
});

document.getElementById('btn-rail-shot')?.addEventListener('click', () => {
  const dataUrl = viewer.captureScreenshotDataUrl();
  if (!dataUrl) return;
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = 'ParanaBIM_vista.png';
  document.body.appendChild(link);
  link.click();
  link.remove();
});

// Drag & Drop multiple files anywhere
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dragOverlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOverlay.hidden = true;
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dragOverlay.hidden = true;
  if (e.dataTransfer?.files?.length) {
    uploadFiles(e.dataTransfer.files);
  }
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLTextAreaElement ||
    e.target?.isContentEditable
  ) {
    return;
  }
  if (e.key === 'f' || e.key === 'F') {
    viewer.fitToModel();
  } else if (e.key === 'm' || e.key === 'M') {
    calcToolbox.toggle();
  } else if (e.key === 'Escape') {
    if (viewer.state.pickClipPlaneMode) {
      viewer.setPickClipPlaneMode(false);
    } else if (calcToolbox.isOpen) {
      calcToolbox.close();
    } else {
      viewer.selectElement(null);
      uiPanels.renderInspector(null);
    }
  }
});

// Invoker Commands fallback for older browsers
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[commandfor][command]');
    if (!btn) return;
    const target = document.getElementById(btn.getAttribute('commandfor'));
    if (!(target instanceof HTMLDialogElement)) return;
    if (btn.getAttribute('command') === 'show-modal') target.showModal();
    if (btn.getAttribute('command') === 'close') target.close();
  });
}

async function runConcurrent(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

// Initial startup load: restore previous federated blocks concurrently or load most recent model
(async () => {
  updateStatusBar(viewer.getAggregatedData());
  const existing = await refreshModelLibrary();
  if (existing.length === 0) return;

  let restoreIds = [];
  try {
    const raw = localStorage.getItem(ACTIVE_BLOCKS_KEY) || localStorage.getItem(LEGACY_BLOCKS_KEY) || '[]';
    const saved = JSON.parse(raw);
    if (Array.isArray(saved)) {
      const existingSet = new Set(existing.map(m => m.id));
      restoreIds = saved.filter(id => existingSet.has(id));
    }
  } catch {
    restoreIds = [];
  }

  if (restoreIds.length === 0) {
    restoreIds = [existing[0].id];
  }

  setLoading(true, 'Carregando modelo federado...', `0/${restoreIds.length} bloco(s)`, 0);
  try {
    if (restoreIds.length === 1) {
      await fetchAndAddBlock(restoreIds[0], false, true);
    } else {
      let completed = 0;
      const total = restoreIds.length;
      const concurrency = Math.max(1, Math.min(viewer.maxFileThreads, total));
      await runConcurrent(restoreIds, concurrency, async (id) => {
        await fetchAndAddBlock(id, false, false);
        completed++;
        const pct = Math.round((completed / total) * 100);
        setLoading(true, `Carregando ${completed}/${total} arquivo(s) (1 thread por arquivo)...`, `${pct}% concluído`, pct);
      });
    }
    modelSelect.value = restoreIds[restoreIds.length - 1];
    viewer.fitToModel(true);
  } finally {
    setLoading(false);
  }
})();
