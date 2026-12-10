const TOOL_META = {
  ruler: {
    title: 'Trena (2 pts)',
    hint: 'Clique em 2 pontos no modelo para cotar distância na tela.'
  },
  element: {
    title: 'Cotas do Elemento',
    hint: 'Clique em parede, viga, laje ou pilar para cotar na tela.'
  },
  area: {
    title: 'Calcular Área (m²)',
    hint: 'Clique 3+ pontos sobre piso, parede ou cobertura e finalize.'
  },
  box: {
    title: 'Caixa / Volume (m³)',
    hint: 'Clique 2 cantos (L × P) + 3º ponto opcional para altura.'
  }
};

/**
 * Coordinates the left-rail CAD/BIM measurement buttons and compact floating readout bar.
 */
export class CalcToolbox {
  constructor(viewer, callbacks = {}) {
    this.viewer = viewer;
    this.callbacks = callbacks;

    this.panelEl = document.getElementById('calc-toolbox');
    this.titleEl = document.getElementById('calc-active-title');
    this.toggleBtn = document.getElementById('btn-measure');
    this.pointerBtn = document.querySelector('#viewport-rail button[data-rail-mode="off"]');
    this.toolButtons = Array.from(document.querySelectorAll('#viewport-rail button[data-calc-tool]'));
    this.railClearBtn = document.getElementById('btn-rail-clear');
    this.closeBtn = document.getElementById('btn-calc-close');
    this.instructionEl = document.getElementById('calc-instruction');
    this.resultsEl = document.getElementById('calc-results');
    this.finishBtn = document.getElementById('btn-calc-finish');
    this.saveBtn = document.getElementById('btn-calc-save');
    this.clearBtn = document.getElementById('btn-calc-clear');
    this.savedBlockEl = document.getElementById('calc-saved-block');
    this.savedListEl = document.getElementById('calc-saved-list');
    this.savedTotalsEl = document.getElementById('calc-saved-totals');
    this.clearListBtn = document.getElementById('btn-calc-clear-list');

    this.isOpen = false;
    this.activeTool = 'ruler';
    this.lastResult = null;
    this.savedItems = [];

    this.#bindEvents();
  }

  #bindEvents() {
    this.toggleBtn?.addEventListener('click', () => {
      if (this.isOpen) {
        this.close();
      } else {
        this.open('ruler');
      }
    });

    this.pointerBtn?.addEventListener('click', () => this.close());
    this.closeBtn?.addEventListener('click', () => this.close());

    for (const btn of this.toolButtons) {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.calcTool || 'ruler';
        if (this.isOpen && this.activeTool === tool) {
          this.close();
        } else {
          this.open(tool);
        }
      });
    }

    this.finishBtn?.addEventListener('click', () => {
      const res = this.viewer.finishPolygonMeasurement();
      if (res) this.handleMeasurementResult(res);
    });

    this.clearBtn?.addEventListener('click', () => this.clearAllMeasurements());
    this.railClearBtn?.addEventListener('click', () => this.clearAllMeasurements());

    this.saveBtn?.addEventListener('click', () => {
      this.saveCurrentResult();
    });

    this.clearListBtn?.addEventListener('click', () => {
      this.savedItems = [];
      this.#renderSavedList();
    });
  }

  open(tool = null) {
    if (tool) this.activeTool = tool;
    this.isOpen = true;
    this.viewer.setPickClipPlaneMode?.(false);
    if (this.panelEl) this.panelEl.hidden = false;
    this.toggleBtn?.setAttribute('aria-pressed', 'true');
    if (this.viewer.canvas) this.viewer.canvas.style.cursor = 'crosshair';
    this.setTool(this.activeTool);
  }

  close() {
    this.isOpen = false;
    if (this.panelEl) this.panelEl.hidden = true;
    this.toggleBtn?.setAttribute('aria-pressed', 'false');
    if (this.viewer.canvas) this.viewer.canvas.style.cursor = '';

    if (this.pointerBtn) {
      this.pointerBtn.classList.add('active');
      this.pointerBtn.setAttribute('aria-pressed', 'true');
    }
    for (const btn of this.toolButtons) {
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
    }

    this.viewer.setMeasureMode('off');
    this.viewer.setPickClipPlaneMode?.(false);
    this.lastResult = null;
    this.#renderEmpty();
  }

  toggle(forceState = null) {
    const next = forceState ?? !this.isOpen;
    if (next) this.open(this.activeTool);
    else this.close();
  }

  clearAllMeasurements() {
    this.viewer.clearMeasurement();
    this.lastResult = null;
    if (this.finishBtn) this.finishBtn.disabled = true;
    this.#renderEmpty();
  }

  setTool(tool) {
    this.activeTool = tool;

    if (this.pointerBtn) {
      const off = !this.isOpen;
      this.pointerBtn.classList.toggle('active', off);
      this.pointerBtn.setAttribute('aria-pressed', String(off));
    }

    for (const btn of this.toolButtons) {
      const active = this.isOpen && btn.dataset.calcTool === tool;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const meta = TOOL_META[tool] || TOOL_META.ruler;
    if (this.titleEl) this.titleEl.textContent = meta.title;
    if (this.instructionEl) this.instructionEl.textContent = meta.hint;

    if (this.finishBtn) {
      this.finishBtn.hidden = tool !== 'area';
      this.finishBtn.disabled = true;
    }

    this.lastResult = null;
    this.#renderEmpty();

    if (this.isOpen) {
      this.viewer.setMeasureMode(tool);
      if (tool === 'element' && this.viewer.state.selectedCompositeId) {
        const res = this.viewer.measureElement(this.viewer.state.selectedCompositeId);
        if (res) this.handleMeasurementResult(res);
      }
    }
  }

  handleMeasurementResult(res) {
    if (!res) {
      this.lastResult = null;
      this.#renderEmpty();
      return;
    }

    if (res.kind === 'pending') {
      this.lastResult = null;
      if (this.saveBtn) this.saveBtn.disabled = true;
      if (this.finishBtn) this.finishBtn.disabled = true;
      const msg = res.mode === 'ruler'
        ? 'Ponto 1 marcado. Clique no 2º ponto para exibir a cota na tela.'
        : res.mode === 'area'
          ? `${res.pointCount} ponto(s) marcado(s). Clique em pelo menos 3 pontos para calcular m².`
          : 'Canto 1 marcado. Clique no canto oposto.';
      this.#renderMessage(msg);
      return;
    }

    this.lastResult = res;
    if (this.saveBtn) this.saveBtn.disabled = false;

    if (res.kind === 'ruler') {
      this.#renderMetrics([
        ['Distância Total', `${res.dist.toFixed(3)} m`, true],
        ['Em Centímetros', `${(res.dist * 100).toFixed(1)} cm`, false],
        ['ΔX (Largura)', `${res.dx.toFixed(3)} m`, false],
        ['ΔY (Profundidade)', `${res.dy.toFixed(3)} m`, false],
        ['ΔZ (Altura)', `${res.dz.toFixed(3)} m`, false],
        ['Inclinação', `${res.angleDeg.toFixed(1)}°`, false]
      ]);
      return;
    }

    if (res.kind === 'element') {
      this.#renderMetrics([
        ['Elemento', res.name, false],
        ['Altura (H)', `${res.height.toFixed(3)} m`, true],
        ['Comprimento (L)', `${res.length.toFixed(3)} m`, true],
        ['Espessura / Prof.', `${res.thickness.toFixed(3)} m (${(res.thickness * 100).toFixed(1)} cm)`, true],
        ['Área Planta', `${res.footprintArea.toFixed(2)} m²`, true],
        ['Área Face (L×H)', `${res.faceArea.toFixed(2)} m²`, false],
        ['Superfície Total', `${res.surfaceArea.toFixed(2)} m²`, false],
        ['Volume Estimado', `${res.volume.toFixed(3)} m³`, false]
      ]);
      return;
    }

    if (res.kind === 'area') {
      if (this.finishBtn) {
        this.finishBtn.disabled = res.pointCount < 3 || res.closed;
      }
      this.#renderMetrics([
        ['Área (m²)', `${res.area3d.toFixed(2)} m²`, true],
        ['Área em Planta', `${res.areaHoriz.toFixed(2)} m²`, false],
        ['Perímetro', `${res.perimeter.toFixed(2)} m`, true],
        ['Vértices', String(res.pointCount), false]
      ]);
      return;
    }

    if (res.kind === 'box') {
      this.#renderMetrics([
        ['Largura (X)', `${res.width.toFixed(3)} m`, false],
        ['Profundidade (Y)', `${res.depth.toFixed(3)} m`, false],
        ['Altura (Z)', `${res.height.toFixed(3)} m`, true],
        ['Área Base', `${res.baseArea.toFixed(2)} m²`, true],
        ['Área Lateral Total', `${res.lateralArea.toFixed(2)} m²`, false],
        ['Volume (m³)', `${res.volume.toFixed(3)} m³`, true]
      ]);
    }
  }

  saveCurrentResult() {
    const r = this.lastResult;
    if (!r) return;

    let entry;
    if (r.kind === 'ruler') {
      entry = { label: 'Trena', detail: `${r.dist.toFixed(2)} m`, length: r.dist, area: 0, volume: 0 };
    } else if (r.kind === 'element') {
      const areaVal = r.footprintArea >= r.faceArea ? r.footprintArea : r.faceArea;
      entry = {
        label: r.name,
        detail: `${r.length.toFixed(2)}×${r.thickness.toFixed(2)}×${r.height.toFixed(2)}m • ${areaVal.toFixed(2)} m²`,
        length: r.length,
        area: areaVal,
        volume: r.volume
      };
    } else if (r.kind === 'area') {
      entry = {
        label: `Área (${r.pointCount} pts)`,
        detail: `${r.area3d.toFixed(2)} m² (P: ${r.perimeter.toFixed(2)} m)`,
        length: r.perimeter,
        area: r.area3d,
        volume: 0
      };
    } else if (r.kind === 'box') {
      entry = {
        label: 'Caixa / Volume',
        detail: `${r.baseArea.toFixed(2)} m² • ${r.volume.toFixed(2)} m³`,
        length: 0,
        area: r.baseArea,
        volume: r.volume
      };
    }

    if (!entry) return;
    this.savedItems.push(entry);
    this.#renderSavedList();
  }

  #renderSavedList() {
    if (!this.savedBlockEl || !this.savedListEl || !this.savedTotalsEl) return;
    this.savedBlockEl.hidden = this.savedItems.length === 0;
    this.savedListEl.replaceChildren();

    let sumLength = 0;
    let sumArea = 0;
    let sumVolume = 0;

    for (const item of this.savedItems) {
      sumLength += item.length;
      sumArea += item.area;
      sumVolume += item.volume;

      const li = document.createElement('li');
      li.className = 'calc-saved-item';

      const lbl = document.createElement('span');
      lbl.textContent = item.label;
      const val = document.createElement('strong');
      val.textContent = item.detail;

      li.append(lbl, val);
      this.savedListEl.appendChild(li);
    }

    const parts = [];
    if (sumArea > 0) parts.push(`Total: ${sumArea.toFixed(2)} m²`);
    if (sumLength > 0) parts.push(`${sumLength.toFixed(2)} m`);
    if (sumVolume > 0) parts.push(`${sumVolume.toFixed(3)} m³`);
    this.savedTotalsEl.textContent = parts.join('  •  ');
  }

  #renderEmpty() {
    if (this.saveBtn) this.saveBtn.disabled = true;
    this.#renderMessage('Clique no modelo para cotar diretamente na tela.');
  }

  #renderMessage(msg) {
    if (!this.resultsEl) return;
    this.resultsEl.replaceChildren();
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = msg;
    this.resultsEl.appendChild(p);
  }

  #renderMetrics(items) {
    if (!this.resultsEl) return;
    this.resultsEl.replaceChildren();
    const grid = document.createElement('div');
    grid.className = 'calc-metrics-grid';

    for (const [label, value, highlight] of items) {
      const cell = document.createElement('div');
      cell.className = 'calc-metric';

      const lbl = document.createElement('span');
      lbl.className = 'calc-metric-label';
      lbl.textContent = label;

      const val = document.createElement('span');
      val.className = highlight ? 'calc-metric-value highlight' : 'calc-metric-value';
      val.textContent = value;

      cell.append(lbl, val);
      grid.appendChild(cell);
    }

    this.resultsEl.appendChild(grid);
  }
}
