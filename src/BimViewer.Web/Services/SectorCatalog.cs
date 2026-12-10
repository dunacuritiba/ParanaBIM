using BimViewer.Web.Models;

namespace BimViewer.Web.Services;

public static class SectorCatalog
{
    public static readonly IReadOnlyList<SectorDefinition> All =
    [
        new("topografia", "Topografia / Topologia", "Terreno, implantação, platôs, curvas de nível e escavação", "#65A30D", 1),
        new("fundacao", "Fundação", "Sapatas, estacas, blocos, baldrames e radier", "#64748B", 2),
        new("estrutura", "Estrutura", "Pilares, vigas, lajes, escadas, rampas e estruturas metálicas", "#2563EB", 3),
        new("alvenaria", "Alvenaria / Vedações", "Paredes, blocos cerâmicos/concreto, drywall e divisórias", "#D97706", 4),
        new("cobertura", "Cobertura / Telhado", "Telhados, estruturas de cobertura, rufos e calhas", "#DC2626", 5),
        new("esquadrias", "Esquadrias", "Portas, janelas, fachadas envidraçadas e caixilhos", "#0891B2", 6),
        new("eletrica", "Elétrica", "Eletrodutos, eletrocalhas, quadros, luminárias e tomadas", "#EAB308", 7),
        new("hidraulica", "Hidrossanitária", "Tubulações de água, esgoto, drenagem, registros e louças", "#0284C7", 8),
        new("climatizacao", "Climatização / HVAC", "Dutos de ar, difusores, condensadoras e exaustão", "#059669", 9),
        new("acabamentos", "Acabamentos / Mobiliário", "Pisos, forros, revestimentos, guarda-corpos e mobiliário", "#7C3AED", 10),
        new("outros", "Outros Elementos", "Demais elementos genéricos ou proxies sem disciplina explícita", "#94A3B8", 11)
    ];

    public static readonly IReadOnlyDictionary<string, SectorDefinition> ById =
        All.ToDictionary(s => s.Id, StringComparer.OrdinalIgnoreCase);
}
