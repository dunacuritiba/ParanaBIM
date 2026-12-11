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
          <strong>Conversão GLB/Meshopt + Processamento Paralelo (1 Thread por Arquivo)</strong>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            Quando o servidor conversor Node.js está online, arquivos <code>.ifc</code> são comprimidos em{' '}
            <strong>Gzip no navegador</strong>, enviados em chunks paralelos de 5 MB e convertidos em uma thread{' '}
            <code>worker_threads</code> dedicada por arquivo para <strong>.GLB com compressão Meshopt</strong>{' '}
            (<code>EXT_meshopt_compression</code> + <code>KHR_mesh_quantization</code>), carregando direto na GPU e
            sendo salvos no cache IndexedDB para abertura instantânea.
          </p>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            Em hospedagem estática (como GitHub Pages) ou offline, o sistema alterna automaticamente para Web Workers{' '}
            <code>web-ifc</code> locais (até {props.workerConcurrency} arquivos simultâneos, 1 thread por arquivo) e
            também aceita arquivos <code>.glb</code> / <code>.gltf</code> diretamente.
          </p>
          <p className="muted" style={{ margin: '0.3rem 0' }}>
            <strong>Nota sobre .NWC/.NWD:</strong> Arquivos binários proprietários Navisworks devem ser exportados como{' '}
            <code>.IFC</code> ou <code>.GLB</code> antes do carregamento.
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
