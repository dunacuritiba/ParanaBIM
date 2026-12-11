import { GoogleGenAI, Interactions } from '@google/genai';
import { SECTOR_CATALOG, normalizeBimText } from '../bim/sectors';
import type { BimSceneMetadata, ChatMessage, GeminiClientAction } from '../types/bim';

const GEMINI_API_KEY = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined)?.trim() || '';
const GEMINI_MODEL = (import.meta.env.VITE_GEMINI_MODEL as string | undefined)?.trim() || 'gemini-3.5-flash-lite';
const MAX_TOOL_ITERATIONS = 4;

const BILINGUAL_ALIASES: Record<string, string[]> = {
  parede: ['wall', 'alvenaria'],
  paredes: ['wall', 'alvenaria'],
  viga: ['beam', 'viga'],
  vigas: ['beam', 'viga'],
  pilar: ['column', 'pilar'],
  pilares: ['column', 'pilar'],
  laje: ['slab', 'floor', 'laje'],
  lajes: ['slab', 'floor', 'laje'],
  porta: ['door', 'porta'],
  portas: ['door', 'porta'],
  janela: ['window', 'janela'],
  janelas: ['window', 'janela'],
  telhado: ['roof', 'telha', 'cobertura'],
  cobertura: ['roof', 'telha', 'cobertura'],
  escada: ['stair', 'escada'],
  tubo: ['pipe', 'tubo', 'hidraulica'],
  tubulacao: ['pipe', 'tubo', 'hidraulica'],
  duto: ['duct', 'duto', 'hvac', 'climatizacao']
};

export interface GeminiAssistantContext {
  viewMode: string;
  colorMode: string;
  lightweightMode: boolean;
  explodeFactor: number;
  selectedCompositeId: string | null;
  clipValues: Record<string, number> | null;
  clipAxesRotation: { rotXDeg: number; rotYDeg: number; rotZDeg: number };
  blocks: Array<{
    id: string;
    fileName: string;
    format: string;
    visible: boolean;
    ghost: boolean;
    triangleCount: number;
    elementsWithGeometry: number;
  }>;
  sectors: Array<{
    id: string;
    name: string;
    elementCount: number;
  }>;
  levels: Array<{
    name: string;
    elevation: number;
    elementCount: number;
  }>;
  activeMeasurement: unknown;
}

export interface GeminiAssistantReply {
  replyText: string;
  actions: GeminiClientAction[];
  modelUsed: string;
  interactionId?: string;
}

const SECTOR_ENUM = SECTOR_CATALOG.map((s) => s.id);

const BIM_TOOLS: Interactions.Tool[] = [
  {
    type: 'function',
    name: 'search_bim_elements',
    description:
      'Busca elementos BIM nos arquivos IFC carregados pelo nome, tipo, categoria IFC, pavimento ou propriedades (retorna compositeId exato).',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: "Termos de busca (ex: 'porta', 'viga', 'telha', 'tubo', 'pilar'). Vazio lista elementos do setor."
        },
        sectorId: { type: 'string', enum: SECTOR_ENUM, description: 'Opcional: filtrar por disciplina/setor.' },
        limit: { type: 'integer', description: 'Quantidade máxima (1 a 30).' }
      },
      required: ['query']
    }
  },
  {
    type: 'function',
    name: 'get_element_properties',
    description: 'Consulta todos os PropertySets (Psets) e metadados BIM detalhados de um elemento pelo compositeId.',
    parameters: {
      type: 'object',
      properties: {
        compositeId: {
          type: 'string',
          description: "Identificador completo '<blockId>:<elementId>' retornado por search_bim_elements ou da seleção atual."
        }
      },
      required: ['compositeId']
    }
  },
  {
    type: 'function',
    name: 'set_view_mode',
    description: 'Alterna o modo de visualização principal do ParanaBIM.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['3d', 'plan-3d', '2d-plan', '2d-section'] }
      },
      required: ['mode']
    }
  },
  {
    type: 'function',
    name: 'set_camera_preset',
    description: 'Ajusta o enquadramento ou ângulo padrão da câmera na cena.',
    parameters: {
      type: 'object',
      properties: {
        preset: { type: 'string', enum: ['fit', 'iso', 'top', 'front', 'side'] }
      },
      required: ['preset']
    }
  },
  {
    type: 'function',
    name: 'control_sector',
    description: 'Controla visibilidade, isolamento ou transparência raio-X de setores/disciplinas BIM.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['isolate', 'show', 'hide', 'ghost', 'highlight_mep', 'show_all'] },
        sectorId: { type: 'string', enum: SECTOR_ENUM }
      },
      required: ['action']
    }
  },
  {
    type: 'function',
    name: 'control_block',
    description: 'Controla visibilidade, isolamento, raio-X ou foco de um arquivo/bloco federado.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['show', 'hide', 'isolate', 'ghost', 'focus', 'show_all'] },
        fileNameContains: { type: 'string' },
        blockId: { type: 'string' }
      },
      required: ['action']
    }
  },
  {
    type: 'function',
    name: 'set_floor_cut',
    description: 'Aplica ou limpa corte horizontal por pavimento ou cota de elevação em metros.',
    parameters: {
      type: 'object',
      properties: {
        levelName: { type: 'string' },
        heightMeters: { type: 'number' },
        reset: { type: 'boolean' }
      }
    }
  },
  {
    type: 'function',
    name: 'focus_element',
    description: 'Seleciona, dá zoom e opcionalmente mede (cotas azuis na tela) ou oculta um elemento BIM específico.',
    parameters: {
      type: 'object',
      properties: {
        compositeId: { type: 'string' },
        measure: { type: 'boolean' },
        hide: { type: 'boolean' }
      },
      required: ['compositeId']
    }
  },
  {
    type: 'function',
    name: 'set_color_mode',
    description: 'Altera o esquema de cores dos blocos/setores na tela.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['sector', 'block', 'original', 'technical'] }
      },
      required: ['mode']
    }
  },
  {
    type: 'function',
    name: 'set_explode_layers',
    description: 'Separa verticalmente as disciplinas/camadas para inspeção (0 a 12 metros).',
    parameters: {
      type: 'object',
      properties: {
        meters: { type: 'number' }
      },
      required: ['meters']
    }
  },
  {
    type: 'function',
    name: 'set_performance_mode',
    description: 'Ativa ou desativa o Modo Leve.',
    parameters: {
      type: 'object',
      properties: {
        lightweight: { type: 'boolean' }
      },
      required: ['lightweight']
    }
  },
  {
    type: 'function',
    name: 'activate_measurement_tool',
    description: 'Ativa, desativa ou limpa as ferramentas de cálculo/trena na tela.',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', enum: ['ruler', 'element', 'area', 'box', 'clear', 'off'] }
      },
      required: ['tool']
    }
  }
];

function executeSearchElements(args: Record<string, unknown>, scenes: BimSceneMetadata[]) {
  const query = String(args.query || '').trim();
  const sectorFilter = typeof args.sectorId === 'string' ? args.sectorId : null;
  const limit = Math.max(1, Math.min(30, Number(args.limit) || 15));
  const terms = normalizeBimText(query)
    .split(/\s+/)
    .filter(Boolean);

  const matches: Array<Record<string, unknown>> = [];
  let totalHits = 0;

  for (const scene of scenes) {
    const levelMap = new Map(scene.summary.levels.map((l) => [l.id, l.name]));
    const psetMap = new Map(scene.propertySets.map((p) => [p.id, p]));

    for (const el of scene.elements) {
      if (!el.hasGeometry) continue;
      if (sectorFilter && el.sectorId !== sectorFilter) continue;

      if (terms.length > 0) {
        const psetText = el.propertySetIds
          .map((pid) => psetMap.get(pid))
          .filter(Boolean)
          .map((ps) => `${ps!.name} ${ps!.properties.map((p) => `${p.name} ${p.valueText}`).join(' ')}`)
          .join(' ');
        const haystack = normalizeBimText(
          `${el.name} ${el.category} ${el.typeName || ''} ${el.sectorId} ${scene.summary.fileName} ${
            el.levelId != null ? levelMap.get(el.levelId) || '' : ''
          } ${psetText}`
        );

        const allMatched = terms.every((t) => {
          if (haystack.includes(t)) return true;
          const aliases = BILINGUAL_ALIASES[t];
          return aliases ? aliases.some((a) => haystack.includes(a)) : false;
        });
        if (!allMatched) continue;
      }

      totalHits++;
      if (matches.length < limit) {
        matches.push({
          compositeId: `${scene.summary.id}:${el.id}`,
          blockFileName: scene.summary.fileName,
          name: el.name,
          category: el.category,
          typeName: el.typeName,
          sectorId: el.sectorId,
          level: el.levelId != null ? levelMap.get(el.levelId) || null : null,
          ifcGuid: el.ifcGuid
        });
      }
    }
  }

  return { totalHits, returnedCount: matches.length, elements: matches };
}

function executeGetElementProperties(args: Record<string, unknown>, scenes: BimSceneMetadata[]) {
  const cid = String(args.compositeId || '');
  const [blockId, rawElId] = cid.split(':');
  const elId = Number(rawElId);
  const scene = scenes.find((s) => s.summary.id === blockId);
  if (!scene) return { error: `Bloco '${blockId}' não encontrado.` };
  const el = scene.elements.find((e) => e.id === elId);
  if (!el) return { error: `Elemento '${cid}' não encontrado.` };

  const level = el.levelId != null ? scene.summary.levels.find((l) => l.id === el.levelId)?.name || null : null;
  const propertySets = scene.propertySets
    .filter((ps) => el.propertySetIds.includes(ps.id))
    .map((ps) => ({ name: ps.name, properties: ps.properties }));

  return {
    compositeId: cid,
    blockFileName: scene.summary.fileName,
    name: el.name,
    category: el.category,
    typeName: el.typeName,
    sectorId: el.sectorId,
    level,
    ifcGuid: el.ifcGuid,
    propertySets
  };
}

function buildSystemInstruction(context: GeminiAssistantContext | null): string {
  const parts = [
    'Você é o Assistente BIM Inteligente embarcado no ParanaBIM (aplicação React + TypeScript para visualização e coordenação BIM de arquivos .IFC / .IFCZIP no navegador).',
    'Responda sempre em Português do Brasil (pt-BR), de forma clara, técnica, direta e útil para engenheiros, arquitetos e orçamentistas.',
    'Regras importantes:',
    '1. Baseie números, elementos, setores e medidas EXCLUSIVAMENTE nos dados reais do contexto abaixo, nas ferramentas executadas ou na captura de tela enviada.',
    '2. Quando o usuário pedir uma ação visual no modelo (ex: isolar elétrica, cortar no térreo, buscar/focar/medir elemento, abrir planta 3D, ativar Modo Leve), CHAME as ferramentas de viewport correspondentes além de explicar o resultado.',
    '3. Para encontrar elementos antes de usar focus_element, use search_bim_elements para obter o compositeId exato.',
    ''
  ];

  if (context) {
    parts.push('=== ESTADO ATUAL DA CENA BIM ===', JSON.stringify(context));
  } else {
    parts.push('Nenhum bloco carregado na cena no momento.');
  }
  return parts.join('\n');
}

function extractTextFromSteps(steps: Interactions.Step[] | undefined): string {
  if (!steps) return '';
  const chunks: string[] = [];
  for (const step of steps) {
    if (step.type === 'model_output' && step.content) {
      for (const c of step.content) {
        if (c.type === 'text' && c.text) chunks.push(c.text);
      }
    }
  }
  return chunks.join('\n').trim();
}

export async function askGeminiAssistant(params: {
  messages: ChatMessage[];
  context: GeminiAssistantContext | null;
  scenes: BimSceneMetadata[];
  screenshotDataUrl?: string | null;
  previousInteractionId?: string;
}): Promise<GeminiAssistantReply> {
  if (!GEMINI_API_KEY) {
    throw new Error(
      'A chave fixa do Gemini (VITE_GEMINI_API_KEY) não está configurada neste ambiente.'
    );
  }

  const lastUserMsg = params.messages[params.messages.length - 1];
  if (!lastUserMsg || lastUserMsg.role !== 'user') {
    throw new Error('Envie uma pergunta para o assistente.');
  }

  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  const actions: GeminiClientAction[] = [];

  const contentItems: Interactions.Content[] = [{ type: 'text', text: lastUserMsg.text }];
  if (params.screenshotDataUrl) {
    const match = params.screenshotDataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
    if (match) {
      contentItems.push({
        type: 'image',
        data: match[2],
        mime_type: match[1] as 'image/png' | 'image/jpeg' | 'image/webp'
      });
    }
  }

  // If resuming statelessly without previousInteractionId, include prior turns cleanly as plain conversation summary
  let initialInput: Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming['input'] =
    contentItems;
  if (!params.previousInteractionId && params.messages.length > 1) {
    const prior = params.messages
      .slice(0, -1)
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Usuário' : 'Assistente'}: ${m.text}`)
      .join('\n');
    initialInput = [
      { type: 'text', text: `Histórico recente:\n${prior}\n\nPergunta atual:\n${lastUserMsg.text}` },
      ...(contentItems.slice(1) as Interactions.Content[])
    ];
  }

  let response = await ai.interactions.create({
    model: GEMINI_MODEL,
    system_instruction: buildSystemInstruction(params.context),
    input: initialInput,
    tools: BIM_TOOLS,
    previous_interaction_id: params.previousInteractionId,
    generation_config: {
      temperature: 0.25,
      max_output_tokens: 1400
    }
  });

  for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
    const calls = (response.steps || []).filter(
      (s): s is Interactions.FunctionCallStep => s.type === 'function_call'
    );
    if (calls.length === 0) break;

    const toolResults: Interactions.FunctionResultStep[] = [];

    for (const call of calls) {
      const args = (call.arguments || {}) as Record<string, unknown>;
      let resultObj: Record<string, unknown>;

      if (call.name === 'search_bim_elements') {
        resultObj = executeSearchElements(args, params.scenes);
      } else if (call.name === 'get_element_properties') {
        resultObj = executeGetElementProperties(args, params.scenes);
      } else {
        actions.push({
          type: call.name as GeminiClientAction['type'],
          params: args
        });
        resultObj = { ok: true, applied: call.name, params: args };
      }

      toolResults.push({
        type: 'function_result',
        name: call.name,
        call_id: call.id,
        result: JSON.stringify(resultObj)
      });
    }

    response = await ai.interactions.create({
      model: GEMINI_MODEL,
      previous_interaction_id: response.id,
      input: toolResults
    });
  }

  const replyText =
    extractTextFromSteps(response.steps) ||
    (actions.length > 0
      ? `Ação executada no modelo 3D: ${actions.map((a) => a.type).join(', ')}.`
      : 'Resposta vazia do modelo.');

  return {
    replyText,
    actions,
    modelUsed: GEMINI_MODEL,
    interactionId: response.id
  };
}
