import { useState } from 'react';
import { SECTOR_BY_ID } from '../bim/sectors';
import type { BimElement, BimPropertySet, SectorId } from '../types/bim';

interface RightInspectorProps {
  selectedInfo: {
    compositeId: string;
    blockId: string;
    fileName: string;
    element: BimElement;
    propertySets: BimPropertySet[];
  } | null;
  elements: Array<{
    compositeId: string;
    blockId: string;
    fileName: string;
    id: number;
    name: string;
    category: string;
    sectorId: SectorId;
    typeName: string | null;
    levelName: string | null;
  }>;
  hasHiddenElements: boolean;
  sectorColors?: Partial<Record<SectorId, string>>;
  onSelectElement: (compositeId: string, zoomTo: boolean) => void;
  onMeasureElement: (compositeId: string) => void;
  onHideElement: (compositeId: string) => void;
  onShowAllHidden: () => void;
  onCollapseRight: () => void;
}

export function RightInspector(props: RightInspectorProps) {
  const [tab, setTab] = useState<'props' | 'tree'>('props');
  const [search, setSearch] = useState('');

  const query = search.trim().toLowerCase();
  const filteredElements = query
    ? props.elements
        .filter(
          (e) =>
            e.name.toLowerCase().includes(query) ||
            e.category.toLowerCase().includes(query) ||
            (e.typeName || '').toLowerCase().includes(query) ||
            (e.levelName || '').toLowerCase().includes(query)
        )
        .slice(0, 180)
    : props.elements.slice(0, 180);

  return (
    <aside className="right-inspector" aria-label="Inspetor de propriedades e árvore BIM">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.45rem 0.65rem',
          borderBlockEnd: '1px solid var(--border-subtle)'
        }}
      >
        <strong style={{ fontSize: '0.78rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Inspetor BIM
        </strong>
        <button type="button" className="btn btn-xs btn-ghost" onClick={props.onCollapseRight}>
          Recolher ▸
        </button>
      </div>

      <div className="inspector-tabs" role="tablist" aria-label="Abas do inspetor BIM">
        <button
          type="button"
          role="tab"
          id="tab-props"
          className="inspector-tab"
          aria-selected={tab === 'props'}
          onClick={() => setTab('props')}
        >
          Propriedades
        </button>
        <button
          type="button"
          role="tab"
          id="tab-tree"
          className="inspector-tab"
          aria-selected={tab === 'tree'}
          onClick={() => setTab('tree')}
        >
          Árvore ({props.elements.length})
        </button>
      </div>

      <div role="tabpanel" aria-labelledby="tab-props" hidden={tab !== 'props'} className="inspector-panel">
        {props.hasHiddenElements && (
          <div style={{ marginBlockEnd: '0.55rem' }}>
            <button type="button" className="btn btn-xs is-active" onClick={props.onShowAllHidden}>
              Reexibir elementos ocultos
            </button>
          </div>
        )}

        {!props.selectedInfo ? (
          <p className="muted" style={{ margin: 0, fontSize: '0.76rem' }}>
            Clique em qualquer componente na vista 3D ou na Árvore BIM para inspecionar suas cotas e PropertySets.
          </p>
        ) : (
          <div>
            <div className="block-card">
              <div className="row-top">
                <span
                  className="color-dot"
                  style={{
                    background:
                      props.sectorColors?.[props.selectedInfo.element.sectorId] ||
                      SECTOR_BY_ID.get(props.selectedInfo.element.sectorId)?.color ||
                      '#94a3b8'
                  }}
                />
                <span className="row-title" title={props.selectedInfo.element.name}>
                  {props.selectedInfo.element.name}
                </span>
              </div>
              <div className="row-meta">
                <span>Classe: {props.selectedInfo.element.category}</span>
                <span>Setor: {SECTOR_BY_ID.get(props.selectedInfo.element.sectorId)?.name || 'Outros'}</span>
              </div>
              <div className="row-meta">
                <span>Arquivo: {props.selectedInfo.fileName}</span>
                {props.selectedInfo.element.ifcGuid && (
                  <span className="mono">GUID: {props.selectedInfo.element.ifcGuid}</span>
                )}
              </div>
              <div className="mini-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={() => props.onSelectElement(props.selectedInfo!.compositeId, true)}
                >
                  Zoom na Peça
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => props.onMeasureElement(props.selectedInfo!.compositeId)}
                >
                  Medir Cotas
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => props.onHideElement(props.selectedInfo!.compositeId)}
                >
                  Ocultar Peça
                </button>
              </div>
            </div>

            {props.selectedInfo.propertySets.length === 0 ? (
              <p className="muted" style={{ fontSize: '0.74rem' }}>
                Nenhum PropertySet IFC detalhado anexado a este elemento.
              </p>
            ) : (
              props.selectedInfo.propertySets.map((ps) => (
                <div className="pset-card" key={ps.id}>
                  <div className="pset-title">{ps.name}</div>
                  {ps.properties.map((p, idx) => (
                    <div className="pset-row" key={idx}>
                      <span className="muted">{p.name}</span>
                      <span className="mono" style={{ textAlign: 'right' }}>
                        {p.valueText}
                      </span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div role="tabpanel" aria-labelledby="tab-tree" hidden={tab !== 'tree'} className="inspector-panel">
        <input
          type="search"
          className="search-input"
          value={search}
          placeholder="Filtrar elemento, classe IFC ou pavimento..."
          aria-label="Filtrar elementos na árvore BIM"
          onChange={(e) => setSearch(e.target.value)}
        />

        {filteredElements.length === 0 ? (
          <p className="muted" style={{ fontSize: '0.75rem' }}>
            Nenhum elemento encontrado.
          </p>
        ) : (
          filteredElements.map((el) => (
            <button
              key={el.compositeId}
              type="button"
              className={`tree-row${props.selectedInfo?.compositeId === el.compositeId ? ' is-selected' : ''}`}
              onClick={() => props.onSelectElement(el.compositeId, true)}
            >
              <span className="row-title" style={{ fontWeight: 500 }}>
                {el.name}
              </span>
              <span className="badge-count">{el.category}</span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}
