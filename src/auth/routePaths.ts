/**
 * Computes the normalized application base path preserving any hosting subpath
 * (e.g., `/ParanaBIM/` on GitHub Pages or `/` on localhost), stripping any `/entrar` suffix.
 */
export function detectBasePath(pathname: string): string {
  const withoutEntrar = pathname.replace(/\/entrar\/?$/i, '') || '/';
  return withoutEntrar.endsWith('/') ? withoutEntrar : `${withoutEntrar}/`;
}

export function getEntrarPath(pathname: string): string {
  return `${detectBasePath(pathname)}entrar`;
}

export function isEntrarRoute(pathname: string): boolean {
  return /\/entrar\/?$/i.test(pathname);
}
