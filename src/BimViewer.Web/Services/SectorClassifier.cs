using System.Globalization;
using System.Text;
using IOScene;

namespace BimViewer.Web.Services;

public static class SectorClassifier
{
    public static string Classify(
        SceneElement element,
        IReadOnlyDictionary<long, SceneElement> elementLookup,
        IReadOnlyDictionary<int, ScenePropertySet> propertySetLookup)
    {
        var category = Normalize(element.Category);
        var typeName = Normalize(element.TypeName);
        var name = Normalize(element.Name);
        var ancestorText = BuildAncestorText(element, elementLookup);
        var propertyText = BuildPropertyText(element, propertySetLookup);

        // 1. Explicit IFC class exact/prefix mapping (highest signal for IFC models)
        if (!string.IsNullOrEmpty(category))
        {
            if (category is "IFCSITE" or "IFCGEOGRAPHICELEMENT" or "IFCTOPOGRAPHY" or "IFCEARTHWORKSCUT"
                or "IFCEARTHWORKSFILL" or "IFCEARTHWORKSELEMENT" or "IFCROAD" or "IFCPAVEMENT")
                return "topografia";

            if (category is "IFCFOOTING" or "IFCPILE" or "IFCCAISSONFOUNDATION" or "IFCDEEPFOUNDATION")
                return "fundacao";

            if (category is "IFCROOF")
                return "cobertura";

            if (category is "IFCDOOR" or "IFCWINDOW" or "IFCCURTAINWALL")
                return "esquadrias";

            if (category is "IFCCABLECARRIERFITTING" or "IFCCABLECARRIERSEGMENT" or "IFCCABLEFITTING"
                or "IFCCABLESEGMENT" or "IFCELECTRICAPPLIANCE" or "IFCELECTRICDISTRIBUTIONBOARD"
                or "IFCELECTRICFLOWSTORAGEDEVICE" or "IFCELECTRICGENERATOR" or "IFCELECTRICMOTOR"
                or "IFCELECTRICTIMECONTROL" or "IFCJUNCTIONBOX" or "IFCLAMP" or "IFCLIGHTFIXTURE"
                or "IFCOUTLET" or "IFCPROTECTIVEDEVICE" or "IFCSWITCHINGDEVICE" or "IFCTRANSFORMER"
                or "IFCELECTRICFLOWTREATMENTDEVICE" or "IFCCOMMUNICATIONSAPPLIANCE")
                return "eletrica";

            if (category is "IFCPIPESEGMENT" or "IFCPIPEFITTING" or "IFCSANITARYTERMINAL" or "IFCPUMP"
                or "IFCVALVE" or "IFCWASTETERMINAL" or "IFCINTERCEPTOR" or "IFCSTATION"
                or "IFCFIRESUPPRESSIONTERMINAL" or "IFCTANK")
                return "hidraulica";

            if (category is "IFCDUCTSEGMENT" or "IFCDUCTFITTING" or "IFCDUCTSILENCER" or "IFCAIRTERMINAL"
                or "IFCAIRTERMINALBOX" or "IFCAIRTOAIRHEATRECOVERY" or "IFCBOILER" or "IFCCHILLER"
                or "IFCCOIL" or "IFCCOMPRESSOR" or "IFCCONDENSER" or "IFCCOOLINGTOWER" or "IFCDAMPER"
                or "IFCEVAPORATIVECOOLER" or "IFCEVAPORATOR" or "IFCFAN" or "IFCFILTER"
                or "IFCHEATEXCHANGER" or "IFCHUMIDIFIER" or "IFCSPACEHEATER" or "IFCUNITARYEQUIPMENT")
                return "climatizacao";

            if (category is "IFCBEAM" or "IFCCOLUMN" or "IFCMEMBER" or "IFCPLATE" or "IFCSTAIR"
                or "IFCSTAIRFLIGHT" or "IFCRAMP" or "IFCRAMPFLIGHT" or "IFCTENDON" or "IFCREINFORCINGBAR"
                or "IFCREINFORCINGMESH" or "IFCSTRUCTURALCURVEMEMBER" or "IFCSTRUCTURALSURFACEMEMBER")
                return "estrutura";

            if (category is "IFCCOVERING" or "IFCFURNISHINGELEMENT" or "IFCFURNITURE" or "IFCRAILING"
                or "IFCSYSTEMFURNITUREELEMENT")
                return "acabamentos";
        }

        var categoryText = $"{category} {ExtractCategoryProperties(element, propertySetLookup)}";
        if (TryClassifyByKeywords(categoryText) is { } byCategory)
            return byCategory;

        var combined = $"{category} {typeName} {name} {propertyText} {ancestorText}";

        // 2. Keyword matching across name, type, properties, and Navisworks hierarchy/layers (PT-BR & EN)
        if (TryClassifyByKeywords(combined) is { } byCombined)
            return byCombined;

        // 3. Fallback IFC classes that depend on context (e.g. IfcWall -> alvenaria, IfcSlab -> estrutura)
        if (category is "IFCWALL" or "IFCWALLSTANDARDCASE" or "IFCWALLELEMENTEDCASE")
            return "alvenaria";

        if (category is "IFCSLAB" or "IFCSLABSTANDARDCASE" or "IFCSLABELEMENTEDCASE")
            return "estrutura";

        return "outros";
    }

    private static string? TryClassifyByKeywords(string text)
    {
        if (string.IsNullOrWhiteSpace(text))
            return null;

        if (ContainsAny(text,
            "topograf", "topolog", "terreno", "implantac", "curva de nivel", "plato", "aterro",
            "escavac", "talude", "toposurface", "topography", "terrain", "earthwork", "grading", "site"))
            return "topografia";

        if (ContainsAny(text,
            "fundac", "sapata", "estaca", "tubulao", "baldrame", "radier", "bloco de coroamento",
            "alicerce", "footing", "foundation", "pile", "caisson", "substructure"))
            return "fundacao";

        if (ContainsAny(text,
            "eletric", "eletroduto", "eletrocalha", "perfilado", "quadro de distribuic", "qdc", "qdg", "qgbt",
            "luminaria", "tomada", "interruptor", "disjuntor", "transformador", "cabo", "fiacao",
            "conduit", "cable tray", "lighting", "electrical", "panelboard", "switchgear", "power"))
            return "eletrica";

        if (ContainsAny(text,
            "hidraul", "hidrossanit", "agua fria", "agua quente", "esgoto", "pluvial", "drenag",
            "tubulac", "tubo pvc", "caixa d'agua", "reservatorio", "caixa de gordura", "registro",
            "torneira", "vaso sanitario", "bacia", "lavatorio", "chuveiro", "incendio", "sprinkler",
            "plumbing", "sanitary", "piping", "pipe", "water", "sewer", "drainage", "fire protection"))
            return "hidraulica";

        if (ContainsAny(text,
            "climatiz", "ar condicionado", "ar-condicionado", "hvac", "duto", "difusor", "grelha",
            "exaust", "ventilac", "chiller", "fan coil", "fancoil", "evaporadora", "condensadora",
            "duct", "air terminal", "mechanical"))
            return "climatizacao";

        if (ContainsAny(text,
            "estrutur", "pilar", "viga", "laje", "escada", "rampa", "trelica", "metalic", "aco",
            "concreto armado", "structural", "column", "beam", "slab", "framing", "truss", "stair"))
            return "estrutura";

        if (ContainsAny(text,
            "cobertura", "telhad", "telha", "cumeeira", "rufo", "calha", "platibanda", "tesoura",
            "terca", "caibro", "roof"))
            return "cobertura";

        if (ContainsAny(text,
            "esquadria", "porta", "janela", "caixilho", "portao", "basculante", "veneziana",
            "door", "window", "glazing", "curtain wall", "mullion"))
            return "esquadrias";

        if (ContainsAny(text,
            "alvenaria", "parede", "bloco ceramico", "bloco de concreto", "tijolo", "drywall",
            "gesso acartonado", "vedac", "divisoria", "muro", "wall", "masonry", "partition"))
            return "alvenaria";

        if (ContainsAny(text,
            "acabamento", "revestimento", "forro", "piso", "contrapiso", "ceramica", "porcelanato",
            "rodape", "pintura", "mobiliario", "movel", "guarda-corpo", "corrimao",
            "finish", "ceiling", "floor", "furniture", "casework", "railing"))
            return "acabamentos";

        return null;
    }

    private static string ExtractCategoryProperties(SceneElement element, IReadOnlyDictionary<int, ScenePropertySet> psetLookup)
    {
        if (element.PropertySetIds.Count == 0)
            return string.Empty;

        var sb = new StringBuilder();
        foreach (var setId in element.PropertySetIds)
        {
            if (!psetLookup.TryGetValue(setId, out var set))
                continue;

            foreach (var prop in set.Properties)
            {
                var pName = Normalize(prop.Name);
                if (pName is "category" or "categoria" or "discipline" or "disciplina" or "setor" or "layer" or "camada")
                {
                    sb.Append(' ').Append(Normalize(prop.Value.Text));
                }
            }
        }
        return sb.ToString();
    }

    private static string BuildAncestorText(SceneElement element, IReadOnlyDictionary<long, SceneElement> lookup)
    {
        var sb = new StringBuilder();
        var current = element.ParentId;
        var guard = 0;
        while (current.HasValue && guard++ < 16 && lookup.TryGetValue(current.Value, out var parent))
        {
            if (parent.Kind is SceneNodeKind.Level or SceneNodeKind.Model)
                break;

            sb.Append(' ').Append(Normalize(parent.Name));
            sb.Append(' ').Append(Normalize(parent.Category));
            current = parent.ParentId;
        }
        return sb.ToString();
    }

    private static string BuildPropertyText(SceneElement element, IReadOnlyDictionary<int, ScenePropertySet> psetLookup)
    {
        if (element.PropertySetIds.Count == 0)
            return string.Empty;

        var sb = new StringBuilder();
        foreach (var setId in element.PropertySetIds)
        {
            if (!psetLookup.TryGetValue(setId, out var set))
                continue;

            sb.Append(' ').Append(Normalize(set.Name));
            foreach (var prop in set.Properties)
            {
                var pName = Normalize(prop.Name);
                if (pName is "category" or "categoria" or "layer" or "camada" or "discipline" or "disciplina"
                    or "setor" or "system classification" or "system type" or "sistema" or "reference" or "familia")
                {
                    sb.Append(' ').Append(Normalize(prop.Value.Text));
                }
            }
        }
        return sb.ToString();
    }

    private static bool ContainsAny(string haystack, params string[] needles)
    {
        foreach (var needle in needles)
        {
            if (haystack.Contains(needle, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private static string Normalize(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return string.Empty;

        var decomposed = input.Trim().Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(decomposed.Length);
        foreach (var ch in decomposed)
        {
            var category = CharUnicodeInfo.GetUnicodeCategory(ch);
            if (category != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(char.ToLowerInvariant(ch));
            }
        }
        return sb.ToString();
    }
}
