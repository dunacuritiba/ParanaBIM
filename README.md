# ParanaBIM — Visualizador BIM 2D/3D (IFC & NWC)

Sistema em **.NET 10 (ASP.NET Core)** + **Three.js (WebGL)** para upload e visualização interativa de modelos BIM nos formatos **`.ifc` / `.ifczip`** e **`.nwc` / `.nwd`**.

## Funcionalidades

- **Upload instantâneo de arquivos `.ifc`, `.ifczip`, `.nwc`, `.nwd`** (arraste e solte ou selecione no cabeçalho) com processamento 100% nativo em .NET via [`IfcIO`](https://github.com/IOExtend/IfcIO) e [`NwcIO`](https://github.com/IOExtend/NwcIO) + [`IOScene`](https://github.com/IOExtend/IOScene).
- **Visualização 3D e 2D Ortográfica**:
  - **3D Perspectiva**: órbita livre, presets de câmera (Isométrica, Topo, Frente, Lateral), arestas técnicas CAD e grade de referência.
  - **2D Planta Baixa**: projeção ortográfica vista de topo sem distorção com corte horizontal automático no pavimento.
  - **2D Corte Frontal**: elevação/seção transversal ortográfica.
- **Corte em Camadas & Caixa de Seção**:
  - Planos de corte independentes em **Z (Topo/Base)**, **X (Longitudinal)** e **Y (Transversal)**.
  - Fatiamento automático por **Pavimentos / Níveis** detectados no arquivo.
  - **Explodir Camadas por Setor**: separação vertical progressiva das disciplinas para inspeção em camadas.
- **Visualização por Setores / Disciplinas**:
  - Classificação automática para **Topografia / Topologia**, **Fundação**, **Estrutura**, **Alvenaria / Vedações**, **Cobertura**, **Esquadrias**, **Elétrica**, **Hidrossanitária**, **Climatização / HVAC** e **Acabamentos**.
  - Controles por setor: **Mostrar/Ocultar**, **Isolar**, **Raio-X (RX)** e preset **Destacar Instalações** (deixa alvenaria/estrutura translúcidas).
  - Esquema de cores alternável entre **Cores por Setor**, **Cores Originais do Modelo** e **Modo Técnico Monocromático**.
- **Inspetor BIM & Medição**:
  - Clique em qualquer elemento (respeitando cortes ativos) ou busque na árvore para visualizar **Nome**, **Categoria**, **Setor**, **Pavimento**, **GlobalId** e **PropertySets**.
  - Ferramenta de **Medição Ponto-a-Ponto** (`ΔX`, `ΔY`, `ΔZ` e distância total em metros).

## Como Executar

```bash
cd src/BimViewer.Web
dotnet run
```

Depois acesse a URL exibida no terminal (por padrão `http://localhost:5000` ou `https://localhost:5001`).

## Testes

```bash
dotnet test
```
