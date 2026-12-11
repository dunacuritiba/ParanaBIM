import { useEffect, useRef } from 'react';
import type { CachedModelRecord, ServerModelInfo } from '../types/bim';

interface LibraryModalProps {
  open: boolean;
  onClose: () => void;
  records: Array<Omit<CachedModelRecord, 'scene' | 'glbBytes'>>;
  serverModels: ServerModelInfo[];
  backendOnline: boolean;
  onOpenCached: (id: string) => void;
  onDeleteCached: (id: string) => void;
  onDownloadCachedGlb: (id: string) => void;
  onClearCache: () => void;
  onOpenServerModel: (model: ServerModelInfo) => void;
  onDownloadServerGlb: (model: ServerModelInfo) => void;
  onDeleteServerModel: (id: string) => void;
}

function formatBytes(b: number): string {
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function LibraryModal(props: LibraryModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (props.open && !dlg.open) dlg.showModal();
    else if (!props.open && dlg.open) dlg.close();
  }, [props.open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="lib-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClose={props.onClose}
    >
      <div className="modal-head">
        <h1 id="lib-dialog-title">Arquivos BIM Salvos (GLB/Meshopt &amp; Cache Local)</h1>
        <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClose}>
          Fechar
        </button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {(props.backendOnline || props.serverModels.length > 0) && (
          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
              <strong style={{ fontSize: '0.86rem' }}>Modelos GLB Convertidos no Servidor (Meshopt)</strong>
              <span className="badge-count">{props.serverModels.length}</span>
            </div>
            <p className="muted" style={{ marginTop: 0, fontSize: '0.76rem' }}>
              Arquivos IFC convertidos em segundo plano via <code>worker_threads</code> (1 thread/arquivo) para{' '}
              <code>.glb</code> quantizado com compressão Meshopt.
            </p>
            {props.serverModels.length === 0 ? (
              <p className="muted" style={{ fontSize: '0.76rem' }}>Nenhum arquivo GLB convertido no servidor ainda.</p>
            ) : (
              props.serverModels.map((srv) => (
                <div className="block-card" key={srv.id}>
                  <div className="row-top">
                    <span className="row-title">{srv.fileName}</span>
                    <span className="badge-count">
                      {srv.format}→GLB{srv.savingsPercent > 0 ? ` (-${srv.savingsPercent}%)` : ''}
                    </span>
                  </div>
                  <div className="row-meta">
                    <span>{srv.elementsWithGeometry.toLocaleString('pt-BR')} elementos</span>
                    <span>{srv.triangleCount.toLocaleString('pt-BR')} triângulos</span>
                    <span>
                      {formatBytes(srv.originalBytes)} → {formatBytes(srv.glbBytes)}
                    </span>
                  </div>
                  <div className="mini-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() => props.onOpenServerModel(srv)}
                    >
                      Carregar GLB
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => props.onDownloadServerGlb(srv)}
                    >
                      Baixar .GLB
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => props.onDeleteServerModel(srv.id)}
                    >
                      Excluir do Servidor
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
        )}

        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
            <strong style={{ fontSize: '0.86rem' }}>Cache Local do Navegador (IndexedDB)</strong>
            <span className="badge-count">{props.records.length}</span>
          </div>
          <p className="muted" style={{ marginTop: 0, fontSize: '0.76rem' }}>
            Os modelos otimizados ficam armazenados localmente no navegador para abertura instantânea em GPU, mesmo sem conexão.
          </p>

          {props.records.length === 0 ? (
            <p className="muted" style={{ fontSize: '0.76rem' }}>Nenhum modelo salvo no cache local ainda.</p>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBlockEnd: '0.6rem' }}>
                <button type="button" className="btn btn-xs btn-danger" onClick={props.onClearCache}>
                  Limpar Todo o Cache Local
                </button>
              </div>
              {props.records.map((rec) => (
                <div className="block-card" key={rec.id}>
                  <div className="row-top">
                    <span className="row-title">{rec.fileName}</span>
                    <span className="badge-count">
                      {rec.glbByteLength ? `${rec.format} • GLB` : rec.format}
                    </span>
                  </div>
                  <div className="row-meta">
                    <span>{rec.elementsWithGeometry.toLocaleString('pt-BR')} elementos</span>
                    <span>{rec.triangleCount.toLocaleString('pt-BR')} triângulos</span>
                    <span>
                      {rec.glbByteLength
                        ? `${formatBytes(rec.glbByteLength)} GLB (orig. ${formatBytes(rec.fileSizeBytes)})`
                        : formatBytes(rec.fileSizeBytes)}
                    </span>
                  </div>
                  <div className="mini-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() => props.onOpenCached(rec.id)}
                    >
                      Carregar na Cena
                    </button>
                    {rec.glbByteLength && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => props.onDownloadCachedGlb(rec.id)}
                      >
                        Baixar .GLB
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => props.onDeleteCached(rec.id)}
                    >
                      Excluir do Cache
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </dialog>
  );
}
