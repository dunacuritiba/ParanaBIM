import type { MeasureMode, MeasurementResult, SavedMetricItem } from '../types/bim';

interface CalcToolboxProps {
  measureMode: MeasureMode;
  onModeChange: (mode: MeasureMode) => void;
  onFinishPolygon: () => void;
  onClear: () => void;
  latestResult: MeasurementResult | null;
  history: SavedMetricItem[];
  onClearHistory: () => void;
}

function renderReadout(res: MeasurementResult | null, mode: MeasureMode): string | null {
  if (!res) {
    if (mode === 'ruler') return 'Trena ativa: clique em dois pontos no modelo para medir.';
    if (mode === 'element') return 'Cotas do Elemento: clique em uma viga, pilar, parede ou laje.';
    if (mode === 'area') return 'Área m²: clique nos vértices do polígono (mín. 3 pontos) e finalize.';
    if (mode === 'box') return 'Caixa/Volume: marque 2 cantos da base e depois o 3º ponto de altura.';
    return null;
  }

  switch (res.kind) {
    case 'pending':
      return res.mode === 'area'
        ? `Polígono em andamento (${res.pointCount} pontos) — continue clicando.`
        : `Ponto 1 marcado — clique no próximo ponto para concluir.`;
    case 'ruler':
      return `Distância: ${res.dist.toFixed(2)} m  •  ΔH: ${res.horiz.toFixed(2)} m  •  ΔZ: ${res.dz.toFixed(2)} m  •  Inclinação: ${res.angleDeg.toFixed(1)}°`;
    case 'element':
      return `${res.name}  •  Comp: ${res.length.toFixed(2)} m  •  Espess: ${res.thickness.toFixed(2)} m  •  Alt: ${res.height.toFixed(2)} m  •  Área Topo: ${res.footprintArea.toFixed(2)} m²  •  Vol: ${res.volume.toFixed(2)} m³`;
    case 'area':
      return `Área 3D: ${res.area3d.toFixed(2)} m²  •  Projeção Horiz: ${res.areaHoriz.toFixed(2)} m²  •  Perímetro: ${res.perimeter.toFixed(2)} m`;
    case 'box':
      return `Caixa ${res.width.toFixed(2)} × ${res.depth.toFixed(2)} × ${res.height.toFixed(2)} m  •  Base: ${res.baseArea.toFixed(2)} m²  •  Volume: ${res.volume.toFixed(2)} m³`;
  }
}

export function CalcToolbox(props: CalcToolboxProps) {
  const readout = renderReadout(props.latestResult, props.measureMode);
  const toggle = (m: Exclude<MeasureMode, 'off'>) => props.onModeChange(props.measureMode === m ? 'off' : m);

  return (
    <div className="calc-toolbox" role="region" aria-label="Caixa de ferramentas de cálculo e trena BIM">
      {readout && (
        <div className="calc-readout mono" data-testid="calc-readout">
          {readout}
        </div>
      )}

      <div className="calc-bar">
        <button
          type="button"
          className={`btn btn-xs${props.measureMode === 'ruler' ? ' is-active' : ''}`}
          onClick={() => toggle('ruler')}
        >
          Trena (2 pts)
        </button>

        <button
          type="button"
          className={`btn btn-xs${props.measureMode === 'element' ? ' is-active' : ''}`}
          onClick={() => toggle('element')}
        >
          Cotas Elemento
        </button>

        <button
          type="button"
          className={`btn btn-xs${props.measureMode === 'area' ? ' is-active' : ''}`}
          onClick={() => toggle('area')}
        >
          Área (m²)
        </button>

        {props.measureMode === 'area' && (
          <button type="button" className="btn btn-xs btn-primary" onClick={props.onFinishPolygon}>
            Fechar Polígono
          </button>
        )}

        <button
          type="button"
          className={`btn btn-xs${props.measureMode === 'box' ? ' is-active' : ''}`}
          onClick={() => toggle('box')}
        >
          Volume / Caixa (m³)
        </button>

        <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClear}>
          Limpar Medições
        </button>

        {props.history.length > 0 && (
          <details style={{ marginInlineStart: '0.25rem' }}>
            <summary style={{ cursor: 'pointer', fontSize: '0.73rem', fontWeight: 600 }}>
              Registros ({props.history.length})
            </summary>
            <div
              style={{
                marginBlockStart: '0.35rem',
                maxBlockSize: '130px',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.25rem'
              }}
            >
              {props.history.map((h) => (
                <div key={h.id} style={{ fontSize: '0.72rem' }}>
                  <strong>{h.title}:</strong> <span className="mono">{h.detail}</span>
                </div>
              ))}
              <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClearHistory}>
                Zerar Histórico
              </button>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
