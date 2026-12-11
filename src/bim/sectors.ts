import type { BimElement, BimPropertySet, SectorDefinition, SectorId } from '../types/bim';

export const SECTOR_CATALOG: ReadonlyArray<SectorDefinition> = [
  {
    id: 'topografia',
    name: 'Topografia / Topologia',
    description: 'Terreno, implantação, platôs, curvas de nível e escavação',
    color: '#65A30D',
    sortOrder: 1
  },
  {
    id: 'fundacao',
    name: 'Fundação',
    description: 'Sapatas, estacas, blocos, baldrames e radier',
    color: '#64748B',
    sortOrder: 2
  },
  {
    id: 'estrutura',
    name: 'Estrutura',
    description: 'Pilares, vigas, lajes, escadas, rampas e estruturas metálicas',
    color: '#2563EB',
    sortOrder: 3
  },
  {
    id: 'alvenaria',
    name: 'Alvenaria / Vedações',
    description: 'Paredes, blocos cerâmicos/concreto, drywall e divisórias',
    color: '#D97706',
    sortOrder: 4
  },
  {
    id: 'cobertura',
    name: 'Cobertura / Telhado',
    description: 'Telhados, estruturas de cobertura, rufos e calhas',
    color: '#DC2626',
    sortOrder: 5
  },
  {
    id: 'esquadrias',
    name: 'Esquadrias',
    description: 'Portas, janelas, fachadas envidraçadas e caixilhos',
    color: '#0891B2',
    sortOrder: 6
  },
  {
    id: 'eletrica',
    name: 'Elétrica',
    description: 'Eletrodutos, eletrocalhas, quadros, luminárias e tomadas',
    color: '#EAB308',
    sortOrder: 7
  },
  {
    id: 'hidraulica',
    name: 'Hidrossanitária',
    description: 'Tubulações de água, esgoto, drenagem, registros e louças',
    color: '#0284C7',
    sortOrder: 8
  },
  {
    id: 'climatizacao',
    name: 'Climatização / HVAC',
    description: 'Dutos de ar, difusores, condensadoras e exaustão',
    color: '#059669',
    sortOrder: 9
  },
  {
    id: 'acabamentos',
    name: 'Acabamentos / Mobiliário',
    description: 'Pisos, forros, revestimentos, guarda-corpos e mobiliário',
    color: '#7C3AED',
    sortOrder: 10
  },
  {
    id: 'outros',
    name: 'Outros Elementos',
    description: 'Demais elementos genéricos ou proxies sem disciplina explícita',
    color: '#94A3B8',
    sortOrder: 11
  }
];

export const SECTOR_BY_ID: ReadonlyMap<SectorId, SectorDefinition> = new Map(
  SECTOR_CATALOG.map((s) => [s.id, s])
);

export const SECTOR_EXPLODE_RANK: Readonly<Record<SectorId, number>> = {
  topografia: 0,
  fundacao: 1,
  estrutura: 2,
  alvenaria: 3,
  esquadrias: 4,
  eletrica: 5,
  hidraulica: 6,
  climatizacao: 7,
  acabamentos: 8,
  cobertura: 9,
  outros: 10
};

export function normalizeBimText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function containsAny(haystack: string, needles: readonly string[]): boolean {
  for (let i = 0; i < needles.length; i++) {
    if (haystack.includes(needles[i])) return true;
  }
  return false;
}

function tryClassifyByKeywords(text: string): SectorId | null {
  if (!text) return null;

  if (
    containsAny(text, [
      'topograf', 'topolog', 'terreno', 'implantac', 'curva de nivel', 'plato', 'aterro',
      'escavac', 'talude', 'toposurface', 'topography', 'terrain', 'earthwork', 'grading', 'site'
    ])
  ) {
    return 'topografia';
  }

  if (
    containsAny(text, [
      'fundac', 'sapata', 'estaca', 'tubulao', 'baldrame', 'radier', 'bloco de coroamento',
      'alicerce', 'footing', 'foundation', 'pile', 'caisson', 'substructure'
    ])
  ) {
    return 'fundacao';
  }

  if (
    containsAny(text, [
      'eletric', 'eletroduto', 'eletrocalha', 'perfilado', 'quadro de distribuic', 'qdc', 'qdg', 'qgbt',
      'luminaria', 'tomada', 'interruptor', 'disjuntor', 'transformador', 'cabo', 'fiacao',
      'conduit', 'cable tray', 'lighting', 'electrical', 'panelboard', 'switchgear', 'power'
    ])
  ) {
    return 'eletrica';
  }

  if (
    containsAny(text, [
      'hidraul', 'hidrossanit', 'agua fria', 'agua quente', 'esgoto', 'pluvial', 'drenag',
      'tubulac', 'tubo pvc', "caixa d'agua", 'caixa d-agua', 'caixa d agua', 'reservatorio',
      'caixa de gordura', 'registro', 'torneira', 'vaso sanitario', 'bacia', 'lavatorio',
      'chuveiro', 'incendio', 'sprinkler',
      'plumbing', 'sanitary', 'piping', 'pipe', 'water', 'sewer', 'drainage', 'fire protection'
    ])
  ) {
    return 'hidraulica';
  }

  if (
    containsAny(text, [
      'climatiz', 'ar condicionado', 'ar-condicionado', 'hvac', 'duto', 'difusor', 'grelha',
      'exaust', 'ventilac', 'chiller', 'fan coil', 'fancoil', 'evaporadora', 'condensadora',
      'duct', 'air terminal', 'mechanical'
    ])
  ) {
    return 'climatizacao';
  }

  if (
    containsAny(text, [
      'estrutur', 'pilar', 'viga', 'laje', 'escada', 'rampa', 'trelica', 'metalic', 'aco',
      'concreto armado', 'structural', 'column', 'beam', 'slab', 'framing', 'truss', 'stair'
    ])
  ) {
    return 'estrutura';
  }

  if (
    containsAny(text, [
      'cobertura', 'telhad', 'telha', 'cumeeira', 'rufo', 'calha', 'platibanda', 'tesoura',
      'terca', 'caibro', 'roof'
    ])
  ) {
    return 'cobertura';
  }

  if (
    containsAny(text, [
      'esquadria', 'porta', 'janela', 'caixilho', 'portao', 'basculante', 'veneziana',
      'door', 'window', 'glazing', 'curtain wall', 'mullion'
    ])
  ) {
    return 'esquadrias';
  }

  if (
    containsAny(text, [
      'alvenaria', 'parede', 'bloco ceramico', 'bloco de concreto', 'tijolo', 'drywall',
      'gesso acartonado', 'vedac', 'divisoria', 'muro', 'wall', 'masonry', 'partition'
    ])
  ) {
    return 'alvenaria';
  }

  if (
    containsAny(text, [
      'acabamento', 'revestimento', 'forro', 'piso', 'contrapiso', 'ceramica', 'porcelanato',
      'rodape', 'pintura', 'mobiliario', 'movel', 'guarda-corpo', 'corrimao',
      'finish', 'ceiling', 'floor', 'furniture', 'casework', 'railing'
    ])
  ) {
    return 'acabamentos';
  }

  return null;
}

const IFC_EXACT_SECTOR_MAP: Readonly<Record<string, SectorId>> = {
  IFCSITE: 'topografia',
  IFCGEOGRAPHICELEMENT: 'topografia',
  IFCTOPOGRAPHY: 'topografia',
  IFCEARTHWORKSCUT: 'topografia',
  IFCEARTHWORKSFILL: 'topografia',
  IFCEARTHWORKSELEMENT: 'topografia',
  IFCROAD: 'topografia',
  IFCPAVEMENT: 'topografia',

  IFCFOOTING: 'fundacao',
  IFCPILE: 'fundacao',
  IFCCAISSONFOUNDATION: 'fundacao',
  IFCDEEPFOUNDATION: 'fundacao',

  IFCROOF: 'cobertura',

  IFCDOOR: 'esquadrias',
  IFCWINDOW: 'esquadrias',
  IFCCURTAINWALL: 'esquadrias',

  IFCCABLECARRIERFITTING: 'eletrica',
  IFCCABLECARRIERSEGMENT: 'eletrica',
  IFCCABLEFITTING: 'eletrica',
  IFCCABLESEGMENT: 'eletrica',
  IFCELECTRICAPPLIANCE: 'eletrica',
  IFCELECTRICDISTRIBUTIONBOARD: 'eletrica',
  IFCELECTRICFLOWSTORAGEDEVICE: 'eletrica',
  IFCELECTRICGENERATOR: 'eletrica',
  IFCELECTRICMOTOR: 'eletrica',
  IFCELECTRICTIMECONTROL: 'eletrica',
  IFCJUNCTIONBOX: 'eletrica',
  IFCLAMP: 'eletrica',
  IFCLIGHTFIXTURE: 'eletrica',
  IFCOUTLET: 'eletrica',
  IFCPROTECTIVEDEVICE: 'eletrica',
  IFCSWITCHINGDEVICE: 'eletrica',
  IFCTRANSFORMER: 'eletrica',
  IFCELECTRICFLOWTREATMENTDEVICE: 'eletrica',
  IFCCOMMUNICATIONSAPPLIANCE: 'eletrica',

  IFCPIPESEGMENT: 'hidraulica',
  IFCPIPEFITTING: 'hidraulica',
  IFCSANITARYTERMINAL: 'hidraulica',
  IFCPUMP: 'hidraulica',
  IFCVALVE: 'hidraulica',
  IFCWASTETERMINAL: 'hidraulica',
  IFCINTERCEPTOR: 'hidraulica',
  IFCSTATION: 'hidraulica',
  IFCFIRESUPPRESSIONTERMINAL: 'hidraulica',
  IFCTANK: 'hidraulica',

  IFCDUCTSEGMENT: 'climatizacao',
  IFCDUCTFITTING: 'climatizacao',
  IFCDUCTSILENCER: 'climatizacao',
  IFCAIRTERMINAL: 'climatizacao',
  IFCAIRTERMINALBOX: 'climatizacao',
  IFCAIRTOAIRHEATRECOVERY: 'climatizacao',
  IFCBOILER: 'climatizacao',
  IFCCHILLER: 'climatizacao',
  IFCCOIL: 'climatizacao',
  IFCCOMPRESSOR: 'climatizacao',
  IFCCONDENSER: 'climatizacao',
  IFCCOOLINGTOWER: 'climatizacao',
  IFCDAMPER: 'climatizacao',
  IFCEVAPORATIVECOOLER: 'climatizacao',
  IFCEVAPORATOR: 'climatizacao',
  IFCFAN: 'climatizacao',
  IFCFILTER: 'climatizacao',
  IFCHEATEXCHANGER: 'climatizacao',
  IFCHUMIDIFIER: 'climatizacao',
  IFCSPACEHEATER: 'climatizacao',
  IFCUNITARYEQUIPMENT: 'climatizacao',

  IFCBEAM: 'estrutura',
  IFCCOLUMN: 'estrutura',
  IFCMEMBER: 'estrutura',
  IFCPLATE: 'estrutura',
  IFCSTAIR: 'estrutura',
  IFCSTAIRFLIGHT: 'estrutura',
  IFCRAMP: 'estrutura',
  IFCRAMPFLIGHT: 'estrutura',
  IFCTENDON: 'estrutura',
  IFCREINFORCINGBAR: 'estrutura',
  IFCREINFORCINGMESH: 'estrutura',
  IFCSTRUCTURALCURVEMEMBER: 'estrutura',
  IFCSTRUCTURALSURFACEMEMBER: 'estrutura',

  IFCCOVERING: 'acabamentos',
  IFCFURNISHINGELEMENT: 'acabamentos',
  IFCFURNITURE: 'acabamentos',
  IFCRAILING: 'acabamentos',
  IFCSYSTEMFURNITUREELEMENT: 'acabamentos'
};

export function classifySector(
  element: Pick<BimElement, 'category' | 'typeName' | 'name' | 'parentId' | 'propertySetIds'>,
  elementLookup: ReadonlyMap<number, BimElement>,
  psetLookup: ReadonlyMap<number, BimPropertySet>
): SectorId {
  const catUpper = (element.category || '').trim().toUpperCase();
  if (catUpper && IFC_EXACT_SECTOR_MAP[catUpper]) {
    return IFC_EXACT_SECTOR_MAP[catUpper];
  }

  const category = normalizeBimText(element.category);
  const typeName = normalizeBimText(element.typeName);
  const name = normalizeBimText(element.name);

  let categoryProps = '';
  let propertyText = '';
  for (const setId of element.propertySetIds) {
    const set = psetLookup.get(setId);
    if (!set) continue;
    propertyText += ` ${normalizeBimText(set.name)}`;
    for (const prop of set.properties) {
      const pName = normalizeBimText(prop.name);
      if (
        pName === 'category' ||
        pName === 'categoria' ||
        pName === 'discipline' ||
        pName === 'disciplina' ||
        pName === 'setor' ||
        pName === 'layer' ||
        pName === 'camada'
      ) {
        categoryProps += ` ${normalizeBimText(prop.valueText)}`;
      }
      if (
        pName === 'category' ||
        pName === 'categoria' ||
        pName === 'layer' ||
        pName === 'camada' ||
        pName === 'discipline' ||
        pName === 'disciplina' ||
        pName === 'setor' ||
        pName === 'system classification' ||
        pName === 'system type' ||
        pName === 'sistema' ||
        pName === 'reference' ||
        pName === 'familia'
      ) {
        propertyText += ` ${normalizeBimText(prop.valueText)}`;
      }
    }
  }

  const byCat = tryClassifyByKeywords(`${category} ${categoryProps}`);
  if (byCat) return byCat;

  let ancestorText = '';
  let curParentId = element.parentId;
  let guard = 0;
  while (curParentId != null && guard++ < 16) {
    const parent = elementLookup.get(curParentId);
    if (!parent || parent.kind === 'Level' || parent.kind === 'Model') break;
    ancestorText += ` ${normalizeBimText(parent.name)} ${normalizeBimText(parent.category)}`;
    curParentId = parent.parentId;
  }

  const combined = `${category} ${typeName} ${name} ${propertyText} ${ancestorText}`;
  const byCombined = tryClassifyByKeywords(combined);
  if (byCombined) return byCombined;

  if (catUpper === 'IFCWALL' || catUpper === 'IFCWALLSTANDARDCASE' || catUpper === 'IFCWALLELEMENTEDCASE') {
    return 'alvenaria';
  }
  if (catUpper === 'IFCSLAB' || catUpper === 'IFCSLABSTANDARDCASE' || catUpper === 'IFCSLABELEMENTEDCASE') {
    return 'estrutura';
  }

  return 'outros';
}
