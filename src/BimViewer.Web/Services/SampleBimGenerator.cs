using System.Globalization;
using IfcIO;
using IfcIO.Geometry;
using IfcIO.Model;
using IfcIO.Schema;
using NwcIO;
using NwcIO.Model;

namespace BimViewer.Web.Services;

public sealed class SampleBimGenerator
{
    public byte[] GenerateIfcSampleBytes()
    {
        var model = IfcModel.Create("Residência Multi-Setores Demo", IfcSchema.Ifc4);
        model.LengthUnit = IfcLengthUnit.Metre;

        var subsolo = model.AddStorey("Subsolo / Fundação", elevation: -1.2);
        var terreo = model.AddStorey("Térreo", elevation: 0.0);
        var pav1 = model.AddStorey("1º Pavimento", elevation: 3.2);
        var cobertura = model.AddStorey("Cobertura", elevation: 6.4);

        var matTerrain = Mat("Terreno Gramado", 0.42, 0.56, 0.22);
        var matConcrete = Mat("Concreto Estrutural", 0.58, 0.62, 0.68);
        var matFoundation = Mat("Concreto Fundação", 0.40, 0.45, 0.52);
        var matWall = Mat("Alvenaria Cerâmica", 0.85, 0.56, 0.30);
        var matRoof = Mat("Telha Cerâmica", 0.76, 0.26, 0.22);
        var matGlass = Mat("Vidro Temperado", 0.35, 0.78, 0.88, 0.55);
        var matWood = Mat("Madeira Porta", 0.54, 0.34, 0.18);
        var matElec = Mat("Eletroduto / Quadro Elétrico", 0.94, 0.73, 0.12);
        var matHyd = Mat("Tubulação PVC Hidráulica", 0.10, 0.62, 0.88);
        var matHvac = Mat("Duto Galvanizado HVAC", 0.16, 0.72, 0.52);

        // 1. TOPOGRAFIA / TOPOLOGIA
        AddIfcBox(model, "Terreno Natural — Lote 14x12m", -7, -6, -1.4, 7, 6, -0.15, matTerrain, subsolo, "IfcSite",
            ("Topografia", "Area", "168 m2"), ("Topografia", "Cota Referencia", "-0.15 m"));
        AddIfcBox(model, "Platô de Implantação e Passeio", -5.8, -6.0, -0.15, 5.8, -4.1, 0.0, matConcrete, terreo, "IfcGeographicElement",
            ("Topografia", "Tipo", "Calçada e Acesso"));

        // 2. FUNDAÇÃO
        double[] colXs = [-4.5, 0.0, 4.5];
        double[] colYs = [-3.5, 3.5];
        var sapIdx = 1;
        foreach (var cx in colXs)
        {
            foreach (var cy in colYs)
            {
                AddIfcBox(model, $"Sapata S{sapIdx++}", cx - 0.55, cy - 0.55, -1.2, cx + 0.55, cy + 0.55, -0.5,
                    matFoundation, subsolo, "IfcFooting", ("Fundação", "Fck", "30 MPa"), ("Fundação", "Tipo", "Sapata Isolada"));
                AddIfcBox(model, $"Estaca Escavada E{sapIdx - 1}", cx - 0.18, cy - 0.18, -2.6, cx + 0.18, cy + 0.18, -1.2,
                    matFoundation, subsolo, "IfcPile", ("Fundação", "Comprimento", "1.40 m"));
            }
        }
        // Vigas Baldrame
        AddIfcBox(model, "Viga Baldrame Sul", -4.7, -3.65, -0.5, 4.7, -3.35, 0.0, matFoundation, subsolo, "IfcFooting");
        AddIfcBox(model, "Viga Baldrame Norte", -4.7, 3.35, -0.5, 4.7, 3.65, 0.0, matFoundation, subsolo, "IfcFooting");
        AddIfcBox(model, "Viga Baldrame Oeste", -4.65, -3.5, -0.5, -4.35, 3.5, 0.0, matFoundation, subsolo, "IfcFooting");
        AddIfcBox(model, "Viga Baldrame Leste", 4.35, -3.5, -0.5, 4.65, 3.5, 0.0, matFoundation, subsolo, "IfcFooting");

        // 3. ESTRUTURA (Pilares, Vigas, Lajes, Escada)
        var pilIdx = 1;
        foreach (var cx in colXs)
        {
            foreach (var cy in colYs)
            {
                AddIfcBox(model, $"Pilar P{pilIdx} (Térreo)", cx - 0.16, cy - 0.16, 0.0, cx + 0.16, cy + 0.16, 3.2,
                    matConcrete, terreo, "IfcColumn", ("Pset_ColumnCommon", "LoadBearing", "TRUE"));
                AddIfcBox(model, $"Pilar P{pilIdx} (1º Pav)", cx - 0.16, cy - 0.16, 3.2, cx + 0.16, cy + 0.16, 6.4,
                    matConcrete, pav1, "IfcColumn", ("Pset_ColumnCommon", "LoadBearing", "TRUE"));
                pilIdx++;
            }
        }
        AddIfcBox(model, "Laje Piso Térreo", -4.8, -3.8, 0.0, 4.8, 3.8, 0.16, matConcrete, terreo, "IfcSlab");
        AddIfcBox(model, "Laje 1º Pavimento", -4.8, -3.8, 3.05, 4.8, 3.8, 3.25, matConcrete, pav1, "IfcSlab");
        AddIfcBox(model, "Laje Cobertura", -4.9, -3.9, 6.25, 4.9, 3.9, 6.45, matConcrete, cobertura, "IfcSlab");

        // Vigas superiores
        AddIfcBox(model, "Viga V101 Frontal", -4.65, -3.65, 2.75, 4.65, -3.35, 3.05, matConcrete, terreo, "IfcBeam");
        AddIfcBox(model, "Viga V102 Posterior", -4.65, 3.35, 2.75, 4.65, 3.65, 3.05, matConcrete, terreo, "IfcBeam");
        AddIfcBox(model, "Viga V201 Frontal", -4.65, -3.65, 5.95, 4.65, -3.35, 6.25, matConcrete, pav1, "IfcBeam");
        AddIfcBox(model, "Viga V202 Posterior", -4.65, 3.35, 5.95, 4.65, 3.65, 6.25, matConcrete, pav1, "IfcBeam");

        // Escada em degraus entre Térreo e 1º Pav
        for (var s = 0; s < 10; s++)
        {
            var sz0 = 0.16 + s * 0.29;
            var sy0 = -1.5 + s * 0.30;
            AddIfcBox(model, $"Degrau Escada #{s + 1}", 2.2, sy0, sz0, 3.4, sy0 + 0.32, sz0 + 0.18, matConcrete, terreo, "IfcStairFlight");
        }

        // 4. ALVENARIA & 6. ESQUADRIAS (Térreo + 1º Pavimento)
        foreach (var (storey, zBase, label) in new[] { (terreo, 0.16, "Térreo"), (pav1, 3.25, "1º Pav") })
        {
            var zTop = zBase + 2.65;
            // Parede Norte (fundo)
            var wN = AddIfcBox(model, $"Alvenaria Norte ({label})", -4.5, 3.4, zBase, 4.5, 3.6, zTop, matWall, storey, "IfcWall");
            wN.PropertySets.Add(StandardPsets.WallCommon(loadBearing: false, isExternal: true, fireRating: "REI 90"));

            // Parede Oeste (esquerda)
            AddIfcBox(model, $"Alvenaria Oeste ({label})", -4.6, -3.5, zBase, -4.4, 3.5, zTop, matWall, storey, "IfcWall");
            // Parede Leste (direita)
            AddIfcBox(model, $"Alvenaria Leste ({label})", 4.4, -3.5, zBase, 4.6, 3.5, zTop, matWall, storey, "IfcWall");

            // Parede Sul (frente dividida para porta/janela)
            AddIfcBox(model, $"Alvenaria Sul Esq ({label})", -4.5, -3.6, zBase, -1.2, -3.4, zTop, matWall, storey, "IfcWall");
            AddIfcBox(model, $"Alvenaria Sul Dir ({label})", 0.2, -3.6, zBase, 4.5, -3.4, zTop, matWall, storey, "IfcWall");
            AddIfcBox(model, $"Verga Porta Sul ({label})", -1.2, -3.6, zBase + 2.15, 0.2, -3.4, zTop, matWall, storey, "IfcWall");

            // Parede divisória interna (banheiro / sala técnica)
            AddIfcBox(model, $"Alvenaria Interna Divisória ({label})", -1.0, 0.0, zBase, -0.85, 3.4, zTop, matWall, storey, "IfcWall");

            // Porta & Janelas
            AddIfcBox(model, $"Porta Principal ({label})", -1.18, -3.56, zBase, 0.18, -3.44, zBase + 2.12, matWood, storey, "IfcDoor");
            AddIfcBox(model, $"Janela Panorâmica Sul ({label})", 1.2, -3.58, zBase + 0.9, 3.4, -3.42, zBase + 2.15, matGlass, storey, "IfcWindow");
            AddIfcBox(model, $"Janela Lateral Oeste ({label})", -4.58, -1.2, zBase + 1.0, -4.42, 1.2, zBase + 2.1, matGlass, storey, "IfcWindow");
        }

        // 5. COBERTURA / TELHADO
        AddIfcGableRoof(model, "Telhado Duas Águas Principal", -5.2, -4.2, 6.45, 5.2, 4.2, 8.1, matRoof, cobertura);

        // 7. ELÉTRICA (QDC, Eletrodutos, Luminárias)
        AddIfcBox(model, "Quadro de Distribuição Geral (QDC-01)", -0.84, 0.8, 1.35, -0.70, 1.35, 2.05,
            matElec, terreo, "IfcElectricDistributionBoard", ("Elétrica", "Tensão", "220/127V Trifásico"), ("Elétrica", "Disjuntores", "24 polos"));
        AddIfcBox(model, "Prumada Eletroduto Principal", -0.80, 1.02, 0.16, -0.73, 1.09, 6.15, matElec, terreo, "IfcCableCarrierSegment");
        AddIfcBox(model, "Eletrocalha Teto Térreo", -3.8, 0.98, 2.65, 3.8, 1.16, 2.73, matElec, terreo, "IfcCableCarrierSegment");
        AddIfcBox(model, "Eletrocalha Teto 1º Pav", -3.8, 0.98, 5.80, 3.8, 1.16, 5.88, matElec, pav1, "IfcCableCarrierSegment");
        AddIfcBox(model, "Luminária LED Sala Térreo", -2.6, -1.2, 2.94, -1.6, -0.9, 3.04, matElec, terreo, "IfcLightFixture");
        AddIfcBox(model, "Luminária LED 1º Pavimento", -2.6, -1.2, 6.14, -1.6, -0.9, 6.24, matElec, pav1, "IfcLightFixture");

        // 8. HIDROSSANITÁRIA
        AddIfcBox(model, "Caixa d'Água Superior 2000L", -3.6, 1.4, 6.45, -2.1, 2.8, 7.45,
            matHyd, cobertura, "IfcTank", ("Hidráulica", "Capacidade", "2000 L"));
        AddIfcBox(model, "Coluna Água Fria AF-01", -2.9, 2.4, 0.16, -2.78, 2.52, 6.45, matHyd, terreo, "IfcPipeSegment");
        AddIfcBox(model, "Coluna Esgoto ES-01", -3.3, 2.8, -0.45, -3.15, 2.95, 6.25, matHyd, terreo, "IfcPipeSegment");
        AddIfcBox(model, "Ramal Hidráulico Banho Térreo", -3.2, 2.4, 0.75, -1.2, 2.48, 0.83, matHyd, terreo, "IfcPipeSegment");
        AddIfcBox(model, "Bancada / Lavatório Térreo", -2.5, 2.85, 0.80, -1.6, 3.35, 0.95, matHyd, terreo, "IfcSanitaryTerminal");

        // 9. CLIMATIZAÇÃO / HVAC
        AddIfcBox(model, "Condensadora Split Externa", 4.62, 1.2, 3.55, 5.15, 2.1, 4.25, matHvac, pav1, "IfcUnitaryEquipment");
        AddIfcBox(model, "Duto Climatização Insuflamento", 0.5, -0.2, 5.75, 4.55, 0.25, 6.02, matHvac, pav1, "IfcDuctSegment");

        using var ms = new MemoryStream();
        model.Save(ms, "Residencial_Modelo_BIM.ifc");
        return ms.ToArray();
    }

    public byte[] GenerateNwcSampleBytes()
    {
        var fileInfo = new NwcFileInfo
        {
            SourcePath = "Galpao_Industrial_Navisworks.nwc",
            LoaderPlugin = "LcOpRevitExport",
            SourceTimestampUtc = DateTime.UtcNow,
            LengthUnit = NwcLengthUnit.Meters
        };

        var root = new NwcNode { Id = 0, Name = "Galpao_Industrial_Navisworks.nwc", Class = "LcOaPartition" };
        var materials = new List<NwcMaterial>();
        var meshes = new List<NwcMesh>();

        // Materials
        var matSite = NwcMat(1, "Topografia Terreno", 101, 163, 13);
        var matFund = NwcMat(2, "Concreto Fundação", 100, 116, 139);
        var matSteel = NwcMat(3, "Aço Estrutural", 37, 99, 235);
        var matWall = NwcMat(4, "Alvenaria Bloco", 217, 119, 6);
        var matElec = NwcMat(5, "Elétrica Bandejamento", 234, 179, 8);
        var matHyd = NwcMat(6, "Hidráulica Incêndio", 2, 132, 199);
        var matRoof = NwcMat(7, "Cobertura Metálica", 220, 38, 38);
        materials.AddRange([matSite, matFund, matSteel, matWall, matElec, matHyd, matRoof]);

        var nextMeshId = 1;
        var nextNodeId = 1;

        NwcNode AddSectorGroup(string groupName)
        {
            var g = new NwcNode { Id = nextNodeId++, Name = groupName, Class = "LcOaNode", Parent = root };
            root.Children.Add(g);
            return g;
        }

        void AddNwcBox(NwcNode parent, string name, string category, double x0, double y0, double z0, double x1, double y1, double z1, NwcMaterial mat)
        {
            var node = new NwcNode
            {
                Id = nextNodeId++,
                Name = name,
                Class = "LcRevitElement",
                Parent = parent,
                IsElement = true,
                ElementGuid = Guid.NewGuid()
            };
            node.PropertyTabs.Add(new NwcPropertyTab
            {
                Name = "Elemento BIM",
                InternalName = "LcRevitData",
                Properties =
                [
                    new NwcPropertyRecord { FirstInt = 0, Tag = 0, Class = "LcOaProp", Name = "Category", Value = category, TabInternalName = "LcRevitData" },
                    new NwcPropertyRecord { FirstInt = 0, Tag = 0, Class = "LcOaProp", Name = "Setor", Value = parent.Name, TabInternalName = "LcRevitData" },
                    new NwcPropertyRecord { FirstInt = 0, Tag = 0, Class = "LcOaProp", Name = "Dimensões (m)", Value = $"{x1 - x0:F2} × {y1 - y0:F2} × {z1 - z0:F2}", TabInternalName = "LcRevitData" }
                ]
            });
            parent.Children.Add(node);

            var (verts, idx, norms) = BuildBoxTriangles(x0, y0, z0, x1, y1, z1);
            var mesh = new NwcMesh
            {
                Id = nextMeshId++,
                Name = name,
                Node = node,
                Material = mat,
                Vertices = verts,
                Indices = idx,
                Normals = norms
            };
            node.Mesh = mesh;
            node.Meshes.Add(mesh);
            meshes.Add(mesh);
        }

        var gTopo = AddSectorGroup("01_Topografia");
        AddNwcBox(gTopo, "Terreno Industrial Compactado", "Topography", -9, -7, -0.8, 9, 7, -0.08, matSite);

        var gFund = AddSectorGroup("02_Fundacao");
        foreach (var x in new[] { -6.5, 0.0, 6.5 })
        {
            foreach (var y in new[] { -4.5, 4.5 })
            {
                AddNwcBox(gFund, $"Sapata Bloco ({x:0.#}, {y:0.#})", "Structural Foundations", x - 0.6, y - 0.6, -1.0, x + 0.6, y + 0.6, -0.08, matFund);
            }
        }
        AddNwcBox(gFund, "Radier Piso Industrial", "Structural Foundations", -7.0, -5.0, -0.08, 7.0, 5.0, 0.15, matFund);

        var gEst = AddSectorGroup("03_Estrutura");
        foreach (var x in new[] { -6.5, 0.0, 6.5 })
        {
            foreach (var y in new[] { -4.5, 4.5 })
            {
                AddNwcBox(gEst, $"Pilar Metálico W250 ({x:0.#}, {y:0.#})", "Structural Columns", x - 0.18, y - 0.18, 0.15, x + 0.18, y + 0.18, 5.6, matSteel);
            }
        }
        AddNwcBox(gEst, "Viga Cobertura Longitudinal Sul", "Structural Framing", -6.6, -4.65, 5.15, 6.6, -4.35, 5.6, matSteel);
        AddNwcBox(gEst, "Viga Cobertura Longitudinal Norte", "Structural Framing", -6.6, 4.35, 5.15, 6.6, 4.65, 5.6, matSteel);
        AddNwcBox(gEst, "Mezanino Técnico Laje", "Floors", -6.5, 0.5, 2.95, 0.0, 4.5, 3.15, matSteel);

        var gAlv = AddSectorGroup("04_Alvenaria");
        AddNwcBox(gAlv, "Parede Alvenaria Posterior", "Walls", -6.5, 4.4, 0.15, 6.5, 4.65, 3.2, matWall);
        AddNwcBox(gAlv, "Parede Alvenaria Lateral Oeste", "Walls", -6.65, -4.5, 0.15, -6.4, 4.5, 3.2, matWall);
        AddNwcBox(gAlv, "Parede Alvenaria Lateral Leste", "Walls", 6.4, -4.5, 0.15, 6.65, 4.5, 3.2, matWall);
        AddNwcBox(gAlv, "Parede Sala Técnica Mezanino", "Walls", -0.15, 0.5, 3.15, 0.05, 4.4, 5.2, matWall);

        var gEle = AddSectorGroup("05_Eletrica");
        AddNwcBox(gEle, "Painel Geral QGBT", "Electrical Equipment", -6.35, 2.2, 0.3, -5.85, 3.8, 2.2, matElec);
        AddNwcBox(gEle, "Eletrocalha Principal Aérea", "Cable Trays", -6.0, -0.2, 4.75, 6.0, 0.25, 4.92, matElec);
        AddNwcBox(gEle, "Barramento Blindado Linha A", "Electrical Fixtures", -5.5, -2.5, 4.75, 5.5, -2.35, 4.88, matElec);

        var gHid = AddSectorGroup("06_Hidraulica");
        AddNwcBox(gHid, "Rede Sprinklers Principal", "Pipes", -6.1, 1.5, 4.95, 6.1, 1.65, 5.10, matHyd);
        AddNwcBox(gHid, "Prumada Hidrante Central", "Pipes", -6.2, -3.5, 0.15, -6.05, -3.35, 5.05, matHyd);

        var gCob = AddSectorGroup("07_Cobertura");
        AddNwcBox(gCob, "Telha Termoacústica Galpão", "Roofs", -7.2, -5.2, 5.6, 7.2, 5.2, 5.82, matRoof);

        var doc = NwcDocument.Create(
            fileInfo: fileInfo,
            meshes: meshes,
            transforms: [],
            savedViewpoints: [],
            guids: [],
            propertyRecords: [],
            materials: materials,
            rootNode: root,
            xRefs: null,
            dbCache: null,
            selectionSets: [],
            timeLiner: null,
            appearanceProfiler: null);

        using var ms = new MemoryStream();
        NwcWriter.WriteNative(doc, ms);
        return ms.ToArray();
    }

    private static IfcMaterial Mat(string name, double r, double g, double b, double alpha = 1.0) => new()
    {
        Name = name,
        R = r,
        G = g,
        B = b,
        Alpha = alpha
    };

    private static NwcMaterial NwcMat(int id, string name, byte r, byte g, byte b) => new()
    {
        Id = id,
        Name = name,
        Color = new NwcIO.Model.RgbaColor(r / 255f, g / 255f, b / 255f, 1f),
        Roughness = 0.55f,
        Metallic = 0.1f
    };

    private static IfcElement AddIfcBox(
        IfcModel model,
        string name,
        double x0, double y0, double z0,
        double x1, double y1, double z1,
        IfcMaterial material,
        IfcBuildingStorey storey,
        string ifcType,
        params (string Pset, string Prop, string Value)[] customProps)
    {
        var verts = new IfcVector3[]
        {
            new(x0, y0, z0), new(x1, y0, z0), new(x1, y1, z0), new(x0, y1, z0),
            new(x0, y0, z1), new(x1, y0, z1), new(x1, y1, z1), new(x0, y1, z1)
        };
        int[] indices =
        [
            0, 2, 1, 0, 3, 2, // bottom
            4, 5, 6, 4, 6, 7, // top
            0, 1, 5, 0, 5, 4, // front (-Y)
            2, 3, 7, 2, 7, 6, // back (+Y)
            0, 4, 7, 0, 7, 3, // left (-X)
            1, 2, 6, 1, 6, 5  // right (+X)
        ];

        var el = model.AddMesh(name, verts, indices, material, storey, ifcType);
        var dimsPset = el.GetOrCreatePropertySet("Dimensões BIM");
        dimsPset.Add("Comprimento (X)", $"{(x1 - x0).ToString("F2", CultureInfo.InvariantCulture)} m");
        dimsPset.Add("Largura (Y)", $"{(y1 - y0).ToString("F2", CultureInfo.InvariantCulture)} m");
        dimsPset.Add("Altura (Z)", $"{(z1 - z0).ToString("F2", CultureInfo.InvariantCulture)} m");

        foreach (var (psetName, propName, propVal) in customProps)
        {
            var pset = el.GetOrCreatePropertySet(psetName);
            pset.Add(propName, propVal);
        }
        return el;
    }

    private static void AddIfcGableRoof(
        IfcModel model,
        string name,
        double x0, double y0, double zEave,
        double x1, double y1, double zRidge,
        IfcMaterial material,
        IfcBuildingStorey storey)
    {
        var yMid = (y0 + y1) / 2.0;
        var thick = 0.16;
        var verts = new IfcVector3[]
        {
            new(x0, y0, zEave), new(x1, y0, zEave), new(x1, yMid, zRidge), new(x0, yMid, zRidge),
            new(x0, y1, zEave), new(x1, y1, zEave),
            new(x0, y0, zEave + thick), new(x1, y0, zEave + thick), new(x1, yMid, zRidge + thick), new(x0, yMid, zRidge + thick),
            new(x0, y1, zEave + thick), new(x1, y1, zEave + thick)
        };
        int[] indices =
        [
            6, 7, 8, 6, 8, 9,       // south top slope
            9, 8, 11, 9, 11, 10,    // north top slope
            0, 2, 1, 0, 3, 2,       // south bottom
            3, 5, 2, 3, 4, 5,       // north bottom
            0, 1, 7, 0, 7, 6,       // south eave
            4, 10, 11, 4, 11, 5,    // north eave
            0, 6, 9, 0, 9, 3,       // west gable south
            3, 9, 10, 3, 10, 4,     // west gable north
            1, 2, 8, 1, 8, 7,       // east gable south
            2, 5, 11, 2, 11, 8      // east gable north
        ];
        model.AddMesh(name, verts, indices, material, storey, "IfcRoof");
    }

    private static (List<Vector3d> Vertices, List<int> Indices, List<Vector3d> Normals) BuildBoxTriangles(
        double x0, double y0, double z0, double x1, double y1, double z1)
    {
        var verts = new List<Vector3d>(24);
        var norms = new List<Vector3d>(24);
        var indices = new List<int>(36);

        void AddFace(Vector3d p0, Vector3d p1, Vector3d p2, Vector3d p3, Vector3d n)
        {
            var baseIdx = verts.Count;
            verts.Add(p0); verts.Add(p1); verts.Add(p2); verts.Add(p3);
            norms.Add(n); norms.Add(n); norms.Add(n); norms.Add(n);
            indices.Add(baseIdx); indices.Add(baseIdx + 1); indices.Add(baseIdx + 2);
            indices.Add(baseIdx); indices.Add(baseIdx + 2); indices.Add(baseIdx + 3);
        }

        AddFace(new(x0, y1, z0), new(x1, y1, z0), new(x1, y0, z0), new(x0, y0, z0), new(0, 0, -1));
        AddFace(new(x0, y0, z1), new(x1, y0, z1), new(x1, y1, z1), new(x0, y1, z1), new(0, 0, 1));
        AddFace(new(x0, y0, z0), new(x1, y0, z0), new(x1, y0, z1), new(x0, y0, z1), new(0, -1, 0));
        AddFace(new(x1, y1, z0), new(x0, y1, z0), new(x0, y1, z1), new(x1, y1, z1), new(0, 1, 0));
        AddFace(new(x0, y1, z0), new(x0, y0, z0), new(x0, y0, z1), new(x0, y1, z1), new(-1, 0, 0));
        AddFace(new(x1, y0, z0), new(x1, y1, z0), new(x1, y1, z1), new(x1, y0, z1), new(1, 0, 0));

        return (verts, indices, norms);
    }
}
