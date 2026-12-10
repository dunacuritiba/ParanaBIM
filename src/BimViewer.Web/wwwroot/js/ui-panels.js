export function syncRangeSliderCss(input) {
  input.style.setProperty('--attr-min', input.min || '0');
  input.style.setProperty('--attr-max', input.max || '100');
  input.style.setProperty('--control-value', input.value);
}

export class BimUiPanels {
  constructor(viewer, callbacks = {}) {
    this.viewer = viewer;
    this.callbacks = callbacks;

    this.blockListEl = document.getElementById('block-list');
    this.blocksCountBadge = document.getElementById('blocks-count-badge');
    this.sectorListEl = document.getElementById('sector-list');
    this.levelListEl = document.getElementById('level-list');
    this.treeEl = document.getElementById('element-tree');
    this.treeSearchEl = document.getElementById('tree-search');
    this.inspectorEl = document.getElementById('inspector-body');
    this.modelInfoEl = document.getElementById('model-info-body');

    this.floorHud = document.getElementById('floor-hud');
    this.floorHudHeight = document.getElementById('floor-hud-height');
    this.floorHudSelect = document.getElementById('floor-hud-select');

    this.sliders = {
      zMax: document.getElementById('range-z-max'),
      zMin: document.getElementById('range-z-min'),
      xMax: document.getElementById('range-x-max'),
      xMin: document.getElementById('range-x-min'),
      yMax: document.getElementById('range-y-max'),
      yMin: document.getElementById('range-y-min'),
      explode: document.getElementById('range-explode')
    };

    this.outputs = {
      zMax: document.getElementById('out-z-max'),
      zMin: document.getElementById('out-z-min'),
      xMax: document.getElementById('out-x-max'),
      xMin: document.getElementById('out-x-min'),
      yMax: document.getElementById('out-y-max'),
      yMin: document.getElementById('out-y-min'),
      explode: document.getElementById('out-explode')
    };

    this.clipAxesUi = {
      pickBtn: document.getElementById('btn-pick-clip-face'),
      railPickBtn: document.getElementById('btn-rail-clip-face'),
      hint: document.getElementById('clip-axes-hint'),
      rotZRange: document.getElementById('range-rot-z'),
      rotZNum: document.getElementById('num-rot-z'),
      rotXRange: document.getElementById('range-rot-x'),
      rotXNum: document.getElementById('num-rot-x'),
      rotYRange: document.getElementById('range-rot-y'),
      rotYNum: document.getElementById('num-rot-y'),
      alignBtn: document.getElementById('btn-clip-align-cam'),
      resetAnglesBtn: document.getElementById('btn-clip-reset-angles'),
      presetButtons: Array.from(document.querySelectorAll('[data-rot-z]'))
    };

    this.aggregated = null;
    this.bounds = null;
    this.sectorById = new Map();
    this.activeLevelKey = null;

    this.#wireStaticEvents();
  }

  #wireStaticEvents() {
    this.treeSearchEl?.addEventListener('input', () => this.renderTree());

    const applyClipFromSliders = () => {
      if (!this.bounds) return;
      const zMax = parseFloat(this.sliders.zMax.value);
      const zMin = parseFloat(this.sliders.zMin.value);
      const xMax = parseFloat(this.sliders.xMax.value);
      const xMin = parseFloat(this.sliders.xMin.value);
      const yMax = parseFloat(this.sliders.yMax.value);
      const yMin = parseFloat(this.sliders.yMin.value);

      if (zMin > zMax - 0.05) {
        this.sliders.zMin.value = (zMax - 0.05).toFixed(2);
      }
      if (xMin > xMax - 0.05) {
        this.sliders.xMin.value = (xMax - 0.05).toFixed(2);
      }
      if (yMin > yMax - 0.05) {
        this.sliders.yMin.value = (yMax - 0.05).toFixed(2);
      }

      this.#syncAllSliders();
      this.viewer.applyClipValues({
        zMax: parseFloat(this.sliders.zMax.value),
        zMin: parseFloat(this.sliders.zMin.value),
        xMax: parseFloat(this.sliders.xMax.value),
        xMin: parseFloat(this.sliders.xMin.value),
        yMax: parseFloat(this.sliders.yMax.value),
        yMin: parseFloat(this.sliders.yMin.value)
      });
    };

    for (const key of ['zMax', 'zMin', 'xMax', 'xMin', 'yMax', 'yMin']) {
      this.sliders[key]?.addEventListener('input', () => {
        this.activeLevelKey = null;
        this.#highlightActiveLevelButton();
        applyClipFromSliders();
      });
    }

    this.sliders.explode?.addEventListener('input', () => {
      const val = parseFloat(this.sliders.explode.value);
      syncRangeSliderCss(this.sliders.explode);
      this.outputs.explode.textContent = `${val.toFixed(1)} m`;
      this.viewer.setExplodeFactor(val);
    });

    document.getElementById('btn-slice-reset')?.addEventListener('click', () => {
      this.resetSlicing();
    });

    this.#wireClipAxesEvents();

    document.getElementById('btn-blocks-show-all')?.addEventListener('click', () => {
      this.viewer.setAllBlocksVisible(true);
      this.refreshAfterBlockChange();
    });

    document.getElementById('btn-blocks-hide-all')?.addEventListener('click', () => {
      this.viewer.setAllBlocksVisible(false);
      this.refreshAfterBlockChange();
    });

    document.getElementById('btn-sectors-all')?.addEventListener('click', () => {
      this.viewer.setAllSectorsVisible(true);
      this.renderSectors();
    });

    document.getElementById('btn-sectors-none')?.addEventListener('click', () => {
      this.viewer.setAllSectorsVisible(false);
      this.renderSectors();
    });

    const xrayMepBtn = document.getElementById('btn-xray-mep');
    xrayMepBtn?.addEventListener('click', () => {
      const active = xrayMepBtn.getAttribute('aria-pressed') !== 'true';
      xrayMepBtn.setAttribute('aria-pressed', String(active));
      this.viewer.setHighlightMepPreset(active);
      this.renderSectors();
    });

    document.getElementById('color-mode-select')?.addEventListener('change', (e) => {
      this.viewer.setColorMode(e.target.value);
    });

    // Quick Floor Cut HUD step buttons (Planta 3D / 2D Planta)
    document.getElementById('btn-cut-up')?.addEventListener('click', () => this.stepFloorCut(0.25));
    document.getElementById('btn-cut-down')?.addEventListener('click', () => this.stepFloorCut(-0.25));
    this.floorHudSelect?.addEventListener('change', () => {
      const val = this.floorHudSelect.value;
      if (!val) return;
      const elev = parseFloat(val);
      if (Number.isFinite(elev)) {
        this.applyFloorPlanCut(elev);
      }
    });
  }

  stepFloorCut(delta) {
    if (!this.bounds) return;
    const minVal = parseFloat(this.sliders.zMax.min);
    const maxVal = parseFloat(this.sliders.zMax.max);
    const cur = parseFloat(this.sliders.zMax.value);
    const next = Math.min(maxVal, Math.max(minVal + 0.2, cur + delta));
    this.sliders.zMax.value = next.toFixed(2);
    this.#syncAllSliders();
    this.viewer.applyClipValues({
      zMax: next,
      zMin: parseFloat(this.sliders.zMin.value),
      xMax: parseFloat(this.sliders.xMax.value),
      xMin: parseFloat(this.sliders.xMin.value),
      yMax: parseFloat(this.sliders.yMax.value),
      yMin: parseFloat(this.sliders.yMin?.value ?? String(-this.bounds.maxZ - 0.5))
    });
  }

  refreshScene() {
    this.aggregated = this.viewer.getAggregatedData();
    this.bounds = this.viewer.getFederatedBounds();

    this.sectorById.clear();
    for (const sec of this.aggregated.sectors) {
      this.sectorById.set(sec.id, sec);
    }

    this.#configureSlidersFromBounds(this.bounds);
    this.renderBlocks();
    this.renderSectors();
    this.renderLevels();
    this.renderTree();
    this.renderInspector(this.viewer.state.selectedCompositeId);
    this.renderModelInfo();
    this.callbacks.onSceneChanged?.(this.aggregated);
  }

  refreshAfterBlockChange() {
    this.aggregated = this.viewer.getAggregatedData();
    this.renderBlocks();
    this.callbacks.onSceneChanged?.(this.aggregated);
  }

  #configureSlidersFromBounds(b, axisBounds = null, activeClipValues = null) {
    const pad = 0.5;
    const ab = axisBounds || {
      xMin: b.minX,
      xMax: b.maxX,
      yMin: -b.maxZ,
      yMax: -b.minZ,
      zMin: b.minY,
      zMax: b.maxY
    };

    const zMinLim = Number((ab.zMin - pad).toFixed(2));
    const zMaxLim = Number((ab.zMax + pad).toFixed(2));
    const xMinLim = Number((ab.xMin - pad).toFixed(2));
    const xMaxLim = Number((ab.xMax + pad).toFixed(2));
    const yPlanMin = Number((ab.yMin - pad).toFixed(2));
    const yPlanMax = Number((ab.yMax + pad).toFixed(2));

    const setup = (el, min, max, val) => {
      if (!el) return;
      el.min = String(min);
      el.max = String(max);
      el.step = '0.05';
      el.value = String(Number(Math.min(max, Math.max(min, val)).toFixed(2)));
    };

    setup(this.sliders.zMax, zMinLim, zMaxLim, activeClipValues?.zMax ?? zMaxLim);
    setup(this.sliders.zMin, zMinLim, zMaxLim, activeClipValues?.zMin ?? zMinLim);
    setup(this.sliders.xMax, xMinLim, xMaxLim, activeClipValues?.xMax ?? xMaxLim);
    setup(this.sliders.xMin, xMinLim, xMaxLim, activeClipValues?.xMin ?? xMinLim);
    setup(this.sliders.yMax, yPlanMin, yPlanMax, activeClipValues?.yMax ?? yPlanMax);
    setup(this.sliders.yMin, yPlanMin, yPlanMax, activeClipValues?.yMin ?? yPlanMin);

    if (!activeClipValues) {
      this.sliders.explode.value = '0';
      this.outputs.explode.textContent = '0.0 m';
      syncRangeSliderCss(this.sliders.explode);
    }

    this.#syncAllSliders();
    this.syncClipAxesUi(this.viewer.getClipAxesState?.(), ab, activeClipValues);
  }

  #syncAllSliders() {
    const offZ = this.bounds?.originOffsetZ || 0;
    const fmt = (val, addOffset = 0) => `${(parseFloat(val) + addOffset).toFixed(2)} m`;

    this.outputs.zMax.textContent = fmt(this.sliders.zMax.value, offZ);
    this.outputs.zMin.textContent = fmt(this.sliders.zMin.value, offZ);
    this.outputs.xMax.textContent = fmt(this.sliders.xMax.value);
    this.outputs.xMin.textContent = fmt(this.sliders.xMin.value);
    this.outputs.yMax.textContent = fmt(this.sliders.yMax.value);
    if (this.outputs.yMin && this.sliders.yMin) {
      this.outputs.yMin.textContent = fmt(this.sliders.yMin.value);
    }

    if (this.floorHudHeight) {
      this.floorHudHeight.textContent = fmt(this.sliders.zMax.value, offZ);
    }

    for (const s of Object.values(this.sliders)) {
      if (s) syncRangeSliderCss(s);
    }
  }

  resetSlicing() {
    if (!this.bounds) return;
    this.activeLevelKey = null;
    this.#highlightActiveLevelButton();
    this.viewer.resetClipAxesRotation?.();
    this.#configureSlidersFromBounds(this.bounds);
    this.viewer.resetClipPlanesToBounds();
    this.viewer.setExplodeFactor(0);
  }

  #wireClipAxesEvents() {
    const ui = this.clipAxesUi;
    if (!ui) return;

    const applyAngles = () => {
      const rotZDeg = Math.max(-180, Math.min(180, parseFloat(ui.rotZNum?.value ?? ui.rotZRange?.value ?? '0') || 0));
      const rotXDeg = Math.max(-90, Math.min(90, parseFloat(ui.rotXNum?.value ?? ui.rotXRange?.value ?? '0') || 0));
      const rotYDeg = Math.max(-90, Math.min(90, parseFloat(ui.rotYNum?.value ?? ui.rotYRange?.value ?? '0') || 0));
      this.viewer.setClipAxesRotation?.({
        rotXDeg,
        rotYDeg,
        rotZDeg,
        sourceElementName: null
      }, true);
    };

    const toggleFacePick = () => {
      const next = !this.viewer.state?.pickClipPlaneMode;
      this.viewer.setPickClipPlaneMode?.(next);
    };
    ui.pickBtn?.addEventListener('click', toggleFacePick);
    ui.railPickBtn?.addEventListener('click', toggleFacePick);

    ui.rotZRange?.addEventListener('input', () => {
      if (ui.rotZNum) ui.rotZNum.value = ui.rotZRange.value;
      applyAngles();
    });
    ui.rotZNum?.addEventListener('input', () => {
      if (ui.rotZRange) ui.rotZRange.value = ui.rotZNum.value;
      applyAngles();
    });

    ui.rotXRange?.addEventListener('input', () => {
      if (ui.rotXNum) ui.rotXNum.value = ui.rotXRange.value;
      applyAngles();
    });
    ui.rotXNum?.addEventListener('input', () => {
      if (ui.rotXRange) ui.rotXRange.value = ui.rotXNum.value;
      applyAngles();
    });

    ui.rotYRange?.addEventListener('input', () => {
      if (ui.rotYNum) ui.rotYNum.value = ui.rotYRange.value;
      applyAngles();
    });
    ui.rotYNum?.addEventListener('input', () => {
      if (ui.rotYRange) ui.rotYRange.value = ui.rotYNum.value;
      applyAngles();
    });

    for (const btn of ui.presetButtons) {
      btn.addEventListener('click', () => {
        const deg = parseFloat(btn.dataset.rotZ || '0');
        if (ui.rotZRange) ui.rotZRange.value = String(deg);
        if (ui.rotZNum) ui.rotZNum.value = String(deg);
        this.viewer.setClipAxesRotation?.({
          rotZDeg: deg,
          sourceElementName: null
        }, true);
      });
    }

    ui.alignBtn?.addEventListener('click', () => {
      this.viewer.alignCameraToClipAxes?.();
    });

    ui.resetAnglesBtn?.addEventListener('click', () => {
      this.viewer.resetClipAxesRotation?.();
    });
  }

  syncPickClipModeUi(active) {
    const ui = this.clipAxesUi;
    if (!ui) return;
    ui.pickBtn?.setAttribute('aria-pressed', String(active));
    ui.railPickBtn?.setAttribute('aria-pressed', String(active));
    ui.railPickBtn?.classList.toggle('active', active);
    const ptrBtn = document.querySelector('#viewport-rail button[data-rail-mode="off"]');
    if (ptrBtn) {
      const ptrActive = !active && this.viewer.state?.measureMode === 'off';
      ptrBtn.classList.toggle('active', ptrActive);
      ptrBtn.setAttribute('aria-pressed', String(ptrActive));
    }
    if (ui.hint && active) {
      ui.hint.textContent = 'Modo ativo: clique na face da edificação (ex.: parede a 30°) para alinhar os eixos X, Y, Z...';
    } else if (ui.hint) {
      this.syncClipAxesUi(this.viewer.getClipAxesState?.());
    }
  }

  syncClipAxesUi(state, axisBounds = null, clipValues = null) {
    const ui = this.clipAxesUi;
    if (!ui || !state) return;

    if (axisBounds && clipValues && this.bounds) {
      const pad = 0.5;
      const setup = (el, min, max, val) => {
        if (!el) return;
        el.min = String(Number((min - pad).toFixed(2)));
        el.max = String(Number((max + pad).toFixed(2)));
        el.value = String(Number(val.toFixed(2)));
      };
      setup(this.sliders.zMax, axisBounds.zMin, axisBounds.zMax, clipValues.zMax);
      setup(this.sliders.zMin, axisBounds.zMin, axisBounds.zMax, clipValues.zMin);
      setup(this.sliders.xMax, axisBounds.xMin, axisBounds.xMax, clipValues.xMax);
      setup(this.sliders.xMin, axisBounds.xMin, axisBounds.xMax, clipValues.xMin);
      setup(this.sliders.yMax, axisBounds.yMin, axisBounds.yMax, clipValues.yMax);
      setup(this.sliders.yMin, axisBounds.yMin, axisBounds.yMax, clipValues.yMin);
      this.#syncAllSliders();
    }

    if (ui.rotZRange) {
      ui.rotZRange.value = String(state.rotZDeg);
      syncRangeSliderCss(ui.rotZRange);
    }
    if (ui.rotZNum && document.activeElement !== ui.rotZNum) {
      ui.rotZNum.value = String(state.rotZDeg);
    }
    if (ui.rotXRange) {
      ui.rotXRange.value = String(state.rotXDeg);
      syncRangeSliderCss(ui.rotXRange);
    }
    if (ui.rotXNum && document.activeElement !== ui.rotXNum) {
      ui.rotXNum.value = String(state.rotXDeg);
    }
    if (ui.rotYRange) {
      ui.rotYRange.value = String(state.rotYDeg);
      syncRangeSliderCss(ui.rotYRange);
    }
    if (ui.rotYNum && document.activeElement !== ui.rotYNum) {
      ui.rotYNum.value = String(state.rotYDeg);
    }

    const rotated = Math.abs(state.rotXDeg) > 0.05 || Math.abs(state.rotYDeg) > 0.05 || Math.abs(state.rotZDeg) > 0.05;
    if (ui.hint && !this.viewer.state?.pickClipPlaneMode) {
      if (state.sourceElementName) {
        ui.hint.textContent = `Alinhado a "${state.sourceElementName}" • X: ${state.rotXDeg.toFixed(1)}° | Y: ${state.rotYDeg.toFixed(1)}° | Z: ${state.rotZDeg.toFixed(1)}°`;
      } else if (rotated) {
        ui.hint.textContent = `Eixos do corte: X ${state.rotXDeg.toFixed(1)}° • Y ${state.rotYDeg.toFixed(1)}° • Z ${state.rotZDeg.toFixed(1)}°`;
      } else {
        ui.hint.textContent = 'Edite os eixos X, Y, Z abaixo ou capture o ângulo clicando na face do objeto.';
      }
    }
  }

  applyFloorPlanCut(levelElevation = null) {
    if (!this.bounds) return;
    const ab = this.viewer.getClipAxisBounds?.() || {
      xMin: this.bounds.minX,
      xMax: this.bounds.maxX,
      yMin: -this.bounds.maxZ,
      yMax: -this.bounds.minZ,
      zMin: this.bounds.minY,
      zMax: this.bounds.maxY
    };
    const levels = this.aggregated?.levels || [];

    let baseElev = ab.zMin;
    if (levelElevation != null) {
      baseElev = levelElevation;
    } else if (levels.length > 0) {
      const ground = levels.find(l => l.elevation >= -0.2) || levels[0];
      baseElev = ground.elevation;
      this.activeLevelKey = `${ground.blockId}:${ground.id}`;
      this.#highlightActiveLevelButton();
    }

    const cutHeight = Math.min(ab.zMax + 0.5, baseElev + 1.45);
    const minHeight = Math.max(ab.zMin - 0.5, baseElev - 0.25);

    this.sliders.zMax.value = cutHeight.toFixed(2);
    this.sliders.zMin.value = minHeight.toFixed(2);
    this.#syncAllSliders();
    this.viewer.applyClipValues({
      zMax: cutHeight,
      zMin: minHeight,
      xMax: parseFloat(this.sliders.xMax.value),
      xMin: parseFloat(this.sliders.xMin.value),
      yMax: parseFloat(this.sliders.yMax.value),
      yMin: parseFloat(this.sliders.yMin?.value ?? String(ab.yMin - 0.5))
    });
  }

  applyVerticalSectionCut() {
    if (!this.bounds) return;
    const ab = this.viewer.getClipAxisBounds?.() || {
      xMin: this.bounds.minX,
      xMax: this.bounds.maxX,
      yMin: -this.bounds.maxZ,
      yMax: -this.bounds.minZ,
      zMin: this.bounds.minY,
      zMax: this.bounds.maxY
    };
    const midPlanY = (ab.yMin + ab.yMax) / 2;
    const sliceY = Number((midPlanY + 0.2).toFixed(2));

    this.sliders.yMax.value = String(sliceY);
    this.#syncAllSliders();
    this.viewer.applyClipValues({
      zMax: parseFloat(this.sliders.zMax.value),
      zMin: parseFloat(this.sliders.zMin.value),
      xMax: parseFloat(this.sliders.xMax.value),
      xMin: parseFloat(this.sliders.xMin.value),
      yMax: sliceY,
      yMin: parseFloat(this.sliders.yMin?.value ?? String(ab.yMin - 0.5))
    });
  }

  setFloorHudVisible(visible) {
    if (this.floorHud) {
      this.floorHud.hidden = !visible || this.viewer.blocks.size === 0;
    }
  }

  renderBlocks() {
    this.blockListEl.replaceChildren();
    const count = this.viewer.blockOrder.length;
    if (this.blocksCountBadge) {
      this.blocksCountBadge.textContent = String(count);
    }

    if (count === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'Nenhum arquivo na cena. Suba um ou mais arquivos .ifc / .nwc.';
      this.blockListEl.appendChild(li);
      return;
    }

    const isolatedId = this.viewer.state.isolatedBlockId;

    for (const blockId of this.viewer.blockOrder) {
      const block = this.viewer.blocks.get(blockId);
      if (!block) continue;

      const isVisible = isolatedId ? isolatedId === block.id : block.visible;
      const isIsolated = isolatedId === block.id;
      const summary = block.sceneData.summary;

      const li = document.createElement('li');
      li.className = 'block-item';
      if (!isVisible) li.classList.add('is-hidden');
      if (isIsolated) li.classList.add('is-isolated');

      const top = document.createElement('div');
      top.className = 'block-top';

      const label = document.createElement('label');
      label.className = 'block-toggle';
      label.title = `${block.fileName} (${summary.elementsWithGeometry} elementos)`;

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = isVisible;
      chk.setAttribute('aria-label', `Mostrar bloco ${block.fileName}`);
      chk.addEventListener('change', () => {
        this.viewer.setBlockVisible(block.id, chk.checked);
        this.refreshAfterBlockChange();
      });

      const bar = document.createElement('span');
      bar.className = 'block-color-bar';
      bar.style.setProperty('--block-color', block.blockColor);

      const titleWrap = document.createElement('div');
      titleWrap.className = 'block-title-wrap';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'block-name';
      nameSpan.textContent = block.fileName;

      const subSpan = document.createElement('span');
      subSpan.className = 'block-sub';
      subSpan.textContent = `${summary.elementsWithGeometry} elem • ${summary.triangleCount.toLocaleString('pt-BR')} tri`;

      titleWrap.append(nameSpan, subSpan);
      label.append(chk, bar, titleWrap);

      const fmtPill = document.createElement('span');
      fmtPill.className = 'format-pill';
      fmtPill.textContent = block.format;

      top.append(label, fmtPill);

      const actions = document.createElement('div');
      actions.className = 'block-actions';

      const btnRx = document.createElement('button');
      btnRx.type = 'button';
      btnRx.className = 'mini-btn';
      btnRx.textContent = 'RX';
      btnRx.title = 'Deixar este bloco translúcido (Raio-X)';
      btnRx.setAttribute('aria-pressed', String(block.ghosted));
      btnRx.addEventListener('click', () => {
        this.viewer.toggleGhostBlock(block.id);
        this.renderBlocks();
      });

      const btnIso = document.createElement('button');
      btnIso.type = 'button';
      btnIso.className = 'mini-btn';
      btnIso.textContent = 'Isolar';
      btnIso.title = 'Mostrar apenas este bloco na tela';
      btnIso.setAttribute('aria-pressed', String(isIsolated));
      btnIso.addEventListener('click', () => {
        this.viewer.toggleIsolateBlock(block.id);
        this.refreshAfterBlockChange();
      });

      const btnFocus = document.createElement('button');
      btnFocus.type = 'button';
      btnFocus.className = 'mini-btn';
      btnFocus.textContent = 'Focar';
      btnFocus.title = 'Enquadrar câmera neste bloco';
      btnFocus.addEventListener('click', () => {
        this.viewer.focusBlock(block.id);
      });

      if (count > 1 && this.viewer.blockOrder[0] !== block.id) {
        const btnAlign = document.createElement('button');
        btnAlign.type = 'button';
        btnAlign.className = 'mini-btn';
        btnAlign.textContent = block.alignMode === 'world' ? 'Coord.' : 'Origem';
        btnAlign.title = 'Alternar alinhamento: coordenadas reais do projeto vs centro na origem (0,0)';
        btnAlign.setAttribute('aria-pressed', String(block.alignMode === 'world'));
        btnAlign.addEventListener('click', () => {
          this.viewer.toggleBlockAlignMode(block.id);
          this.refreshScene();
        });
        actions.appendChild(btnAlign);
      }

      const btnRemove = document.createElement('button');
      btnRemove.type = 'button';
      btnRemove.className = 'mini-btn';
      btnRemove.textContent = 'Ocultar cena';
      btnRemove.title = 'Remover bloco apenas desta vista (mantém arquivo no servidor)';
      btnRemove.setAttribute('aria-label', `Remover bloco ${block.fileName} da cena`);
      btnRemove.addEventListener('click', () => {
        this.callbacks.onRemoveBlock?.(block.id);
      });

      const btnDeleteServer = document.createElement('button');
      btnDeleteServer.type = 'button';
      btnDeleteServer.className = 'mini-btn mini-btn-danger';
      btnDeleteServer.textContent = '🗑 Excluir';
      btnDeleteServer.title = 'Deletar arquivo permanentemente do servidor';
      btnDeleteServer.setAttribute('aria-label', `Excluir arquivo ${block.fileName} do servidor`);
      btnDeleteServer.addEventListener('click', () => {
        this.callbacks.onDeleteModel?.(block.id, block.fileName);
      });

      actions.prepend(btnRx, btnIso, btnFocus);
      actions.append(btnRemove, btnDeleteServer);

      li.append(top, actions);
      this.blockListEl.appendChild(li);
    }
  }

  renderSectors() {
    this.sectorListEl.replaceChildren();
    const sectors = this.aggregated?.sectors || [];
    if (sectors.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'Carregue um arquivo .ifc ou .nwc para listar os setores.';
      this.sectorListEl.appendChild(li);
      return;
    }

    const { hiddenSectors, ghostSectors, isolatedSector } = this.viewer.state;

    for (const sec of sectors) {
      const isVisible = isolatedSector ? isolatedSector === sec.id : !hiddenSectors.has(sec.id);
      const isGhost = ghostSectors.has(sec.id);
      const isIsolated = isolatedSector === sec.id;

      const li = document.createElement('li');
      li.className = 'sector-item';
      if (!isVisible) li.classList.add('is-hidden');
      if (isIsolated) li.classList.add('is-isolated');

      const label = document.createElement('label');
      label.className = 'sector-toggle';
      label.title = sec.description;

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isVisible;
      checkbox.setAttribute('aria-label', `Mostrar setor ${sec.name}`);
      checkbox.addEventListener('change', () => {
        this.viewer.setSectorVisibility(sec.id, checkbox.checked);
        this.renderSectors();
      });

      const swatch = document.createElement('span');
      swatch.className = 'sector-swatch';
      swatch.style.setProperty('--swatch-color', sec.colorHex);

      const meta = document.createElement('div');
      meta.className = 'sector-meta';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'sector-name';
      nameSpan.textContent = sec.name;

      const countSpan = document.createElement('span');
      countSpan.className = 'sector-count';
      countSpan.textContent = `${sec.elementCount} elem • ${sec.instanceCount} malhas`;

      meta.append(nameSpan, countSpan);
      label.append(checkbox, swatch, meta);

      const actions = document.createElement('div');
      actions.className = 'sector-actions';

      const btnGhost = document.createElement('button');
      btnGhost.type = 'button';
      btnGhost.className = 'mini-btn';
      btnGhost.textContent = 'RX';
      btnGhost.title = 'Modo Raio-X (translúcido) para este setor';
      btnGhost.setAttribute('aria-pressed', String(isGhost));
      btnGhost.addEventListener('click', () => {
        this.viewer.toggleGhostSector(sec.id);
        this.renderSectors();
      });

      const btnIso = document.createElement('button');
      btnIso.type = 'button';
      btnIso.className = 'mini-btn';
      btnIso.textContent = 'Isolar';
      btnIso.title = 'Isolar somente este setor';
      btnIso.setAttribute('aria-pressed', String(isIsolated));
      btnIso.addEventListener('click', () => {
        this.viewer.toggleIsolateSector(sec.id);
        this.renderSectors();
      });

      actions.append(btnGhost, btnIso);
      li.append(label, actions);
      this.sectorListEl.appendChild(li);
    }
  }

  renderLevels() {
    this.levelListEl.replaceChildren();
    if (this.floorHudSelect) {
      this.floorHudSelect.replaceChildren();
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = 'Ir para pavimento...';
      this.floorHudSelect.appendChild(defOpt);
    }

    const levels = this.aggregated?.levels || [];
    if (levels.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'Use os controles de corte Z acima para fatiar livremente.';
      this.levelListEl.appendChild(li);
      return;
    }

    const offZ = this.bounds?.originOffsetZ || 0;
    const multiBlock = this.viewer.blockOrder.length > 1;

    for (let i = 0; i < levels.length; i++) {
      const lvl = levels[i];
      const nextLvl = levels[i + 1];
      const lvlKey = `${lvl.blockId}:${lvl.id}`;
      const displayElev = `${(lvl.elevation + offZ).toFixed(2)} m`;

      if (this.floorHudSelect) {
        const opt = document.createElement('option');
        opt.value = String(lvl.elevation);
        opt.textContent = `${lvl.name} (${displayElev})`;
        this.floorHudSelect.appendChild(opt);
      }

      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'level-btn';
      btn.dataset.levelKey = lvlKey;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = multiBlock ? `${lvl.name} · ${lvl.blockName}` : lvl.name;

      const elevSpan = document.createElement('span');
      elevSpan.textContent = displayElev;

      btn.append(nameSpan, elevSpan);
      btn.addEventListener('click', () => {
        const b = this.bounds;
        const zMin = Math.max(b.minY - 0.5, lvl.elevation - 0.25);
        const zMax = nextLvl && nextLvl.elevation > lvl.elevation + 0.3
          ? Math.min(b.maxY + 0.5, nextLvl.elevation - 0.05)
          : b.maxY + 0.5;

        this.activeLevelKey = lvlKey;
        this.#highlightActiveLevelButton();

        this.sliders.zMin.value = zMin.toFixed(2);
        this.sliders.zMax.value = zMax.toFixed(2);
        this.#syncAllSliders();

        this.viewer.applyClipValues({
          zMax,
          zMin,
          xMax: parseFloat(this.sliders.xMax.value),
          xMin: parseFloat(this.sliders.xMin.value),
          yMax: parseFloat(this.sliders.yMax.value),
          yMin: -b.maxZ - 0.5
        });
      });

      li.appendChild(btn);
      this.levelListEl.appendChild(li);
    }
  }

  #highlightActiveLevelButton() {
    for (const btn of this.levelListEl.querySelectorAll('.level-btn')) {
      btn.classList.toggle('active', btn.dataset.levelKey === this.activeLevelKey);
    }
  }

  renderTree() {
    this.treeEl.replaceChildren();
    const elements = this.aggregated?.elements || [];
    if (elements.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'Sem elementos carregados.';
      this.treeEl.appendChild(li);
      return;
    }

    const query = (this.treeSearchEl?.value || '').trim().toLowerCase();
    const filtered = query
      ? elements.filter(e =>
          e.name.toLowerCase().includes(query) ||
          e.blockName.toLowerCase().includes(query) ||
          (e.category || '').toLowerCase().includes(query) ||
          (this.sectorById.get(e.sectorId)?.name || '').toLowerCase().includes(query))
      : elements;

    const slice = filtered.slice(0, 400);
    if (slice.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = 'Nenhum elemento encontrado para o filtro.';
      this.treeEl.appendChild(li);
      return;
    }

    const selectedComposite = this.viewer.state.selectedCompositeId;
    const frag = document.createDocumentFragment();
    const multiBlock = this.viewer.blockOrder.length > 1;

    for (const el of slice) {
      const sec = this.sectorById.get(el.sectorId);
      const li = document.createElement('li');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tree-node-btn';
      btn.dataset.compositeId = el.compositeId;
      if (el.compositeId === selectedComposite) btn.classList.add('selected');

      const left = document.createElement('span');
      left.className = 'tree-node-label';

      const dot = document.createElement('span');
      dot.className = 'sector-swatch';
      dot.style.setProperty('--swatch-color', sec?.colorHex || '#94a3b8');

      const text = document.createElement('span');
      text.textContent = el.name;

      left.append(dot, text);

      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      badge.textContent = multiBlock ? el.blockName : (el.category || sec?.id || '');

      btn.append(left, badge);
      btn.addEventListener('click', () => {
        this.viewer.selectElement(el.compositeId, true);
        this.renderInspector(el.compositeId);
        this.#highlightTreeSelection(el.compositeId);
        this.callbacks.onTreeElementPicked?.(el.compositeId);
      });

      li.appendChild(btn);
      frag.appendChild(li);
    }

    if (filtered.length > slice.length) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = `Exibindo ${slice.length} de ${filtered.length} elementos. Use a busca acima para refinar.`;
      frag.appendChild(li);
    }

    this.treeEl.appendChild(frag);
  }

  #highlightTreeSelection(compositeId) {
    for (const btn of this.treeEl.querySelectorAll('.tree-node-btn')) {
      btn.classList.toggle('selected', btn.dataset.compositeId === compositeId);
    }
  }

  renderInspector(compositeId) {
    this.#highlightTreeSelection(compositeId);
    this.inspectorEl.replaceChildren();

    if (!compositeId) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'Clique em qualquer elemento na tela 3D/2D ou na árvore para inspecionar suas propriedades BIM.';
      this.inspectorEl.appendChild(p);
      return;
    }

    const [blockId, rawId] = compositeId.split(':');
    const block = this.viewer.blocks.get(blockId);
    const el = block?.elementLookup.get(Number(rawId));
    if (!block || !el) return;

    const sec = this.sectorById.get(el.sectorId);
    const lvl = el.levelId != null
      ? block.sceneData.summary.levels.find(l => l.id === el.levelId)
      : null;

    this.#appendPropGroup('Identificação BIM', [
      ['Bloco / Arquivo', block.fileName],
      ['Nome', el.name],
      ['Setor / Disciplina', sec?.name || el.sectorId],
      ['Categoria', el.category || '—'],
      ['Tipo', el.TypeName || el.typeName || '—'],
      ['Pavimento', lvl?.name || '—'],
      ['GlobalId / SourceId', el.ifcGuid || el.sourceId || String(el.id)]
    ]);

    for (const psetId of el.propertySetIds) {
      const pset = block.sceneData.propertySets.find(p => p.id === psetId);
      if (!pset || pset.properties.length === 0) continue;

      const rows = pset.properties.map(p => [
        p.name,
        p.unit ? `${p.value} (${p.unit})` : p.value
      ]);
      this.#appendPropGroup(pset.name, rows);
    }
  }

  #appendPropGroup(title, rows) {
    const group = document.createElement('div');
    group.className = 'prop-group';

    const h3 = document.createElement('h3');
    h3.textContent = title;
    group.appendChild(h3);

    const table = document.createElement('table');
    table.className = 'prop-table';
    const tbody = document.createElement('tbody');

    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = k;
      const td = document.createElement('td');
      td.textContent = v || '—';
      tr.append(th, td);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    group.appendChild(table);
    this.inspectorEl.appendChild(group);
  }

  renderModelInfo() {
    this.modelInfoEl.replaceChildren();
    if (this.viewer.blockOrder.length === 0 || !this.aggregated || !this.bounds) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'Nenhuma estatística disponível.';
      this.modelInfoEl.appendChild(p);
      return;
    }

    const b = this.bounds;
    const rows = [
      ['Blocos Carregados', `${this.aggregated.visibleBlocks} visível(is) / ${this.aggregated.totalBlocks} total`],
      ['Dimensões Cena (X×Y×Z)', `${(b.maxX - b.minX).toFixed(2)} × ${(b.maxZ - b.minZ).toFixed(2)} × ${(b.maxY - b.minY).toFixed(2)} m`],
      ['Elementos c/ Geometria', this.aggregated.elementsWithGeometry.toLocaleString('pt-BR')],
      ['Total de Triângulos', this.aggregated.triangleCount.toLocaleString('pt-BR')]
    ];

    const table = document.createElement('table');
    table.className = 'prop-table';
    const tbody = document.createElement('tbody');
    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = k;
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(th, td);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    this.modelInfoEl.appendChild(table);
  }
}
