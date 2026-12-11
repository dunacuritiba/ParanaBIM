export interface GoogleWorkspaceClaims {
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  hd?: string;
  name?: string;
  picture?: string;
  aud?: string;
  iss?: string;
  exp?: number | string;
}

export interface AuthSession {
  sub: string;
  email: string;
  hd: string;
  name: string;
  picture?: string;
  expMs: number;
}

const SESSION_KEY = 'paranabim_prgov_session_v1';

/**
 * Checks strictly whether a domain belongs to the Paraná State Government Workspace
 * (exact `pr.gov.br` or subdomain ending in `.pr.gov.br`, rejecting lookalikes like `fapr.gov.br` or `pr.gov.br.evil.com`).
 */
export function isPrGovBrDomain(domain: string | null | undefined): boolean {
  if (!domain) return false;
  const normalized = domain.trim().toLowerCase().replace(/\.$/, '');
  return normalized === 'pr.gov.br' || normalized.endsWith('.pr.gov.br');
}

export function extractEmailDomain(email: string | null | undefined): string {
  if (!email) return '';
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '';
  const local = trimmed.slice(0, atIdx);
  if (/\s/.test(local)) return '';
  return trimmed.slice(atIdx + 1);
}

/**
 * Validates Google ID token claims strictly for Paraná Google Workspace accounts (`*.pr.gov.br`).
 */
export function validatePrGovAccount(
  claims: GoogleWorkspaceClaims,
  expectedClientId: string,
  nowMs = Date.now()
): { ok: true; session: AuthSession } | { ok: false; error: string } {
  const email = (claims.email || '').trim().toLowerCase();
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  const hd = (claims.hd || '').trim().toLowerCase();
  const aud = (claims.aud || '').trim();
  const expSec = typeof claims.exp === 'number' ? claims.exp : Number(claims.exp || 0);
  const expMs = expSec * 1000;

  if (claims.iss && claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
    return { ok: false, error: 'Emissor de autenticação inválido (não é conta Google oficial).' };
  }

  if (expectedClientId && aud !== expectedClientId) {
    return { ok: false, error: 'Token OAuth não corresponde ao Client ID configurado para o ParanaBIM.' };
  }

  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { ok: false, error: 'Sua sessão Google expirou. Faça login novamente.' };
  }

  if (!verified || !email) {
    return { ok: false, error: 'Conta Google sem e-mail verificado.' };
  }

  const emailDomain = extractEmailDomain(email);
  if (!isPrGovBrDomain(emailDomain)) {
    return {
      ok: false,
      error: `Acesso negado para "${email}". Este sistema é exclusivo para servidores com conta Google Workspace @pr.gov.br ou @*.pr.gov.br.`
    };
  }

  if (!isPrGovBrDomain(hd)) {
    return {
      ok: false,
      error: `A conta "${email}" não pertence a uma organização Google Workspace *.pr.gov.br autorizada.`
    };
  }

  return {
    ok: true,
    session: {
      sub: claims.sub || email,
      email,
      hd,
      name: (claims.name || email.split('@')[0]).trim(),
      picture: claims.picture,
      expMs
    }
  };
}

export function decodeJwtPayload(jwt: string): GoogleWorkspaceClaims {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de token JWT inválido.');
  }
  const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const jsonText = new TextDecoder().decode(bytes);
  return JSON.parse(jsonText) as GoogleWorkspaceClaims;
}

export function loadStoredAuthSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed || typeof parsed.expMs !== 'number' || parsed.expMs <= Date.now() + 30_000) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    if (!isPrGovBrDomain(extractEmailDomain(parsed.email)) || !isPrGovBrDomain(parsed.hd)) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage restriction
  }
}

export function clearAuthSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore
  }
}
