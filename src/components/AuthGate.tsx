import { useEffect, useRef, useState } from 'react';
import {
  getGoogleClientId,
  loadGoogleIdentityServices,
  verifyAndAuthorizeGoogleCredential
} from '../auth/googleGis';
import type { AuthSession } from '../auth/prGovAuth';

interface AuthGateProps {
  onAuthenticated: (session: AuthSession) => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const buttonHostRef = useRef<HTMLDivElement>(null);
  const clientId = getGoogleClientId();

  const [status, setStatus] = useState<'loading' | 'ready' | 'verifying' | 'unconfigured'>(
    clientId ? 'loading' : 'unconfigured'
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showConfigHelp, setShowConfigHelp] = useState(false);

  useEffect(() => {
    if (!clientId) {
      setStatus('unconfigured');
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const gsi = await loadGoogleIdentityServices();
        if (cancelled) return;

        gsi.initialize({
          client_id: clientId,
          auto_select: false,
          cancel_on_tap_outside: true,
          use_fedcm_for_prompt: true,
          callback: async (resp) => {
            if (!resp?.credential) {
              setErrorMsg('Login Google cancelado ou sem credencial válida.');
              return;
            }
            setErrorMsg(null);
            setStatus('verifying');
            try {
              const session = await verifyAndAuthorizeGoogleCredential(resp.credential, clientId);
              if (!cancelled) {
                onAuthenticated(session);
              }
            } catch (err) {
              if (!cancelled) {
                setStatus('ready');
                setErrorMsg(err instanceof Error ? err.message : String(err));
              }
            }
          }
        });

        if (buttonHostRef.current) {
          buttonHostRef.current.replaceChildren();
          gsi.renderButton(buttonHostRef.current, {
            theme: 'filled_blue',
            size: 'large',
            text: 'signin_with',
            shape: 'rectangular',
            logo_alignment: 'left',
            width: 310,
            locale: 'pt-BR'
          });
        }
        setStatus('ready');
      } catch (err) {
        if (!cancelled) {
          setStatus('ready');
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [clientId, onAuthenticated]);

  return (
    <main className="auth-gate-shell">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand-row">
          <div className="brand-mark" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" />
              <path d="M3 7l9 5 9-5" />
              <path d="M12 12v10" />
            </svg>
          </div>
          <div style={{ flex: 1 }}>
            <h1 id="auth-title" style={{ margin: 0, fontSize: '1.15rem' }}>
              ParanaBIM
            </h1>
            <span className="muted" style={{ fontSize: '0.76rem' }}>
              Acesso Institucional — Governo do Estado do Paraná
            </span>
          </div>
          <span className="badge-count mono">/entrar</span>
        </div>

        <p style={{ margin: '0.9rem 0 0.5rem', fontSize: '0.86rem' }}>
          Uso exclusivo para servidores públicos estaduais autenticados via conta{' '}
          <strong>Google Workspace (*.pr.gov.br)</strong>.
        </p>

        <div className="auth-domain-pill">
          Domínios aceitos: <span className="mono">@pr.gov.br</span> e{' '}
          <span className="mono">@*.pr.gov.br</span> (ex.: <span className="mono">@secid.pr.gov.br</span>)
        </div>

        <div className="auth-signin-box">
          {status === 'loading' && (
            <p className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
              Carregando autenticação Google Workspace...
            </p>
          )}
          {status === 'verifying' && (
            <p className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
              Validando credencial institucional *.pr.gov.br...
            </p>
          )}

          {status === 'unconfigured' ? (
            <button
              type="button"
              className="btn-google-cta"
              onClick={() => setShowConfigHelp(true)}
            >
              <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.6 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z" />
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.1 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C41 35.4 44 30.1 44 24c0-1.3-.1-2.6-.4-3.9z" />
              </svg>
              <span>Entrar com Google (@pr.gov.br)</span>
            </button>
          ) : (
            <div
              ref={buttonHostRef}
              className="auth-google-btn-host"
              hidden={status === 'verifying'}
              aria-label="Entrar com conta Google Workspace pr.gov.br"
            />
          )}
        </div>

        {(status === 'unconfigured' || showConfigHelp) && !clientId && (
          <div className="auth-alert auth-alert-warn" role="alert">
            <strong>Falta configurar o OAuth Client ID do Google (`VITE_GOOGLE_CLIENT_ID`).</strong>
            <p style={{ margin: '0.35rem 0 0' }}>
              Para que o login com o Google funcione na rota <code>/entrar</code>, crie um Client ID OAuth 2.0 Web no
              Google Cloud Console com as origens <code>http://localhost:5173</code> e{' '}
              <code>https://dunacuritiba.github.io</code> e informe <code>VITE_GOOGLE_CLIENT_ID</code> em{' '}
              <code>.env.local</code> (local) ou em <strong>GitHub → Secrets → Actions</strong>.
            </p>
          </div>
        )}

        {errorMsg && (
          <div className="auth-alert auth-alert-error" role="alert">
            {errorMsg}
          </div>
        )}

        <p className="muted" style={{ margin: '0.9rem 0 0', fontSize: '0.72rem' }}>
          Contas pessoais (<code>@gmail.com</code>) e outros domínios externos são bloqueados automaticamente na validação do Workspace.
        </p>
      </section>
    </main>
  );
}
