import type { AuthSession } from '../auth/prGovAuth';
import type { ViewMode } from '../types/bim';

interface TopHeaderProps {
  user: AuthSession;
  onSignOut: () => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onLoadDemo: () => void;
  onLoadAngledDemo: () => void;
  onToggleLibrary: () => void;
  cacheCount: number;
  geminiOpen: boolean;
  onToggleGemini: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenHelp: () => void;
}

const VIEW_MODES: ReadonlyArray<{ id: ViewMode; label: string }> = [
  { id: '3d', label: '3D' },
  { id: 'plan-3d', label: 'Planta 3D' },
  { id: '2d-plan', label: '2D Planta' },
  { id: '2d-section', label: '2D Corte' }
];

export function TopHeader(props: TopHeaderProps) {
  return (
    <header className="app-header">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" />
            <path d="M3 7l9 5 9-5" />
            <path d="M12 12v10" />
          </svg>
        </div>
        <div className="brand-text">
          <h1>ParanaBIM</h1>
          <span className="brand-subtitle">Coordenação BIM 2D/3D • React + Web Workers</span>
        </div>
      </div>

      <div className="header-controls">
        <label className="btn btn-primary" htmlFor="ifc-file-input">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          Abrir .IFC / .IFCZIP
        </label>
        <input
          id="ifc-file-input"
          className="visually-hidden"
          type="file"
          accept=".ifc,.ifczip,.nwc,.nwd"
          multiple
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              props.onUploadFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <button type="button" className="btn" onClick={props.onLoadDemo}>
          Demo .IFC
        </button>

        <button
          type="button"
          className="btn"
          title="Adiciona bloco rotacionado a 30° para testar corte em eixos X/Y/Z"
          onClick={props.onLoadAngledDemo}
        >
          Demo 30°
        </button>

        <div className="segmented-control" role="group" aria-label="Modo de visualização">
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`seg-btn${props.viewMode === m.id ? ' is-active' : ''}`}
              onClick={() => props.onViewModeChange(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="header-actions">
        <button
          type="button"
          className={`btn${props.geminiOpen ? ' is-active' : ''}`}
          onClick={props.onToggleGemini}
        >
          Assistente IA
        </button>

        <button type="button" className="btn" onClick={props.onToggleLibrary}>
          Arquivos Salvos ({props.cacheCount})
        </button>

        <button
          type="button"
          className="btn btn-ghost"
          aria-label="Alternar tema claro ou escuro"
          onClick={props.onToggleTheme}
        >
          {props.theme === 'dark' ? 'Claro' : 'Escuro'}
        </button>

        <button type="button" className="btn btn-ghost" onClick={props.onOpenHelp}>
          Ajuda
        </button>

        <div className="user-pill" title={`Autenticado como ${props.user.name} (${props.user.email})`}>
          {props.user.picture ? (
            <img src={props.user.picture} alt="" className="user-avatar" referrerPolicy="no-referrer" />
          ) : (
            <span className="user-avatar-fallback" aria-hidden="true">
              {props.user.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="user-email mono">{props.user.email}</span>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title="Encerrar sessão institucional"
            onClick={props.onSignOut}
          >
            Sair
          </button>
        </div>
      </div>
    </header>
  );
}
