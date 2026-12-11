import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  extractEmailDomain,
  isPrGovBrDomain,
  validatePrGovAccount
} from '../src/auth/prGovAuth';
import { detectBasePath, getEntrarPath, isEntrarRoute } from '../src/auth/routePaths';
import { computeClipBasis, computeClipRotationFromYUpNormal } from '../src/bim/clipMath';
import { parseIfcBuffer } from '../src/bim/ifcParser';
import { generateAngledAnnexIfcBytes, generateSampleIfcBytes } from '../src/bim/sampleIfc';
import { classifySector } from '../src/bim/sectors';
import type { BimElement, BimPropertySet } from '../src/types/bim';

describe('Paraná Google Workspace (*.pr.gov.br) Access Gate', () => {
  const fakeClientId = 'test-client-123.apps.googleusercontent.com';
  const futureExp = Math.floor(Date.now() / 1000) + 3600;

  it('recognizes exact pr.gov.br and subdomain *.pr.gov.br domains while rejecting lookalikes', () => {
    expect(isPrGovBrDomain('pr.gov.br')).toBe(true);
    expect(isPrGovBrDomain('secid.pr.gov.br')).toBe(true);
    expect(isPrGovBrDomain('celepar.pr.gov.br')).toBe(true);
    expect(isPrGovBrDomain('gmail.com')).toBe(false);
    expect(isPrGovBrDomain('fapr.gov.br')).toBe(false);
    expect(isPrGovBrDomain('pr.gov.br.evil.com')).toBe(false);
    expect(extractEmailDomain('servidor@secid.pr.gov.br')).toBe('secid.pr.gov.br');
  });

  it('accepts verified Google Workspace pr.gov.br accounts and rejects external or spoofed tokens', () => {
    const okSub = validatePrGovAccount(
      {
        sub: '101',
        email: 'eng.silva@secid.pr.gov.br',
        email_verified: true,
        hd: 'secid.pr.gov.br',
        name: 'Eng. Silva',
        aud: fakeClientId,
        iss: 'https://accounts.google.com',
        exp: futureExp
      },
      fakeClientId
    );
    expect(okSub.ok).toBe(true);

    const okRoot = validatePrGovAccount(
      {
        sub: '102',
        email: 'arq@pr.gov.br',
        email_verified: 'true',
        hd: 'pr.gov.br',
        aud: fakeClientId,
        iss: 'accounts.google.com',
        exp: futureExp
      },
      fakeClientId
    );
    expect(okRoot.ok).toBe(true);

    const gmail = validatePrGovAccount(
      {
        email: 'usuario@gmail.com',
        email_verified: true,
        aud: fakeClientId,
        iss: 'https://accounts.google.com',
        exp: futureExp
      },
      fakeClientId
    );
    expect(gmail.ok).toBe(false);

    const lookalike = validatePrGovAccount(
      {
        email: 'user@fapr.gov.br',
        email_verified: true,
        hd: 'fapr.gov.br',
        aud: fakeClientId,
        iss: 'https://accounts.google.com',
        exp: futureExp
      },
      fakeClientId
    );
    expect(lookalike.ok).toBe(false);

    const noHd = validatePrGovAccount(
      {
        email: 'user@secid.pr.gov.br',
        email_verified: true,
        aud: fakeClientId,
        iss: 'https://accounts.google.com',
        exp: futureExp
      },
      fakeClientId
    );
    expect(noHd.ok).toBe(false);

    const expired = validatePrGovAccount(
      {
        email: 'user@secid.pr.gov.br',
        email_verified: true,
        hd: 'secid.pr.gov.br',
        aud: fakeClientId,
        iss: 'https://accounts.google.com',
        exp: Math.floor(Date.now() / 1000) - 60
      },
      fakeClientId
    );
    expect(expired.ok).toBe(false);
  });

  it('resolves /entrar and subpath routes cleanly for localhost and GitHub Pages', () => {
    expect(detectBasePath('/')).toBe('/');
    expect(detectBasePath('/entrar')).toBe('/');
    expect(detectBasePath('/entrar/')).toBe('/');
    expect(detectBasePath('/ParanaBIM/')).toBe('/ParanaBIM/');
    expect(detectBasePath('/ParanaBIM/entrar')).toBe('/ParanaBIM/');
    expect(detectBasePath('/ParanaBIM/entrar/')).toBe('/ParanaBIM/');

    expect(getEntrarPath('/')).toBe('/entrar');
    expect(getEntrarPath('/ParanaBIM/')).toBe('/ParanaBIM/entrar');
    expect(isEntrarRoute('/entrar')).toBe(true);
    expect(isEntrarRoute('/ParanaBIM/entrar/')).toBe(true);
    expect(isEntrarRoute('/ParanaBIM/')).toBe(false);
  });
});

describe('Sector classification', () => {
  it('classifies IFC structural, electrical and plumbing classes accurately', () => {
    const elLookup = new Map<number, BimElement>();
    const psetLookup = new Map<number, BimPropertySet>();

    const makeEl = (category: string, name: string): BimElement => ({
      id: 1,
      parentId: null,
      levelId: null,
      kind: 'Element',
      name,
      category,
      typeName: null,
      ifcGuid: null,
      sectorId: 'outros',
      hasGeometry: true,
      childrenIds: [],
      propertySetIds: []
    });

    expect(classifySector(makeEl('IfcColumn', 'Pilar P1'), elLookup, psetLookup)).toBe('estrutura');
    expect(classifySector(makeEl('IfcElectricDistributionBoard', 'QDC-01'), elLookup, psetLookup)).toBe('eletrica');
    expect(classifySector(makeEl('IfcPipeSegment', 'Coluna AF'), elLookup, psetLookup)).toBe('hidraulica');
    expect(classifySector(makeEl('IfcWall', 'Alvenaria Sul'), elLookup, psetLookup)).toBe('alvenaria');
    expect(classifySector(makeEl('IfcProxy', 'Caixa d-agua superior'), elLookup, psetLookup)).toBe('hidraulica');
  });
});

describe('Rotatable X, Y, Z clip axis math', () => {
  it('produces an orthonormal basis rotated 30 degrees around BIM Z (Y-up Y)', () => {
    const { uX, uY, uZ } = computeClipBasis({
      rotXDeg: 0,
      rotYDeg: 0,
      rotZDeg: 30,
      sourceElementName: null
    });

    const dotXY = uX.x * uY.x + uX.y * uY.y + uX.z * uY.z;
    const dotXZ = uX.x * uZ.x + uX.y * uZ.y + uX.z * uZ.z;
    expect(Math.abs(dotXY)).toBeLessThan(1e-6);
    expect(Math.abs(dotXZ)).toBeLessThan(1e-6);
    expect(uZ.y).toBeCloseTo(1, 5);
    expect(uX.x).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 5);
    expect(-uX.z).toBeCloseTo(Math.sin((30 * Math.PI) / 180), 5);
  });

  it('recovers ~30 degree Z rotation from a 30-deg wall normal in Y-up space', () => {
    const angle = (30 * Math.PI) / 180;
    const rot = computeClipRotationFromYUpNormal({ x: Math.cos(angle), y: 0, z: -Math.sin(angle) }, 0);
    expect(rot.rotZDeg).toBeCloseTo(30, 1);
    expect(rot.rotXDeg).toBe(0);
    expect(rot.rotYDeg).toBe(0);
  });
});

describe('Client-side Web-IFC parsing and worker batch generation', () => {
  it('parses generated Demo IFC4 STEP file with sectors, storeys, Psets and valid geometry batches', async () => {
    const { fileName, bytes } = generateSampleIfcBytes();
    const scene = await parseIfcBuffer({
      blockId: 'demo_1',
      fileName,
      fileSizeBytes: bytes.byteLength,
      buffer: bytes.slice().buffer,
      isDemo: true
    });

    expect(scene.summary.warnings).toHaveLength(0);
    expect(scene.summary.elementsWithGeometry).toBeGreaterThanOrEqual(45);
    expect(scene.summary.triangleCount).toBeGreaterThan(400);
    expect(scene.summary.levels.length).toBe(4);
    expect(scene.summary.sectors.length).toBeGreaterThanOrEqual(8);
    expect(scene.batches.length).toBeGreaterThan(5);

    const col = scene.elements.find((e) => e.name.includes('Pilar P1 (Térreo)'));
    expect(col).toBeDefined();
    expect(col?.sectorId).toBe('estrutura');

    // Verify Y-up bounds span expected ~9.5m height (-2.6m pile to ~8.26m roof ridge)
    expect(scene.summary.bounds.minY).toBeLessThan(-2.0);
    expect(scene.summary.bounds.maxY).toBeGreaterThan(7.5);
  });

  it('parses compressed .ifczip angled 30-degree annex cleanly via fflate + web-ifc', async () => {
    const { fileName, bytes } = generateAngledAnnexIfcBytes();
    const zipped = zipSync({ [fileName]: bytes, 'readme.txt': strToU8('info') });
    const scene = await parseIfcBuffer({
      blockId: 'demo_zip',
      fileName: 'Anexo_30.ifczip',
      fileSizeBytes: zipped.byteLength,
      buffer: zipped.slice().buffer
    });

    expect(scene.summary.format).toBe('IFCZIP');
    expect(scene.summary.elementsWithGeometry).toBe(5);
    expect(scene.batches.some((b) => (b.edgePositions?.length || 0) > 0)).toBe(true);
  });
});
