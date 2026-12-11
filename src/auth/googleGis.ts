import {
  decodeJwtPayload,
  validatePrGovAccount,
  type AuthSession,
  type GoogleWorkspaceClaims
} from './prGovAuth';

interface GoogleAccountsId {
  initialize: (config: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    use_fedcm_for_prompt?: boolean;
    hd?: string;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
      shape?: 'rectangular' | 'pill' | 'circle' | 'square';
      logo_alignment?: 'left' | 'center';
      width?: number | string;
      locale?: string;
    }
  ) => void;
  disableAutoSelect?: () => void;
  revoke?: (hint: string, done: () => void) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId;
      };
    };
  }
}

const GSI_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';
let gsiPromise: Promise<GoogleAccountsId> | null = null;

export function getGoogleClientId(): string {
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';
}

export function loadGoogleIdentityServices(): Promise<GoogleAccountsId> {
  if (window.google?.accounts?.id) {
    return Promise.resolve(window.google.accounts.id);
  }
  if (gsiPromise) return gsiPromise;

  gsiPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.google?.accounts?.id) resolve(window.google.accounts.id);
        else reject(new Error('Google Identity Services não respondeu após carregamento.'));
      });
      existing.addEventListener('error', () => {
        reject(new Error('Falha ao carregar https://accounts.google.com/gsi/client.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.id) {
        resolve(window.google.accounts.id);
      } else {
        reject(new Error('SDK Google Identity Services indisponível nesta página.'));
      }
    };
    script.onerror = () => {
      gsiPromise = null;
      reject(new Error('Não foi possível conectar aos servidores de login Google (accounts.google.com).'));
    };
    document.head.appendChild(script);
  });

  return gsiPromise;
}

/**
 * Verifies Google credential both locally and online via Google's tokeninfo endpoint,
 * then strictly enforces `@*.pr.gov.br` Google Workspace domain ownership.
 */
export async function verifyAndAuthorizeGoogleCredential(
  credentialJwt: string,
  expectedClientId: string
): Promise<AuthSession> {
  const localClaims = decodeJwtPayload(credentialJwt);
  const localCheck = validatePrGovAccount(localClaims, expectedClientId);
  if (!localCheck.ok) {
    throw new Error(localCheck.error);
  }

  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credentialJwt)}`
  );
  if (!res.ok) {
    throw new Error('Falha na validação criptográfica do token junto aos servidores Google.');
  }
  const serverClaims = (await res.json()) as GoogleWorkspaceClaims;
  const serverCheck = validatePrGovAccount(serverClaims, expectedClientId);
  if (!serverCheck.ok) {
    throw new Error(serverCheck.error);
  }

  return serverCheck.session;
}

export function signOutGoogleGis(emailHint?: string): void {
  try {
    window.google?.accounts?.id?.disableAutoSelect?.();
    if (emailHint) {
      window.google?.accounts?.id?.revoke?.(emailHint, () => {});
    }
  } catch {
    // Ignore cleanup failures
  }
}
