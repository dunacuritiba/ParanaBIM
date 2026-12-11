# ParanaBIM — Visualizador BIM 2D/3D em React + TypeScript

Sistema web estático 100% client-side desenvolvido em **React 19 + TypeScript + Vite + Three.js + Web-IFC**, projetado para inspeção federada de projetos `.IFC` e `.IFCZIP`, cortes em eixos rotacionáveis (`X, Y, Z`), medições CAD/BIM e assistência por IA com **Gemini Interactions API**.

## Principais Recursos

- **Parsing 100% Client-Side com Web Workers dedicados (1 thread por arquivo):** cada arquivo `.ifc` ou `.ifczip` é processado integralmente em sua própria thread isolada usando `web-ifc` (WASM) e `fflate`, mantendo múltiplos uploads em paralelo sem fragmentar ou corromper geometria intra-arquivo.
- **Cache Local em IndexedDB:** modelos processados (metadados, Psets e lotes WebGL pré-mesclados) ficam armazenados localmente no navegador para reabertura instantânea, com painel de gerenciamento e exclusão individual ou total.
- **Vistas 3D, Planta 3D, 2D Planta e 2D Corte:** câmera perspectiva e ortográfica com zoom inercial suave, órbita controlada, bússola 3D interativa e presets de câmera.
- **Setores e Disciplinas Automáticos:** classificação em 11 disciplinas (`Topografia`, `Fundação`, `Estrutura`, `Alvenaria`, `Cobertura`, `Esquadrias`, `Elétrica`, `Hidrossanitária`, `Climatização`, `Acabamentos`, `Outros`) com isolamento, ocultação, Raio-X e explosão vertical de camadas.
- **Cortes Rotacionáveis X, Y, Z + Captura de Face:** rotacione os 6 planos da Section Box conforme o ângulo da edificação (ex.: 30°) ou ative **Capturar Face** para alinhar diretamente pela face clicada no 3D.
- **Ferramentas de Cálculo CAD/BIM:** Trena (2 pts), Cotas do Elemento (comprimento, espessura, altura, área e volume), Área Poligonal (`m²`) e Volume/Caixa (`m³`) com projeção de etiquetas na tela.
- **Assistente IA (Gemini):** chat embarcado via `@google/genai` (Interactions API) conectado à cena BIM carregada e com captura visual opcional.

## Desenvolvimento Local

```bash
npm install
npm run dev
```

Para build de produção e testes:

```bash
npm run typecheck
npm test
npm run build
```

Configure suas credenciais localmente em `.env.local` (ignorado pelo git; veja `.env.example`):

```env
VITE_GOOGLE_CLIENT_ID=seu_client_id.apps.googleusercontent.com
VITE_GEMINI_API_KEY=sua_chave_aqui
VITE_GEMINI_MODEL=gemini-3.5-flash-lite
```

No GitHub Pages, adicione `VITE_GOOGLE_CLIENT_ID` (obrigatório para o login Google Workspace `*.pr.gov.br`) e opcionalmente `VITE_GEMINI_API_KEY` em **Settings → Secrets and variables → Actions**. No Google Cloud Console, autorize as origens JavaScript `http://localhost:5173` e `https://dunacuritiba.github.io` no Client ID OAuth 2.0 Web.
