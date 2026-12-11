import { useEffect, useRef } from 'react';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  workerConcurrency: number;
}

export function HelpModal(props: HelpModalProps) {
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
      aria-labelledby="help-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClose={props.onClose}
    >
      <div className="modal-head">
        <h1 id="help-dialog-title">ParanaBIM — Guia Rápido e Arquitetura Client-Side</h1>
        <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClose}>
          Fechar
        </button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div>
          <strong>Navegação 3D / 2D Suave</strong>
          <ul style={{ margin: '0.3rem 0', paddingInlineStart: '1.2rem' }}>
            <li><strong>Botão Esquerdo:</strong> Girar câmera (3D / Planta 3D) ou selecionar elemento.</li>
            <li><strong>Botão Direito / Meio:</strong> Mover vista (Pan).</li>
            <li><strong>Scroll do Mouse:</strong> Zoom suave inercial direcionado ao cursor.</li>
          </ul>
        </div>

        <div>
          <strong>Processamento Paralelo (1 Thread por Arquivo)</strong>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            Cada arquivo <code>.ifc</code> ou <code>.ifczip</code> selecionado abre sua própria thread dedicada em Web Worker (WebAssembly via <code>web-ifc</code>, até {props.workerConcurrency} arquivos simultâneos). Um único arquivo nunca é repartido entre threads, garantindo geometria íntegra sem corrupção, e o cache IndexedDB acelera reaberturas.
          </p>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            <strong>Nota sobre .NWC/.NWD:</strong> Esta versão 100% React + TypeScript roda inteiramente no navegador sem backend .NET. Arquivos binários proprietários Navisworks devem ser exportados como <code>.IFC</code> antes do carregamento.
          </p>
        </div>

        <div>
          <strong>Cortes Orientados nos Eixos X, Y, Z</strong>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            Ajuste os ângulos X°, Y°, Z° manualmente ou ative <strong>Capturar Face</strong> para clicar em qualquer parede/laje inclinada da edificação (como em ângulo de 30°): toda a Section Box alinha instantaneamente ao prédio.
          </p>
        </div>
      </div>
    </dialog>
  );
}
