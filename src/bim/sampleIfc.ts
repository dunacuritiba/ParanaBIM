/**
 * Pure TypeScript ISO-10303-21 IFC4 STEP generator for offline client-side BIM testing & demos.
 * Produces real IFC4 STEP files parsed by web-ifc inside dedicated Web Workers.
 */

interface Rgba {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

class StepBuilder {
  private nextId = 1;
  private lines: string[] = [];

  alloc(): number {
    return this.nextId++;
  }

  add(entity: string): number {
    const id = this.nextId++;
    this.lines.push(`#${id}=${entity};`);
    return id;
  }

  put(id: number, entity: string): number {
    this.lines.push(`#${id}=${entity};`);
    return id;
  }

  build(fileName: string): Uint8Array {
    const now = new Date().toISOString().replace(/\.\d+Z$/, '');
    const header = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView_V2.0]'),'2;1');",
      `FILE_NAME('${fileName}','${now}',('ParanaBIM'),('ParanaBIM Studio'),'ParanaBIM IFC4 TS','ParanaBIM','');`,
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;'
    ];
    const footer = ['ENDSEC;', 'END-ISO-10303-21;', ''];
    return new TextEncoder().encode([...header, ...this.lines, ...footer].join('\n'));
  }
}

function fmt(n: number): string {
  const rounded = Math.abs(n) < 1e-6 ? 0 : n;
  const s = Number(rounded.toFixed(4)).toString();
  return s.includes('.') ? s : `${s}.`;
}

function makeGuid(seq: number): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  let v = (seq * 2654435761) >>> 0;
  let out = '0P';
  for (let i = 0; i < 20; i++) {
    v = (v * 1664525 + 1013904223) >>> 0;
    out += alphabet[(v >>> 26) & 63];
  }
  return out;
}

function esc(s: string): string {
  return s.replace(/'/g, "''");
}

function createIfcDocument(fileName: string, projectName: string, angledDeg = 0): Uint8Array {
  const sb = new StepBuilder();
  let guidSeq = 1;

  const personId = sb.add("IFCPERSON($,'ParanaBIM','Equipe',$,$,$,$,$)");
  const orgId = sb.add("IFCORGANIZATION($,'ParanaBIM','Coordenação BIM',$,$)");
  const paoId = sb.add(`IFCPERSONANDORGANIZATION(#${personId},#${orgId},$)`);
  const appId = sb.add(`IFCAPPLICATION(#${orgId},'2.0','ParanaBIM React','PARANABIM')`);
  const ownerId = sb.add(`IFCOWNERHISTORY(#${paoId},#${appId},$,.ADDED.,$,#${paoId},#${appId},0)`);

  const pt0 = sb.add('IFCCARTESIANPOINT((0.,0.,0.))');
  const dirZ = sb.add('IFCDIRECTION((0.,0.,1.))');
  const rad = (angledDeg * Math.PI) / 180;
  const dirX = sb.add(`IFCDIRECTION((${fmt(Math.cos(rad))},${fmt(Math.sin(rad))},0.))`);
  const worldPlacement = sb.add(`IFCAXIS2PLACEMENT3D(#${pt0},#${dirZ},#${dirX})`);
  const dirNorth = sb.add('IFCDIRECTION((0.,1.))');
  const ctxId = sb.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${worldPlacement},#${dirNorth})`);

  const unitLen = sb.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const unitArea = sb.add('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)');
  const unitVol = sb.add('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)');
  const unitAssign = sb.add(`IFCUNITASSIGNMENT((#${unitLen},#${unitArea},#${unitVol}))`);

  const projId = sb.add(
    `IFCPROJECT('${makeGuid(guidSeq++)}',#${ownerId},'${esc(projectName)}',$,$,$,$,(#${ctxId}),#${unitAssign})`
  );

  const sitePlace = sb.add(`IFCLOCALPLACEMENT($,#${worldPlacement})`);
  const siteId = sb.add(
    `IFCSITE('${makeGuid(guidSeq++)}',#${ownerId},'Lote ParanaBIM',$,$,#${sitePlace},$,$,.ELEMENT.,$,$,$,$,$)`
  );
  const bldPlace = sb.add(`IFCLOCALPLACEMENT(#${sitePlace},#${worldPlacement})`);
  const bldId = sb.add(
    `IFCBUILDING('${makeGuid(guidSeq++)}',#${ownerId},'Edificação Principal',$,$,#${bldPlace},$,$,.ELEMENT.,$,$,$)`
  );

  sb.add(`IFCRELAGGREGATES('${makeGuid(guidSeq++)}',#${ownerId},$,$,#${projId},(#${siteId}))`);
  sb.add(`IFCRELAGGREGATES('${makeGuid(guidSeq++)}',#${ownerId},$,$,#${siteId},(#${bldId}))`);

  interface StoreyCtx {
    id: number;
    placementId: number;
    elements: number[];
  }
  const storeys: StoreyCtx[] = [];

  function addStorey(name: string, elevation: number): StoreyCtx {
    const pt = sb.add(`IFCCARTESIANPOINT((0.,0.,${fmt(elevation)}))`);
    const axis = sb.add(`IFCAXIS2PLACEMENT3D(#${pt},$,$)`);
    const placementId = sb.add(`IFCLOCALPLACEMENT(#${bldPlace},#${axis})`);
    const id = sb.add(
      `IFCBUILDINGSTOREY('${makeGuid(guidSeq++)}',#${ownerId},'${esc(name)}',$,$,#${placementId},$,$,.ELEMENT.,${fmt(elevation)})`
    );
    const ctx: StoreyCtx = { id, placementId, elements: [] };
    storeys.push(ctx);
    return ctx;
  }

  function createStyle(name: string, rgba: Rgba): number {
    const colId = sb.add(
      `IFCCOLOURRGB($,${fmt(rgba.r)},${fmt(rgba.g)},${fmt(rgba.b)})`
    );
    const trans = 1 - rgba.alpha;
    const shading = sb.add(`IFCSURFACESTYLERENDERING(#${colId},${fmt(trans)},$,$,$,$,$,$,.NOTDEFINED.)`);
    const surfStyle = sb.add(`IFCSURFACESTYLE('${esc(name)}',.BOTH.,(#${shading}))`);
    return sb.add(`IFCPRESENTATIONSTYLEASSIGNMENT((#${surfStyle}))`);
  }

  function attachPsets(elId: number, psets: Array<{ name: string; props: Array<[string, string]> }>): void {
    for (const pset of psets) {
      if (pset.props.length === 0) continue;
      const propIds = pset.props.map(([k, v]) =>
        sb.add(`IFCPROPERTYSINGLEVALUE('${esc(k)}',$,IFCTEXT('${esc(v)}'),$)`)
      );
      const psetId = sb.add(
        `IFCPROPERTYSET('${makeGuid(guidSeq++)}',#${ownerId},'${esc(pset.name)}',$,(${propIds.map((i) => `#${i}`).join(',')}))`
      );
      sb.add(
        `IFCRELDEFINESBYPROPERTIES('${makeGuid(guidSeq++)}',#${ownerId},$,$,(#${elId}),#${psetId})`
      );
    }
  }

  function addBox(
    storey: StoreyCtx,
    ifcEntity: string,
    name: string,
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    styleId: number,
    extraPsets: Array<{ name: string; props: Array<[string, string]> }> = []
  ): number {
    const dx = Math.max(0.02, Math.abs(x1 - x0));
    const dy = Math.max(0.02, Math.abs(y1 - y0));
    const dz = Math.max(0.02, Math.abs(z1 - z0));
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;

    const pt2d = sb.add('IFCCARTESIANPOINT((0.,0.))');
    const ax2d = sb.add(`IFCAXIS2PLACEMENT2D(#${pt2d},$)`);
    const prof = sb.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${ax2d},${fmt(dx)},${fmt(dy)})`);

    const solidPt = sb.add('IFCCARTESIANPOINT((0.,0.,0.))');
    const solidAx = sb.add(`IFCAXIS2PLACEMENT3D(#${solidPt},$,$)`);
    const solidId = sb.add(`IFCEXTRUDEDAREASOLID(#${prof},#${solidAx},#${dirZ},${fmt(dz)})`);

    sb.add(`IFCSTYLEDITEM(#${solidId},(#${styleId}),$)`);
    const shapeRep = sb.add(`IFCSHAPEREPRESENTATION(#${ctxId},'Body','SweptSolid',(#${solidId}))`);
    const prodShape = sb.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${shapeRep}))`);

    const elPt = sb.add(`IFCCARTESIANPOINT((${fmt(cx)},${fmt(cy)},${fmt(z0)}))`);
    const elAx = sb.add(`IFCAXIS2PLACEMENT3D(#${elPt},$,$)`);
    const elPlace = sb.add(`IFCLOCALPLACEMENT(#${bldPlace},#${elAx})`);

    const elId = sb.add(
      `${ifcEntity}('${makeGuid(guidSeq++)}',#${ownerId},'${esc(name)}',$,'${esc(name)}',#${elPlace},#${prodShape},'${makeGuid(guidSeq++)}',$)`
    );
    storey.elements.push(elId);

    attachPsets(elId, [
      {
        name: 'Dimensões BIM',
        props: [
          ['Comprimento (X)', `${dx.toFixed(2)} m`],
          ['Largura (Y)', `${dy.toFixed(2)} m`],
          ['Altura (Z)', `${dz.toFixed(2)} m`]
        ]
      },
      ...extraPsets
    ]);
    return elId;
  }

  function addGableRoof(
    storey: StoreyCtx,
    name: string,
    x0: number,
    y0: number,
    zEave: number,
    x1: number,
    y1: number,
    zRidge: number,
    styleId: number
  ): number {
    const lengthX = x1 - x0;
    const yMid = (y0 + y1) * 0.5;
    const thick = 0.16;

    // 2D cross-section in YZ plane rotated onto X extrusion axis
    const pts: Array<[number, number]> = [
      [y0, zEave],
      [yMid, zRidge],
      [y1, zEave],
      [y1, zEave + thick],
      [yMid, zRidge + thick],
      [y0, zEave + thick],
      [y0, zEave]
    ];
    const pIds = pts.map(([py, pz]) => sb.add(`IFCCARTESIANPOINT((${fmt(py)},${fmt(pz)}))`));
    const poly = sb.add(`IFCPOLYLINE((${pIds.map((id) => `#${id}`).join(',')}))`);
    const prof = sb.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${poly})`);

    // Orient extrusion: local +X -> world +Y, local +Y -> world +Z, local +Z (extrusion) -> world +X
    const dirExtrudeZ = sb.add('IFCDIRECTION((1.,0.,0.))');
    const dirExtrudeX = sb.add('IFCDIRECTION((0.,1.,0.))');
    const extPos = sb.add(`IFCCARTESIANPOINT((${fmt(x0)},0.,0.))`);
    const extAx = sb.add(`IFCAXIS2PLACEMENT3D(#${extPos},#${dirExtrudeZ},#${dirExtrudeX})`);
    const solidId = sb.add(`IFCEXTRUDEDAREASOLID(#${prof},#${extAx},#${dirZ},${fmt(lengthX)})`);

    sb.add(`IFCSTYLEDITEM(#${solidId},(#${styleId}),$)`);
    const shapeRep = sb.add(`IFCSHAPEREPRESENTATION(#${ctxId},'Body','SweptSolid',(#${solidId}))`);
    const prodShape = sb.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${shapeRep}))`);
    const elPlace = sb.add(`IFCLOCALPLACEMENT(#${bldPlace},#${worldPlacement})`);
    const elId = sb.add(
      `IFCROOF('${makeGuid(guidSeq++)}',#${ownerId},'${esc(name)}',$,'Duas Águas',#${elPlace},#${prodShape},'${makeGuid(guidSeq++)}',.GABLE_ROOF.)`
    );
    storey.elements.push(elId);
    attachPsets(elId, [
      {
        name: 'Cobertura',
        props: [
          ['Tipo', 'Telhado Cerâmico Duas Águas'],
          ['Comprimento', `${lengthX.toFixed(2)} m`],
          ['Largura', `${(y1 - y0).toFixed(2)} m`]
        ]
      }
    ]);
    return elId;
  }

  // Materials
  const stTerrain = createStyle('Terreno Gramado', { r: 0.42, g: 0.56, b: 0.22, alpha: 1 });
  const stConc = createStyle('Concreto Estrutural', { r: 0.58, g: 0.62, b: 0.68, alpha: 1 });
  const stFund = createStyle('Concreto Fundação', { r: 0.40, g: 0.45, b: 0.52, alpha: 1 });
  const stWall = createStyle('Alvenaria Cerâmica', { r: 0.85, g: 0.56, b: 0.30, alpha: 1 });
  const stRoof = createStyle('Telha Cerâmica', { r: 0.76, g: 0.26, b: 0.22, alpha: 1 });
  const stGlass = createStyle('Vidro Temperado', { r: 0.35, g: 0.78, b: 0.88, alpha: 0.55 });
  const stWood = createStyle('Madeira Porta', { r: 0.54, g: 0.34, b: 0.18, alpha: 1 });
  const stElec = createStyle('Elétrica QDC/Eletroduto', { r: 0.94, g: 0.73, b: 0.12, alpha: 1 });
  const stHyd = createStyle('Tubulação Hidráulica', { r: 0.10, g: 0.62, b: 0.88, alpha: 1 });
  const stHvac = createStyle('Duto Galvanizado HVAC', { r: 0.16, g: 0.72, b: 0.52, alpha: 1 });

  const subsolo = addStorey('Subsolo / Fundação', -1.2);
  const terreo = addStorey('Térreo', 0.0);
  const pav1 = addStorey('1º Pavimento', 3.2);
  const cobertura = addStorey('Cobertura', 6.4);

  // 1. Topografia
  addBox(subsolo, 'IFCGEOGRAPHICELEMENT', 'Terreno Natural — Lote 14x12m', -7, -6, -1.4, 7, 6, -0.15, stTerrain, [
    { name: 'Topografia', props: [['Área', '168 m²'], ['Cota Referência', '-0.15 m']] }
  ]);
  addBox(terreo, 'IFCGEOGRAPHICELEMENT', 'Platô de Implantação e Passeio', -5.8, -6.0, -0.15, 5.8, -4.1, 0.0, stConc, [
    { name: 'Topografia', props: [['Tipo', 'Calçada e Acesso']] }
  ]);

  // 2. Fundação
  const colXs = [-4.5, 0.0, 4.5];
  const colYs = [-3.5, 3.5];
  let sapIdx = 1;
  for (const cx of colXs) {
    for (const cy of colYs) {
      const idx = sapIdx++;
      addBox(subsolo, 'IFCFOOTING', `Sapata Isolada S${idx}`, cx - 0.55, cy - 0.55, -1.2, cx + 0.55, cy + 0.55, -0.5, stFund, [
        { name: 'Fundação', props: [['Fck', '30 MPa'], ['Tipo', 'Sapata Isolada']] }
      ]);
      addBox(subsolo, 'IFCPILE', `Estaca Escavada E${idx}`, cx - 0.18, cy - 0.18, -2.6, cx + 0.18, cy + 0.18, -1.2, stFund, [
        { name: 'Fundação', props: [['Comprimento', '1.40 m']] }
      ]);
    }
  }
  addBox(subsolo, 'IFCFOOTING', 'Viga Baldrame Sul', -4.7, -3.65, -0.5, 4.7, -3.35, 0.0, stFund);
  addBox(subsolo, 'IFCFOOTING', 'Viga Baldrame Norte', -4.7, 3.35, -0.5, 4.7, 3.65, 0.0, stFund);
  addBox(subsolo, 'IFCFOOTING', 'Viga Baldrame Oeste', -4.65, -3.5, -0.5, -4.35, 3.5, 0.0, stFund);
  addBox(subsolo, 'IFCFOOTING', 'Viga Baldrame Leste', 4.35, -3.5, -0.5, 4.65, 3.5, 0.0, stFund);

  // 3. Estrutura
  let pilIdx = 1;
  for (const cx of colXs) {
    for (const cy of colYs) {
      const idx = pilIdx++;
      addBox(terreo, 'IFCCOLUMN', `Pilar P${idx} (Térreo)`, cx - 0.16, cy - 0.16, 0.0, cx + 0.16, cy + 0.16, 3.2, stConc, [
        { name: 'Pset_ColumnCommon', props: [['LoadBearing', 'TRUE']] }
      ]);
      addBox(pav1, 'IFCCOLUMN', `Pilar P${idx} (1º Pav)`, cx - 0.16, cy - 0.16, 3.2, cx + 0.16, cy + 0.16, 6.4, stConc, [
        { name: 'Pset_ColumnCommon', props: [['LoadBearing', 'TRUE']] }
      ]);
    }
  }
  addBox(terreo, 'IFCSLAB', 'Laje Piso Térreo', -4.8, -3.8, 0.0, 4.8, 3.8, 0.16, stConc);
  addBox(pav1, 'IFCSLAB', 'Laje 1º Pavimento', -4.8, -3.8, 3.05, 4.8, 3.8, 3.25, stConc);
  addBox(cobertura, 'IFCSLAB', 'Laje Cobertura', -4.9, -3.9, 6.25, 4.9, 3.9, 6.45, stConc);

  addBox(terreo, 'IFCBEAM', 'Viga V101 Frontal', -4.65, -3.65, 2.75, 4.65, -3.35, 3.05, stConc);
  addBox(terreo, 'IFCBEAM', 'Viga V102 Posterior', -4.65, 3.35, 2.75, 4.65, 3.65, 3.05, stConc);
  addBox(pav1, 'IFCBEAM', 'Viga V201 Frontal', -4.65, -3.65, 5.95, 4.65, -3.35, 6.25, stConc);
  addBox(pav1, 'IFCBEAM', 'Viga V202 Posterior', -4.65, 3.35, 5.95, 4.65, 3.65, 6.25, stConc);

  for (let s = 0; s < 10; s++) {
    const sz0 = 0.16 + s * 0.29;
    const sy0 = -1.5 + s * 0.30;
    addBox(terreo, 'IFCSTAIRFLIGHT', `Degrau Escada #${s + 1}`, 2.2, sy0, sz0, 3.4, sy0 + 0.32, sz0 + 0.18, stConc);
  }

  // 4. Alvenaria & 6. Esquadrias
  for (const { st, zBase, label } of [
    { st: terreo, zBase: 0.16, label: 'Térreo' },
    { st: pav1, zBase: 3.25, label: '1º Pav' }
  ]) {
    const zTop = zBase + 2.65;
    addBox(st, 'IFCWALL', `Alvenaria Norte (${label})`, -4.5, 3.4, zBase, 4.5, 3.6, zTop, stWall, [
      { name: 'Pset_WallCommon', props: [['IsExternal', 'TRUE'], ['FireRating', 'REI 90']] }
    ]);
    addBox(st, 'IFCWALL', `Alvenaria Oeste (${label})`, -4.6, -3.5, zBase, -4.4, 3.5, zTop, stWall);
    addBox(st, 'IFCWALL', `Alvenaria Leste (${label})`, 4.4, -3.5, zBase, 4.6, 3.5, zTop, stWall);
    addBox(st, 'IFCWALL', `Alvenaria Sul Esq (${label})`, -4.5, -3.6, zBase, -1.2, -3.4, zTop, stWall);
    addBox(st, 'IFCWALL', `Alvenaria Sul Dir (${label})`, 0.2, -3.6, zBase, 4.5, -3.4, zTop, stWall);
    addBox(st, 'IFCWALL', `Verga Porta Sul (${label})`, -1.2, -3.6, zBase + 2.15, 0.2, -3.4, zTop, stWall);
    addBox(st, 'IFCWALL', `Alvenaria Interna Divisória (${label})`, -1.0, 0.0, zBase, -0.85, 3.4, zTop, stWall);

    addBox(st, 'IFCDOOR', `Porta Principal (${label})`, -1.18, -3.56, zBase, 0.18, -3.44, zBase + 2.12, stWood);
    addBox(st, 'IFCWINDOW', `Janela Panorâmica Sul (${label})`, 1.2, -3.58, zBase + 0.9, 3.4, -3.42, zBase + 2.15, stGlass);
    addBox(st, 'IFCWINDOW', `Janela Lateral Oeste (${label})`, -4.58, -1.2, zBase + 1.0, -4.42, 1.2, zBase + 2.1, stGlass);
  }

  // 5. Cobertura
  addGableRoof(cobertura, 'Telhado Duas Águas Principal', -5.2, -4.2, 6.45, 5.2, 4.2, 8.1, stRoof);

  // 7. Elétrica
  addBox(terreo, 'IFCELECTRICDISTRIBUTIONBOARD', 'Quadro de Distribuição Geral (QDC-01)', -0.84, 0.8, 1.35, -0.70, 1.35, 2.05, stElec, [
    { name: 'Elétrica', props: [['Tensão', '220/127V Trifásico'], ['Disjuntores', '24 polos']] }
  ]);
  addBox(terreo, 'IFCCABLECARRIERSEGMENT', 'Prumada Eletroduto Principal', -0.80, 1.02, 0.16, -0.73, 1.09, 6.15, stElec);
  addBox(terreo, 'IFCCABLECARRIERSEGMENT', 'Eletrocalha Teto Térreo', -3.8, 0.98, 2.65, 3.8, 1.16, 2.73, stElec);
  addBox(pav1, 'IFCCABLECARRIERSEGMENT', 'Eletrocalha Teto 1º Pav', -3.8, 0.98, 5.80, 3.8, 1.16, 5.88, stElec);
  addBox(terreo, 'IFCLIGHTFIXTURE', 'Luminária LED Sala Térreo', -2.6, -1.2, 2.94, -1.6, -0.9, 3.04, stElec);
  addBox(pav1, 'IFCLIGHTFIXTURE', 'Luminária LED 1º Pavimento', -2.6, -1.2, 6.14, -1.6, -0.9, 6.24, stElec);

  // 8. Hidrossanitária
  addBox(cobertura, 'IFCTANK', "Caixa d'Água Superior 2000L", -3.6, 1.4, 6.45, -2.1, 2.8, 7.45, stHyd, [
    { name: 'Hidráulica', props: [['Capacidade', '2000 L']] }
  ]);
  addBox(terreo, 'IFCPIPESEGMENT', 'Coluna Água Fria AF-01', -2.9, 2.4, 0.16, -2.78, 2.52, 6.45, stHyd);
  addBox(terreo, 'IFCPIPESEGMENT', 'Coluna Esgoto ES-01', -3.3, 2.8, -0.45, -3.15, 2.95, 6.25, stHyd);
  addBox(terreo, 'IFCPIPESEGMENT', 'Ramal Hidráulico Banho Térreo', -3.2, 2.4, 0.75, -1.2, 2.48, 0.83, stHyd);
  addBox(terreo, 'IFCSANITARYTERMINAL', 'Bancada / Lavatório Térreo', -2.5, 2.85, 0.80, -1.6, 3.35, 0.95, stHyd);

  // 9. Climatização
  addBox(pav1, 'IFCUNITARYEQUIPMENT', 'Condensadora Split Externa', 4.62, 1.2, 3.55, 5.15, 2.1, 4.25, stHvac);
  addBox(pav1, 'IFCDUCTSEGMENT', 'Duto Climatização Insuflamento', 0.5, -0.2, 5.75, 4.55, 0.25, 6.02, stHvac);

  sb.add(`IFCRELAGGREGATES('${makeGuid(guidSeq++)}',#${ownerId},$,$,#${bldId},(${storeys.map((s) => `#${s.id}`).join(',')}))`);
  for (const s of storeys) {
    if (s.elements.length > 0) {
      sb.add(
        `IFCRELCONTAINEDINSPATIALSTRUCTURE('${makeGuid(guidSeq++)}',#${ownerId},$,$,(${s.elements.map((id) => `#${id}`).join(',')}),#${s.id})`
      );
    }
  }

  return sb.build(fileName);
}

export function generateSampleIfcBytes(): { fileName: string; bytes: Uint8Array } {
  const fileName = 'Residencial_Modelo_BIM.ifc';
  return {
    fileName,
    bytes: createIfcDocument(fileName, 'Residência Multi-Setores ParanaBIM', 0)
  };
}

export function generateAngledAnnexIfcBytes(): { fileName: string; bytes: Uint8Array } {
  const fileName = 'Anexo_Rotacionado_30graus.ifc';
  const sb = new StepBuilder();
  let guidSeq = 1;

  const personId = sb.add("IFCPERSON($,'ParanaBIM','Equipe',$,$,$,$,$)");
  const orgId = sb.add("IFCORGANIZATION($,'ParanaBIM','Anexo 30°',$,$)");
  const paoId = sb.add(`IFCPERSONANDORGANIZATION(#${personId},#${orgId},$)`);
  const appId = sb.add(`IFCAPPLICATION(#${orgId},'2.0','ParanaBIM React','PARANABIM')`);
  const ownerId = sb.add(`IFCOWNERHISTORY(#${paoId},#${appId},$,.ADDED.,$,#${paoId},#${appId},0)`);

  const pt0 = sb.add('IFCCARTESIANPOINT((0.,0.,0.))');
  const dirZ = sb.add('IFCDIRECTION((0.,0.,1.))');
  const worldPlacement = sb.add(`IFCAXIS2PLACEMENT3D(#${pt0},#${dirZ},$)`);
  const dirNorth = sb.add('IFCDIRECTION((0.,1.))');
  const ctxId = sb.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${worldPlacement},#${dirNorth})`);

  const unitLen = sb.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const unitAssign = sb.add(`IFCUNITASSIGNMENT((#${unitLen}))`);
  const projId = sb.add(
    `IFCPROJECT('${makeGuid(guidSeq++)}',#${ownerId},'Anexo Rotacionado 30°',$,$,$,$,(#${ctxId}),#${unitAssign})`
  );

  // Rotate whole building 30 degrees in plan around world Z at x=+11m
  const rad = (30 * Math.PI) / 180;
  const rotPt = sb.add('IFCCARTESIANPOINT((11.,0.,0.))');
  const rotDirX = sb.add(`IFCDIRECTION((${fmt(Math.cos(rad))},${fmt(Math.sin(rad))},0.))`);
  const rotAx = sb.add(`IFCAXIS2PLACEMENT3D(#${rotPt},#${dirZ},#${rotDirX})`);
  const bldPlace = sb.add(`IFCLOCALPLACEMENT($,#${rotAx})`);
  const bldId = sb.add(
    `IFCBUILDING('${makeGuid(guidSeq++)}',#${ownerId},'Bloco Anexo 30°',$,$,#${bldPlace},$,$,.ELEMENT.,$,$,$)`
  );
  const storeyPt = sb.add('IFCCARTESIANPOINT((0.,0.,0.))');
  const storeyAx = sb.add(`IFCAXIS2PLACEMENT3D(#${storeyPt},$,$)`);
  const storeyPlace = sb.add(`IFCLOCALPLACEMENT(#${bldPlace},#${storeyAx})`);
  const storeyId = sb.add(
    `IFCBUILDINGSTOREY('${makeGuid(guidSeq++)}',#${ownerId},'Térreo Anexo',$,$,#${storeyPlace},$,$,.ELEMENT.,0.)`
  );

  sb.add(`IFCRELAGGREGATES('${makeGuid(guidSeq++)}',#${ownerId},$,$,#${projId},(#${bldId}))`);
  sb.add(`IFCRELAGGREGATES('${makeGuid(guidSeq++)}',#${ownerId},$,$,#${bldId},(#${storeyId}))`);

  const addMat = (name: string, r: number, g: number, b: number) => {
    const col = sb.add(`IFCCOLOURRGB($,${fmt(r)},${fmt(g)},${fmt(b)})`);
    const sh = sb.add(`IFCSURFACESTYLERENDERING(#${col},0.,$,$,$,$,$,$,.NOTDEFINED.)`);
    const ss = sb.add(`IFCSURFACESTYLE('${name}',.BOTH.,(#${sh}))`);
    return sb.add(`IFCPRESENTATIONSTYLEASSIGNMENT((#${ss}))`);
  };
  const stSteel = addMat('Aço Azul', 0.15, 0.42, 0.85);
  const stWall = addMat('Parede Anexo', 0.85, 0.56, 0.30);

  const elements: number[] = [];
  const box = (ifcType: string, name: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, stId: number) => {
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), dz = Math.abs(z1 - z0);
    const pt2d = sb.add('IFCCARTESIANPOINT((0.,0.))');
    const ax2d = sb.add(`IFCAXIS2PLACEMENT2D(#${pt2d},$)`);
    const prof = sb.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${ax2d},${fmt(dx)},${fmt(dy)})`);
    const sPt = sb.add('IFCCARTESIANPOINT((0.,0.,0.))');
    const sAx = sb.add(`IFCAXIS2PLACEMENT3D(#${sPt},$,$)`);
    const solidId = sb.add(`IFCEXTRUDEDAREASOLID(#${prof},#${sAx},#${dirZ},${fmt(dz)})`);
    sb.add(`IFCSTYLEDITEM(#${solidId},(#${stId}),$)`);
    const shapeRep = sb.add(`IFCSHAPEREPRESENTATION(#${ctxId},'Body','SweptSolid',(#${solidId}))`);
    const prodShape = sb.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${shapeRep}))`);
    const elPt = sb.add(`IFCCARTESIANPOINT((${fmt((x0 + x1) * 0.5)},${fmt((y0 + y1) * 0.5)},${fmt(z0)}))`);
    const elAx = sb.add(`IFCAXIS2PLACEMENT3D(#${elPt},$,$)`);
    const elPlace = sb.add(`IFCLOCALPLACEMENT(#${storeyPlace},#${elAx})`);
    const id = sb.add(`${ifcType}('${makeGuid(guidSeq++)}',#${ownerId},'${name}',$,'${name}',#${elPlace},#${prodShape},'${makeGuid(guidSeq++)}',$)`);
    elements.push(id);
  };

  box('IFCSLAB', 'Laje Anexo 30°', -2.5, -2.5, 0.0, 2.5, 2.5, 0.18, stSteel);
  box('IFCWALL', 'Parede Frontal Anexo 30°', -2.5, -2.5, 0.18, 2.5, -2.3, 3.0, stWall);
  box('IFCWALL', 'Parede Fundo Anexo 30°', -2.5, 2.3, 0.18, 2.5, 2.5, 3.0, stWall);
  box('IFCCOLUMN', 'Pilar A1 Anexo', -2.35, -2.35, 0.18, -2.05, -2.05, 3.2, stSteel);
  box('IFCCOLUMN', 'Pilar A2 Anexo', 2.05, 2.05, 0.18, 2.35, 2.35, 3.2, stSteel);

  sb.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${makeGuid(guidSeq++)}',#${ownerId},$,$,(${elements.map((e) => `#${e}`).join(',')}),#${storeyId})`);
  return { fileName, bytes: sb.build(fileName) };
}
