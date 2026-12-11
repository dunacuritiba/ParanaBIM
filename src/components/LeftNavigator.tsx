import type {
  BlockAlignMode,
  BlockUiInfo,
  ClipAxesState,
  ClipAxisBounds,
  ClipValues,
  ColorMode,
  SectorId,
  SectorStat
} from '../types/bim';

interface LeftNavigatorProps {
  blocks: BlockUiInfo[];
  isolatedBlockId: string | null;
  onToggleBlockVisible: (blockId: string, visible: boolean) => void;
  onIsolateBlock: (blockId: string) => void;
  onToggleBlockGhost: (blockId: string, ghost: boolean) => void;
  onAlignBlockMode: (blockId: string, mode: BlockAlignMode) => void;
  onFocusBlock: (blockId: string) => void;
  onRemoveBlock: (blockId: string) => void;
  onBlockColorChange: (blockId: string, color: string) => void;

  sectors: SectorStat[];
  hiddenSectors: ReadonlySet<SectorId>;
  ghostSectors: ReadonlySet<SectorId>;
  isolatedSector: SectorId | null;
  mepHighlight: boolean;
  onToggleMepHighlight: () => void;
  onShowAllSectors: () => void;
  onHideAllSectors: () => void;
  onToggleSectorVisible: (id: SectorId, visible: boolean) => void;
  onIsolateSector: (id: SectorId) => void;
  onToggleSectorGhost: (id: SectorId) => void;
  onSectorColorChange: (id: SectorId, color: string) => void;

  colorMode: ColorMode;
  onColorModeChange: (mode: ColorMode) => void;
  hasCustomColors: boolean;
  onResetCustomColors: () => void;
  explodeFactor: number;
  onExplodeChange: (meters: number) => void;

  clipAxes: ClipAxesState;
  clipBounds: ClipAxisBounds;
  clipValues: ClipValues;
  pickClipFaceMode: boolean;
  onTogglePickClipFace: () => void;
  onClipAxesChange: (partial: Partial<ClipAxesState>) => void;
  onResetClipAxes: () => void;
  onAlignCameraToAxes: () => void;
  onClipValuesChange: (vals: ClipValues) => void;
  onResetClips: () => void;

  levels: Array<{
    id: number;
    blockId: string;
    fileName: string;
    name: string;
    elevation: number;
    elementCount: number;
  }>;
  onApplyFloorCut: (elevation: number) => void;
}

function sliderStyle(val: number, min: number, max: number) {
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 50;
  return { '--slider-progress': `${pct.toFixed(1)}%` } as React.CSSProperties;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LeftNavigator(props: LeftNavigatorProps) {
  const { clipBounds, clipValues, clipAxes } = props;
  const pad = 0.5;
  const limXMin = clipBounds.xMin - pad;
  const limXMax = clipBounds.xMax + pad;
  const limYMin = clipBounds.yMin - pad;
  const limYMax = clipBounds.yMax + pad;
  const limZMin = clipBounds.zMin - pad;
  const limZMax = clipBounds.zMax + pad;

  const isRotated =
    Math.abs(clipAxes.rotXDeg) > 0.01 ||
    Math.abs(clipAxes.rotYDeg) > 0.01 ||
    Math.abs(clipAxes.rotZDeg) > 0.01;

  return (
    <aside className="left-nav" aria-label="Navegador de blocos, setores e cortes">
      {/* Blocos Federados */}
      <section className="nav-section">
        <div className="nav-section-header">
          <h2>Blocos Carregados</h2>
          <span className="badge-count">{props.blocks.length}</span>
        </div>
        {props.blocks.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: '0.74rem' }}>
            Nenhum modelo ativo. Carregue um ou mais arquivos .IFC / .IFCZIP.
          </p>
        ) : (
          props.blocks.map((b) => (
            <div className="block-card" key={b.id}>
              <div className="row-top">
                <input
                  type="color"
                  className="color-swatch-input"
                  value={b.color}
                  aria-label={`Editar cor do arquivo ${b.fileName}`}
                  title="Clique para editar a cor que representa este arquivo"
                  onChange={(e) => props.onBlockColorChange(b.id, e.target.value)}
                />
                <span className="row-title" title={b.fileName}>
                  {b.fileName}
                </span>
                <span className="badge-count">
                  {b.sourceFormat && b.sourceFormat !== b.format ? `${b.sourceFormat}→${b.format}` : b.format}
                </span>
              </div>
              <div className="row-meta">
                <span>{b.elementsWithGeometry.toLocaleString('pt-BR')} elem.</span>
                <span>{b.triangleCount.toLocaleString('pt-BR')} tris</span>
                <span>
                  {b.glbByteLength
                    ? `${formatSize(b.glbByteLength)} GLB`
                    : formatSize(b.fileSizeBytes)}
                </span>
              </div>
              <div className="mini-actions">
                <button
                  type="button"
                  className={`btn btn-xs${b.visible ? ' is-active' : ''}`}
                  onClick={() => props.onToggleBlockVisible(b.id, !b.visible)}
                >
                  {b.visible ? 'Visível' : 'Oculto'}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${props.isolatedBlockId === b.id ? ' is-active' : ''}`}
                  onClick={() => props.onIsolateBlock(b.id)}
                >
                  Isolar
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${b.ghost ? ' is-active' : ''}`}
                  onClick={() => props.onToggleBlockGhost(b.id, !b.ghost)}
                >
                  Raio-X
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => props.onAlignBlockMode(b.id, b.alignMode === 'world' ? 'origin' : 'world')}
                >
                  {b.alignMode === 'world' ? 'Mundo' : 'Origem'}
                </button>
                <button type="button" className="btn btn-xs" onClick={() => props.onFocusBlock(b.id)}>
                  Focar
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  title="Remover arquivo da cena"
                  onClick={() => props.onRemoveBlock(b.id)}
                >
                  Deletar
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      {/* Setores & Aparência */}
      <section className="nav-section">
        <div className="nav-section-header">
          <h2>Setores / Disciplinas</h2>
          <span className="badge-count">{props.sectors.length}</span>
        </div>

        <div className="mini-actions" style={{ marginBlockEnd: '0.45rem' }}>
          <button type="button" className="btn btn-xs" onClick={props.onShowAllSectors}>
            Mostrar Todos
          </button>
          <button type="button" className="btn btn-xs" onClick={props.onHideAllSectors}>
            Ocultar Todos
          </button>
          <button
            type="button"
            className={`btn btn-xs${props.mepHighlight ? ' is-active' : ''}`}
            onClick={props.onToggleMepHighlight}
          >
            Instalações MEP
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', marginBlockEnd: '0.2rem' }}>
          <label htmlFor="color-scheme-select" style={{ fontSize: '0.72rem' }} className="muted">
            Esquema de Cores
          </label>
          {props.hasCustomColors && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              title="Restaurar paleta padrão de arquivos e disciplinas"
              onClick={props.onResetCustomColors}
            >
              Restaurar Cores
            </button>
          )}
        </div>
        <select
          id="color-scheme-select"
          className="compact-select"
          style={{ marginBlockEnd: '0.45rem' }}
          value={props.colorMode}
          onChange={(e) => props.onColorModeChange(e.target.value as ColorMode)}
        >
          <option value="sector">Colorir por Setor / Disciplina</option>
          <option value="block">Colorir por Arquivo / Bloco</option>
          <option value="original">Materiais Originais IFC</option>
          <option value="technical">Modelo Técnico Neutro</option>
        </select>

        <div className="cut-row">
          <div className="cut-label">
            <span>Explodir Camadas</span>
            <span className="mono">{props.explodeFactor.toFixed(1)} m</span>
          </div>
          <input
            type="range"
            className="studio-range"
            min={0}
            max={12}
            step={0.2}
            value={props.explodeFactor}
            style={sliderStyle(props.explodeFactor, 0, 12)}
            aria-label="Explodir camadas por setor em metros"
            onChange={(e) => props.onExplodeChange(Number(e.target.value))}
          />
        </div>

        {props.sectors.map((sec) => {
          const isVisible = props.isolatedSector
            ? props.isolatedSector === sec.id
            : !props.hiddenSectors.has(sec.id);
          const isGhost = props.ghostSectors.has(sec.id);
          return (
            <div className="sector-row" key={sec.id}>
              <div className="row-top">
                <input
                  type="color"
                  className="color-swatch-input"
                  value={sec.color}
                  aria-label={`Editar cor da disciplina ${sec.name}`}
                  title="Clique para editar a cor desta disciplina"
                  onChange={(e) => props.onSectorColorChange(sec.id, e.target.value)}
                />
                <span className="row-title" title={sec.description}>
                  {sec.name}
                </span>
                <span className="badge-count">{sec.elementCount}</span>
              </div>
              <div className="mini-actions">
                <button
                  type="button"
                  className={`btn btn-xs${isVisible ? ' is-active' : ''}`}
                  onClick={() => props.onToggleSectorVisible(sec.id, !isVisible)}
                >
                  {isVisible ? 'Visível' : 'Oculto'}
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${props.isolatedSector === sec.id ? ' is-active' : ''}`}
                  onClick={() => props.onIsolateSector(sec.id)}
                >
                  Isolar
                </button>
                <button
                  type="button"
                  className={`btn btn-xs${isGhost ? ' is-active' : ''}`}
                  onClick={() => props.onToggleSectorGhost(sec.id)}
                >
                  Raio-X
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Cortes em Camadas + Eixos X, Y, Z */}
      <section className="nav-section">
        <div className="nav-section-header">
          <h2>Cortes & Eixos X, Y, Z</h2>
          <button type="button" className="btn btn-xs" onClick={props.onResetClips}>
            Limpar Cortes
          </button>
        </div>

        <div className="axis-rot-grid">
          <div className="row-top" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.73rem', fontWeight: 600 }}>Orientação Eixos (°)</span>
            <button
              type="button"
              className={`btn btn-xs${props.pickClipFaceMode ? ' is-active' : ''}`}
              onClick={props.onTogglePickClipFace}
              title="Clique em uma parede ou plano inclinado do edifício para alinhar os eixos de corte"
            >
              {props.pickClipFaceMode ? 'Clique na Face...' : 'Capturar Face'}
            </button>
          </div>

          {clipAxes.sourceElementName && (
            <div style={{ fontSize: '0.7rem', color: 'var(--brand)' }}>
              Plano alinhado a: <strong>{clipAxes.sourceElementName}</strong>
            </div>
          )}

          {(
            [
              { key: 'rotZDeg', label: 'Z°', aria: 'Rotação no eixo Z em graus' },
              { key: 'rotXDeg', label: 'X°', aria: 'Inclinação no eixo X em graus' },
              { key: 'rotYDeg', label: 'Y°', aria: 'Inclinação no eixo Y em graus' }
            ] as const
          ).map(({ key, label, aria }) => (
            <div className="axis-rot-row" key={key}>
              <span className="axis-tag">{label}</span>
              <input
                type="range"
                className="studio-range"
                min={-90}
                max={90}
                step={0.5}
                value={clipAxes[key]}
                style={sliderStyle(clipAxes[key], -90, 90)}
                aria-label={aria}
                onChange={(e) =>
                  props.onClipAxesChange({ [key]: Number(e.target.value), sourceElementName: null })
                }
              />
              <input
                type="number"
                className="num-input"
                min={-180}
                max={180}
                step={0.5}
                value={clipAxes[key]}
                aria-label={`${aria} valor numérico`}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) {
                    props.onClipAxesChange({ [key]: v, sourceElementName: null });
                  }
                }}
              />
            </div>
          ))}

          <div className="mini-actions">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() =>
                props.onClipAxesChange({ rotZDeg: Number((clipAxes.rotZDeg - 15).toFixed(1)), sourceElementName: null })
              }
            >
              -15°
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => props.onClipAxesChange({ rotZDeg: 30, sourceElementName: null })}
            >
              30°
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() =>
                props.onClipAxesChange({ rotZDeg: Number((clipAxes.rotZDeg + 15).toFixed(1)), sourceElementName: null })
              }
            >
              +15°
            </button>
            <button
              type="button"
              className="btn btn-xs"
              disabled={!isRotated && props.blocks.length === 0}
              onClick={props.onAlignCameraToAxes}
            >
              Ver Alinhado
            </button>
            {isRotated && (
              <button type="button" className="btn btn-xs" onClick={props.onResetClipAxes}>
                Zerar 0°
              </button>
            )}
          </div>
        </div>

        {(
          [
            { key: 'zMax', label: 'Plano Z Topo', min: limZMin, max: limZMax },
            { key: 'zMin', label: 'Plano Z Base', min: limZMin, max: limZMax },
            { key: 'xMax', label: 'Eixo X Máx', min: limXMin, max: limXMax },
            { key: 'xMin', label: 'Eixo X Mín', min: limXMin, max: limXMax },
            { key: 'yMax', label: 'Eixo Y Máx', min: limYMin, max: limYMax },
            { key: 'yMin', label: 'Eixo Y Mín', min: limYMin, max: limYMax }
          ] as const
        ).map(({ key, label, min, max }) => (
          <div className="cut-row" key={key}>
            <div className="cut-label">
              <span>{label}</span>
              <span className="mono">{clipValues[key].toFixed(2)} m</span>
            </div>
            <input
              type="range"
              className="studio-range"
              min={min}
              max={max}
              step={0.05}
              value={clipValues[key]}
              style={sliderStyle(clipValues[key], min, max)}
              aria-label={label}
              onChange={(e) => props.onClipValuesChange({ ...clipValues, [key]: Number(e.target.value) })}
            />
          </div>
        ))}
      </section>

      {/* Pavimentos */}
      {props.levels.length > 0 && (
        <section className="nav-section">
          <div className="nav-section-header">
            <h2>Pavimentos</h2>
            <span className="badge-count">{props.levels.length}</span>
          </div>
          {props.levels.map((lv) => (
            <div className="level-row" key={`${lv.blockId}-${lv.id}`}>
              <div className="row-top">
                <span className="row-title" title={`${lv.name} (${lv.fileName})`}>
                  {lv.name}
                </span>
                <span className="mono" style={{ fontSize: '0.72rem' }}>
                  {lv.elevation.toFixed(2)} m
                </span>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => props.onApplyFloorCut(lv.elevation + 1.45)}
                >
                  Cortar
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </aside>
  );
}
