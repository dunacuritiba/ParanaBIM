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
          <div>
            <h1 id="auth-title" style={{ margin: 0, fontSize: '1.15rem' }}>
              ParanaBIM
            </h1>
            <span className="muted" style={{ fontSize: '0.76rem' }}>
              Acesso Institucional — Governo do Estado do Paraná
            </span>
          </div>
        </div>

        <p style={{ margin: '0.9rem 0 0.5rem', fontSize: '0.86rem' }}>
          Uso exclusivo para servidores públicos estaduais autenticados via conta{' '}
          <strong>Google Workspace (*.pr.gov.br)</strong>.
        </p>

        <div className="auth-domain-pill">
          Domínios aceitos: <span className="mono">@pr.gov.br</span> e{' '}
          <span className="mono">@*.pr.gov.br</span> (ex.: <span className="mono">@secid.pr.gov.br</span>)
        </div>

        {status === 'unconfigured' ? (
          <div className="auth-alert auth-alert-warn" role="alert">
            <strong>Client ID do Google OAuth não configurado.</strong>
            <p style={{ margin: '0.35rem 0 0' }}>
              Defina <code>VITE_GOOGLE_CLIENT_ID</code> no arquivo <code>.env.local</code> (local) ou em{' '}
              <strong>GitHub Settings → Secrets and variables → Actions</strong> com um Client ID OAuth 2.0 Web
              autorizado no Google Cloud Console (origens <code>http://localhost:5173</code> e{' '}
              <code>https://dunacuritiba.github.io</code>).
            </p>
          </div>
        ) : (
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
            <div
              ref={buttonHostRef}
              className="auth-google-btn-host"
              hidden={status === 'verifying'}
              aria-label="Entrar com conta Google Workspace pr.gov.br"
            />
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
