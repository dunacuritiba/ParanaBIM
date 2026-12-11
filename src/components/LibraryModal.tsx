import { useEffect, useRef } from 'react';
import type { CachedModelRecord } from '../types/bim';

interface LibraryModalProps {
  open: boolean;
  onClose: () => void;
  records: Array<Omit<CachedModelRecord, 'scene'>>;
  onOpenCached: (id: string) => void;
  onDeleteCached: (id: string) => void;
  onClearCache: () => void;
}

function formatBytes(b: number): string {
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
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
        <h1 id="lib-dialog-title">Arquivos BIM em Cache Local (IndexedDB)</h1>
        <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClose}>
          Fechar
        </button>
      </div>
      <div className="modal-body">
        <p className="muted" style={{ marginTop: 0 }}>
          Os modelos já processados nos Web Workers ficam armazenados localmente no IndexedDB para reabertura instantânea, sem re-upload.
        </p>

        {props.records.length === 0 ? (
          <p className="muted">Nenhum modelo salvo no cache local ainda.</p>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBlockEnd: '0.6rem' }}>
              <button type="button" className="btn btn-xs btn-danger" onClick={props.onClearCache}>
                Limpar Todo o Cache
              </button>
            </div>
            {props.records.map((rec) => (
              <div className="block-card" key={rec.id}>
                <div className="row-top">
                  <span className="row-title">{rec.fileName}</span>
                  <span className="badge-count">{rec.format}</span>
                </div>
                <div className="row-meta">
                  <span>{rec.elementsWithGeometry.toLocaleString('pt-BR')} elementos</span>
                  <span>{rec.triangleCount.toLocaleString('pt-BR')} triângulos</span>
                  <span>{formatBytes(rec.fileSizeBytes)}</span>
                </div>
                <div className="mini-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => props.onOpenCached(rec.id)}
                  >
                    Carregar na Cena
                  </button>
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
      </div>
    </dialog>
  );
}
