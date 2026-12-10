/**
 * Embedded Gemini BIM active assistant drawer,
 * live BIM scene context collector, and client viewport tool dispatcher.
 * Uses the server-fixed Gemini API key (no UI credential editing).
 */
export class GeminiAssistant {
  constructor(viewer, uiPanels, calcToolbox, callbacks = {}) {
    this.viewer = viewer;
    this.uiPanels = uiPanels;
    this.calcToolbox = calcToolbox;
    this.callbacks = callbacks;

    this.toggleBtn = document.getElementById('btn-gemini-toggle');
    this.statusDotEl = document.getElementById('gemini-status-dot');
    this.drawerEl = document.getElementById('gemini-drawer');
    this.closeBtn = document.getElementById('btn-gemini-close');
    this.clearBtn = document.getElementById('btn-gemini-clear');
    this.modeBadgeEl = document.getElementById('gemini-mode-badge');
    this.modelLabelEl = document.getElementById('gemini-model-label');
    this.messagesEl = document.getElementById('gemini-messages');
    this.formEl = document.getElementById('gemini-form');
    this.inputEl = document.getElementById('gemini-input');
    this.sendBtn = document.getElementById('btn-gemini-send');
    this.visionChk = document.getElementById('chk-gemini-vision');

    this.isOpen = false;
    this.isSending = false;
    this.history = [];
    this.status = null;

    this.#bindEvents();
    this.refreshStatus();
  }

  #bindEvents() {
    this.toggleBtn?.addEventListener('click', () => this.toggle());
    this.closeBtn?.addEventListener('click', () => this.close());
    this.clearBtn?.addEventListener('click', () => this.clearConversation());

    this.formEl?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.sendPrompt(this.inputEl?.value || '');
    });

    this.inputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendPrompt(this.inputEl.value);
      }
    });

    for (const chip of document.querySelectorAll('.gemini-chip')) {
      chip.addEventListener('click', () => {
        const prompt = chip.dataset.geminiPrompt;
        const attachVision = chip.dataset.geminiVision === 'true';
        if (!prompt) return;
        if (attachVision && this.visionChk) {
          this.visionChk.checked = true;
        }
        this.sendPrompt(prompt, attachVision);
      });
    }
  }

  open() {
    this.isOpen = true;
    if (this.drawerEl) this.drawerEl.hidden = false;
    this.toggleBtn?.setAttribute('aria-expanded', 'true');
    this.inputEl?.focus();
    this.refreshStatus();
  }

  close() {
    this.isOpen = false;
    if (this.drawerEl) this.drawerEl.hidden = true;
    this.toggleBtn?.setAttribute('aria-expanded', 'false');
  }

  toggle(forceState = null) {
    const next = forceState ?? !this.isOpen;
    if (next) this.open();
    else this.close();
  }

  clearConversation() {
    this.history = [];
    if (!this.messagesEl) return;
    this.messagesEl.replaceChildren();
    this.#appendMessage(
      'model',
      'Conversa reiniciada. Pergunte sobre setores, quantitativos, cortes de pavimento ou peça ações na cena 3D/2D.'
    );
  }

  async refreshStatus() {
    try {
      const res = await fetch('/api/assistant/config');
      if (!res.ok) return;
      const status = await res.json();
      this.status = status;
      this.#applyStatusToUi(status);
    } catch {
      // Non-fatal offline check
    }
  }

  #applyStatusToUi(status) {
    if (!status) return;
    this.statusDotEl?.classList.toggle('connected', Boolean(status.configured));

    if (this.modeBadgeEl) {
      this.modeBadgeEl.textContent = status.configured ? 'IA Ativa' : 'Gemini IA';
    }
    if (this.modelLabelEl) {
      this.modelLabelEl.textContent = status.model || 'gemini-3.5-flash-lite';
    }
  }

  async sendPrompt(rawText, forceVision = false) {
    const text = (rawText || '').trim();
    if (!text || this.isSending) return;

    this.isSending = true;
    if (this.sendBtn) this.sendBtn.disabled = true;
    if (this.inputEl) this.inputEl.value = '';

    this.history.push({ role: 'user', text });
    this.#appendMessage('user', text);
    const pendingEl = this.#appendMessage('model', 'Analisando o modelo BIM...');

    try {
      const includeVision = forceVision || Boolean(this.visionChk?.checked);
      const screenshotDataUrl = includeVision ? this.viewer.captureScreenshotDataUrl() : null;
      const bimContext = this.collectBimContext();

      const res = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: this.history.slice(-14),
          bimContext,
          screenshotDataUrl
        })
      });

      const data = await res.json().catch(() => null);
      pendingEl.remove();

      if (!res.ok) {
        this.history.pop();
        if (data?.needsConfiguration) {
          this.refreshStatus();
        }
        this.#appendMessage('error', data?.error || 'Não foi possível obter resposta do Gemini.');
        return;
      }

      const actions = Array.isArray(data.actions) ? data.actions : [];
      const executedSummaries = [];
      for (const action of actions) {
        const applied = this.executeClientAction(action);
        if (applied) executedSummaries.push(action.summary || action.tool);
      }

      const replyText = data.reply || 'Pronto.';
      this.history.push({ role: 'model', text: replyText });
      this.#appendMessage('model', replyText, executedSummaries);
    } catch (err) {
      pendingEl.remove();
      this.history.pop();
      this.#appendMessage('error', err.message || 'Erro de comunicação com o backend .NET.');
    } finally {
      this.isSending = false;
      if (this.sendBtn) this.sendBtn.disabled = false;
    }
  }

  collectBimContext() {
    const agg = this.viewer.getAggregatedData();
    const s = this.viewer.state;

    const blocks = this.viewer.blockOrder
      .map(id => {
        const b = this.viewer.blocks.get(id);
        if (!b) return null;
        return {
          id: b.id,
          fileName: b.fileName,
          format: b.format,
          visible: b.visible,
          ghosted: b.ghosted,
          elementsCount: b.sceneData.summary.elementsWithGeometry,
          triangleCount: b.sceneData.summary.triangleCount
        };
      })
      .filter(Boolean);

    const sectors = (agg.sectors || []).map(sec => ({
      id: sec.id,
      name: sec.name,
      elementCount: sec.elementCount,
      visible: !s.hiddenSectors.has(sec.id) && (!s.isolatedSector || s.isolatedSector === sec.id),
      ghosted: s.ghostSectors.has(sec.id),
      isolated: s.isolatedSector === sec.id
    }));

    const levels = (agg.levels || []).slice(0, 40).map(l => ({
      name: l.name,
      elevation: Number(l.elevation.toFixed(2)),
      blockName: l.blockName
    }));

    let selectedElement = null;
    if (s.selectedCompositeId) {
      const [blockId, rawId] = s.selectedCompositeId.split(':');
      const block = this.viewer.blocks.get(blockId);
      const el = block?.elementLookup?.get(Number(rawId));
      if (el) {
        const psets = (el.propertySetIds || [])
          .map(pid => block.sceneData.propertySets.find(p => p.id === pid))
          .filter(Boolean)
          .map(ps => ({
            name: ps.name,
            properties: ps.properties.slice(0, 12)
          }));
        selectedElement = {
          compositeId: s.selectedCompositeId,
          blockFileName: block.fileName,
          name: el.name,
          category: el.category,
          typeName: el.typeName,
          sectorId: el.sectorId,
          guid: el.ifcGuid || el.sourceId,
          propertySets: psets
        };
      }
    }

    const activeMeasurement = (this.calcToolbox.lastResult || this.calcToolbox.savedItems.length > 0)
      ? {
          current: this.calcToolbox.lastResult,
          savedItems: this.calcToolbox.savedItems
        }
      : null;

    return {
      blocks,
      sectors,
      levels,
      viewMode: this.viewer.viewMode,
      colorMode: s.colorMode,
      lightweightMode: s.lightweightMode,
      explodeFactor: s.explodeFactor,
      clip: this.viewer.currentClipValues || null,
      selectedElement,
      activeMeasurement
    };
  }

  executeClientAction(action) {
    if (!action || !action.tool) return false;
    const args = action.args || {};

    switch (action.tool) {
      case 'set_view_mode': {
        const mode = args.mode || '3d';
        if (mode === '3d') {
          this.uiPanels.resetSlicing();
        } else if (mode === 'plan-3d' || mode === '2d-plan') {
          this.uiPanels.applyFloorPlanCut();
        } else if (mode === '2d-section') {
          this.uiPanels.applyVerticalSectionCut();
        }
        this.viewer.setViewMode(mode);
        this.callbacks.onViewModeChanged?.(mode);
        return true;
      }

      case 'set_camera_preset': {
        const preset = args.preset || 'fit';
        if (preset === 'fit') this.viewer.fitToModel();
        else this.viewer.setCameraPreset(preset);
        return true;
      }

      case 'control_sector': {
        const act = args.action || 'show_all';
        const secId = args.sectorId;
        if (act === 'show_all') {
          this.viewer.setAllSectorsVisible(true);
        } else if (act === 'highlight_mep') {
          this.viewer.setHighlightMepPreset(true);
        } else if (secId) {
          if (act === 'isolate') {
            if (this.viewer.state.isolatedSector !== secId) this.viewer.toggleIsolateSector(secId);
          } else if (act === 'show') {
            this.viewer.setSectorVisibility(secId, true);
          } else if (act === 'hide') {
            this.viewer.setSectorVisibility(secId, false);
          } else if (act === 'ghost') {
            this.viewer.toggleGhostSector(secId);
          }
        }
        this.uiPanels.renderSectors();
        return true;
      }

      case 'control_block': {
        const act = args.action || 'show_all';
        if (act === 'show_all') {
          this.viewer.setAllBlocksVisible(true);
          this.uiPanels.refreshScene();
          return true;
        }
        let targetId = args.blockId;
        if (!targetId && args.fileNameContains) {
          const needle = String(args.fileNameContains).toLowerCase();
          targetId = this.viewer.blockOrder.find(id =>
            this.viewer.blocks.get(id)?.fileName?.toLowerCase().includes(needle)
          );
        }
        if (!targetId) return false;

        if (act === 'show') this.viewer.setBlockVisible(targetId, true);
        else if (act === 'hide') this.viewer.setBlockVisible(targetId, false);
        else if (act === 'isolate') this.viewer.toggleIsolateBlock(targetId);
        else if (act === 'ghost') this.viewer.toggleGhostBlock(targetId);
        else if (act === 'focus') this.viewer.focusBlock(targetId);
        this.uiPanels.refreshScene();
        return true;
      }

      case 'set_floor_cut': {
        if (args.reset) {
          this.uiPanels.resetSlicing();
          return true;
        }
        if (typeof args.heightMeters === 'number') {
          const b = this.viewer.getFederatedBounds();
          const cutZ = Math.max(b.minY + 0.1, Math.min(b.maxY + 0.5, args.heightMeters));
          this.viewer.applyClipValues({
            ...(this.viewer.currentClipValues || {}),
            zMax: cutZ,
            zMin: b.minY - 0.5,
            xMax: b.maxX + 0.5,
            xMin: b.minX - 0.5,
            yMax: -b.minZ + 0.5,
            yMin: -b.maxZ - 0.5
          });
          return true;
        }
        const agg = this.viewer.getAggregatedData();
        const q = String(args.levelName || '').toLowerCase();
        const found = (agg.levels || []).find(l => l.name?.toLowerCase().includes(q));
        this.uiPanels.applyFloorPlanCut(found ? found.elevation : null);
        if (this.viewer.viewMode === '3d') {
          this.viewer.setViewMode('plan-3d');
          this.callbacks.onViewModeChanged?.('plan-3d');
        }
        return true;
      }

      case 'focus_element': {
        const cid = args.compositeId;
        if (!cid) return false;
        this.viewer.selectElement(cid, true);
        this.uiPanels.renderInspector(cid);
        if (args.hide) {
          this.viewer.hideSelectedElement();
          this.uiPanels.renderInspector(null);
        } else if (args.measure) {
          this.calcToolbox.open('element');
          const res = this.viewer.measureElement(cid);
          if (res) this.calcToolbox.handleMeasurementResult(res);
        }
        return true;
      }

      case 'set_color_mode': {
        const mode = args.mode || 'sector';
        const sel = document.getElementById('color-mode-select');
        if (sel) sel.value = mode;
        this.viewer.setColorMode(mode);
        return true;
      }

      case 'set_explode_layers': {
        const meters = Number(args.meters || 0);
        if (this.uiPanels.sliders?.explode) {
          this.uiPanels.sliders.explode.value = String(meters);
        }
        if (this.uiPanels.outputs?.explode) {
          this.uiPanels.outputs.explode.textContent = `${meters.toFixed(1)} m`;
        }
        this.viewer.setExplodeFactor(meters);
        return true;
      }

      case 'set_performance_mode': {
        const lw = Boolean(args.lightweight);
        this.viewer.setLightweightMode(lw, false);
        return true;
      }

      case 'activate_measurement_tool': {
        const tool = args.tool || 'ruler';
        if (tool === 'clear') {
          this.calcToolbox.clearAllMeasurements();
        } else if (tool === 'off') {
          this.calcToolbox.close();
        } else {
          this.calcToolbox.open(tool);
        }
        return true;
      }

      default:
        return false;
    }
  }

  #appendMessage(kind, text, actionSummaries = []) {
    if (!this.messagesEl) return document.createElement('div');
    const wrap = document.createElement('div');
    wrap.className = kind === 'user'
      ? 'gemini-msg gemini-msg-user'
      : kind === 'error'
        ? 'gemini-msg gemini-msg-error'
        : 'gemini-msg gemini-msg-model';

    const p = document.createElement('p');
    p.className = 'gemini-msg-text';
    p.textContent = text;
    wrap.appendChild(p);

    if (actionSummaries.length > 0) {
      const actionsRow = document.createElement('div');
      actionsRow.className = 'gemini-msg-actions';
      for (const s of actionSummaries) {
        const pill = document.createElement('span');
        pill.className = 'gemini-action-pill';
        pill.textContent = s;
        actionsRow.appendChild(pill);
      }
      wrap.appendChild(actionsRow);
    }

    this.messagesEl.appendChild(wrap);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    return wrap;
  }
}
