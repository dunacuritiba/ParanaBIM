import { useState, type FormEvent } from 'react';
import type { ChatMessage } from '../types/bim';

interface GeminiDrawerProps {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  busy: boolean;
  includeScreenshot: boolean;
  onToggleScreenshot: (next: boolean) => void;
  onSendMessage: (text: string) => void;
  onClearChat: () => void;
}

const QUICK_PROMPTS = [
  'Resuma a estrutura e setores carregados',
  'Isole o setor de elétrica no modelo',
  'Ative a Planta 3D no pavimento térreo',
  'Encontre vigas e foque em uma delas'
];

export function GeminiDrawer(props: GeminiDrawerProps) {
  const [draft, setDraft] = useState('');

  if (!props.open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const txt = draft.trim();
    if (!txt || props.busy) return;
    setDraft('');
    props.onSendMessage(txt);
  };

  return (
    <section className="gemini-drawer" aria-label="Chat com Assistente BIM Gemini">
      <div className="gemini-drawer-header">
        <div>
          <strong style={{ fontSize: '0.84rem' }}>Assistente IA — Gemini</strong>
          <div className="muted" style={{ fontSize: '0.68rem' }}>
            Coordenador BIM com leitura e controle ativo do modelo
          </div>
        </div>
        <div className="mini-actions">
          <button type="button" className="btn btn-xs btn-ghost" onClick={props.onClearChat}>
            Limpar
          </button>
          <button type="button" className="btn btn-xs btn-ghost" aria-label="Fechar chat Gemini" onClick={props.onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="gemini-messages">
        {props.messages.length === 0 ? (
          <div className="chat-bubble chat-bubble-model">
            Olá! Sou o assistente Gemini integrado ao ParanaBIM. Posso consultar propriedades IFC, quantificar elementos ou executar ações diretas na cena (como isolar disciplinas, aplicar cortes de pavimento e focar peças).
          </div>
        ) : (
          props.messages.map((m) => (
            <div
              key={m.id}
              className={`chat-bubble ${m.role === 'user' ? 'chat-bubble-user' : 'chat-bubble-model'}`}
            >
              <div>{m.text}</div>
              {m.actionsExecuted && m.actionsExecuted.length > 0 && (
                <div className="mini-actions" style={{ marginBlockStart: '0.35rem' }}>
                  {m.actionsExecuted.map((act, idx) => (
                    <span key={idx} className="badge-count">
                      ⚡ {act}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        {props.busy && (
          <div className="chat-bubble chat-bubble-model muted">Consultando modelo e ferramentas BIM...</div>
        )}
      </div>

      <div className="gemini-chips">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            className="btn btn-xs"
            disabled={props.busy}
            onClick={() => props.onSendMessage(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <form className="gemini-form" onSubmit={handleSubmit}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.72rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={props.includeScreenshot}
            onChange={(e) => props.onToggleScreenshot(e.target.checked)}
          />
          Anexar captura visual 3D atual à pergunta
        </label>

        <div className="gemini-input-row">
          <input
            type="text"
            value={draft}
            placeholder="Pergunte sobre os blocos ou comande a vista 3D..."
            aria-label="Mensagem para o assistente Gemini"
            disabled={props.busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={props.busy || !draft.trim()}>
            Enviar
          </button>
        </div>
      </form>
    </section>
  );
}
