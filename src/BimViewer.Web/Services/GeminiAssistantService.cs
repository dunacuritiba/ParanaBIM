using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using BimViewer.Web.Models;
using Google.GenAI.Types;
using GenAiType = Google.GenAI.Types.Type;

namespace BimViewer.Web.Services;

public sealed class GeminiAssistantService
{
    private const int MaxToolIterations = 4;
    private const int MaxScreenshotBytes = 8 * 1024 * 1024;
    private const string InteractionsEndpoint = "https://generativelanguage.googleapis.com/v1/interactions";

    private readonly GeminiConfigStore _configStore;
    private readonly BimStorageService _storage;
    private readonly IHttpClientFactory _httpClientFactory;

    private static readonly JsonSerializerOptions CompactJson = new(JsonSerializerDefaults.Web);

    public GeminiAssistantService(
        GeminiConfigStore configStore,
        BimStorageService storage,
        IHttpClientFactory? httpClientFactory = null)
    {
        _configStore = configStore;
        _storage = storage;
        _httpClientFactory = httpClientFactory ?? new FallbackHttpClientFactory();
    }

    public async Task<AssistantTestResponse> TestConnectionAsync(CancellationToken ct)
    {
        var settings = _configStore.Resolve();
        if (!settings.Configured)
            throw new InvalidOperationException(settings.HintMessage);

        if (settings.AuthMode == "apikey")
        {
            var payload = new
            {
                model = settings.Model,
                store = false,
                input = "Responda apenas 'Conexão ParanaBIM ativa.'",
                generation_config = new { temperature = 0.0, max_output_tokens = 64 }
            };

            using var doc = await PostInteractionAsync(settings.ApiKey!, payload, ct);
            var replyText = ExtractInteractionsOutputText(doc.RootElement);
            return new AssistantTestResponse(
                Ok: true,
                Message: string.IsNullOrWhiteSpace(replyText) ? "Conexão Interactions API ativa." : replyText,
                Model: settings.Model,
                AuthMode: settings.AuthMode);
        }

        var (client, resolved) = await _configStore.CreateClientAsync(ct);
        using (client)
        {
            var resp = await client.Models.GenerateContentAsync(
                model: resolved.Model,
                contents: "Responda apenas 'Conexão ParanaBIM ativa.'",
                config: new GenerateContentConfig
                {
                    Temperature = 0f,
                    MaxOutputTokens = 64
                },
                cancellationToken: ct);

            var replyText = resp.Text?.Trim();
            return new AssistantTestResponse(
                Ok: true,
                Message: string.IsNullOrWhiteSpace(replyText) ? "Conexão estabelecida com sucesso." : replyText,
                Model: resolved.Model,
                AuthMode: resolved.AuthMode);
        }
    }

    public async Task<AssistantChatResponse> ChatAsync(AssistantChatRequest request, CancellationToken ct)
    {
        if (request.Messages is null || request.Messages.Count == 0)
            throw new ArgumentException("Envie ao menos uma mensagem para o assistente.");

        var settings = _configStore.Resolve();
        if (!settings.Configured)
            throw new InvalidOperationException(settings.HintMessage);

        if (settings.AuthMode == "apikey")
        {
            return await ChatViaInteractionsApiAsync(request, settings, ct);
        }

        return await ChatViaVertexSdkAsync(request, ct);
    }

    private async Task<AssistantChatResponse> ChatViaInteractionsApiAsync(
        AssistantChatRequest request,
        ResolvedGeminiSettings settings,
        CancellationToken ct)
    {
        var inputSteps = BuildInteractionInputSteps(request);
        var toolsPayload = BuildInteractionsToolsPayload();
        var systemPrompt = BuildSystemPrompt(request.BimContext);
        var clientActions = new List<AssistantClientActionDto>();
        string? finalReply = null;

        for (var step = 0; step < MaxToolIterations; step++)
        {
            var body = new
            {
                model = settings.Model,
                store = false,
                system_instruction = systemPrompt,
                tools = toolsPayload,
                generation_config = new { temperature = 0.25, max_output_tokens = 2048 },
                input = inputSteps
            };

            using var doc = await PostInteractionAsync(settings.ApiKey!, body, ct);
            var root = doc.RootElement;

            if (root.TryGetProperty("errors", out var errorsEl) &&
                errorsEl.ValueKind == JsonValueKind.Array &&
                errorsEl.GetArrayLength() > 0)
            {
                var errMsg = errorsEl[0].TryGetProperty("message", out var m) ? m.GetString() : "Erro retornado pela Interactions API.";
                throw new InvalidOperationException(errMsg);
            }

            if (!root.TryGetProperty("steps", out var stepsEl) || stepsEl.ValueKind != JsonValueKind.Array)
            {
                break;
            }

            var pendingToolCalls = new List<(string CallId, string Name, Dictionary<string, object?> Args)>();
            foreach (var returnedStep in stepsEl.EnumerateArray())
            {
                inputSteps.Add(returnedStep.Clone());
                if (returnedStep.TryGetProperty("type", out var tEl) &&
                    string.Equals(tEl.GetString(), "function_call", StringComparison.Ordinal))
                {
                    var callId = returnedStep.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? Guid.NewGuid().ToString("N") : Guid.NewGuid().ToString("N");
                    var name = returnedStep.TryGetProperty("name", out var nEl) ? nEl.GetString() ?? string.Empty : string.Empty;
                    var args = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                    if (returnedStep.TryGetProperty("arguments", out var argsEl) && argsEl.ValueKind == JsonValueKind.Object)
                    {
                        foreach (var prop in argsEl.EnumerateObject())
                        {
                            args[prop.Name] = prop.Value.Clone();
                        }
                    }
                    pendingToolCalls.Add((callId, name, args));
                }
            }

            if (pendingToolCalls.Count == 0)
            {
                finalReply = ExtractInteractionsOutputText(root);
                break;
            }

            foreach (var (callId, name, args) in pendingToolCalls)
            {
                var toolOutput = await ExecuteToolCallAsync(name, args, request.BimContext, clientActions, ct);
                inputSteps.Add(new
                {
                    type = "function_result",
                    name,
                    call_id = callId,
                    result = new[]
                    {
                        new
                        {
                            type = "text",
                            text = JsonSerializer.Serialize(toolOutput, CompactJson)
                        }
                    }
                });
            }
        }

        if (string.IsNullOrWhiteSpace(finalReply))
        {
            finalReply = clientActions.Count > 0
                ? "Ações aplicadas diretamente na cena BIM: " + string.Join("; ", clientActions.Select(a => a.Summary)) + "."
                : "Não foi possível gerar resposta para esta solicitação.";
        }

        return new AssistantChatResponse(
            Reply: finalReply,
            Actions: clientActions,
            ModelUsed: settings.Model,
            AuthMode: settings.AuthMode);
    }

    private async Task<AssistantChatResponse> ChatViaVertexSdkAsync(AssistantChatRequest request, CancellationToken ct)
    {
        var (client, settings) = await _configStore.CreateClientAsync(ct);
        using (client)
        {
            var contents = BuildConversationContents(request);
            var config = new GenerateContentConfig
            {
                SystemInstruction = new Content
                {
                    Parts = [Part.FromText(BuildSystemPrompt(request.BimContext))]
                },
                Tools = BuildTools(),
                Temperature = 0.25f,
                MaxOutputTokens = 2048
            };

            var clientActions = new List<AssistantClientActionDto>();
            string? finalReply = null;

            for (var step = 0; step < MaxToolIterations; step++)
            {
                var response = await client.Models.GenerateContentAsync(
                    model: settings.Model,
                    contents: contents,
                    config: config,
                    cancellationToken: ct);

                var candidateContent = response.Candidates?.FirstOrDefault()?.Content;
                if (candidateContent is not null)
                {
                    contents.Add(candidateContent);
                }

                var calls = response.FunctionCalls;
                if (calls is null || calls.Count == 0)
                {
                    finalReply = response.Text?.Trim();
                    break;
                }

                var toolResultParts = new List<Part>(calls.Count);
                foreach (var call in calls)
                {
                    var name = call.Name ?? string.Empty;
                    var args = NormalizeArgs(call.Args);
                    var toolOutput = await ExecuteToolCallAsync(name, args, request.BimContext, clientActions, ct);

                    toolResultParts.Add(new Part
                    {
                        FunctionResponse = new FunctionResponse
                        {
                            Id = call.Id,
                            Name = name,
                            Response = toolOutput
                        }
                    });
                }

                contents.Add(new Content
                {
                    Role = "user",
                    Parts = toolResultParts
                });
            }

            if (string.IsNullOrWhiteSpace(finalReply))
            {
                finalReply = clientActions.Count > 0
                    ? "Ações aplicadas diretamente na cena BIM: " + string.Join("; ", clientActions.Select(a => a.Summary)) + "."
                    : "Não foi possível gerar resposta para esta solicitação.";
            }

            return new AssistantChatResponse(
                Reply: finalReply,
                Actions: clientActions,
                ModelUsed: settings.Model,
                AuthMode: settings.AuthMode);
        }
    }

    private async Task<Dictionary<string, object>> ExecuteToolCallAsync(
        string name,
        Dictionary<string, object?> args,
        AssistantBimContextDto? bimContext,
        List<AssistantClientActionDto> clientActions,
        CancellationToken ct)
    {
        if (name == "search_bim_elements")
            return await ExecuteSearchBimElementsAsync(args, bimContext, ct);

        if (name == "get_element_properties")
            return await ExecuteGetElementPropertiesAsync(args, ct);

        var clientAction = BuildClientAction(name, args);
        if (clientAction is not null)
        {
            clientActions.Add(clientAction);
            return new Dictionary<string, object>
            {
                ["status"] = "scheduled_on_viewport",
                ["summary"] = clientAction.Summary
            };
        }

        return new Dictionary<string, object>
        {
            ["error"] = $"Ferramenta desconhecida: {name}"
        };
    }

    private async Task<JsonDocument> PostInteractionAsync(string apiKey, object payload, CancellationToken ct)
    {
        using var http = _httpClientFactory.CreateClient();
        using var req = new HttpRequestMessage(HttpMethod.Post, InteractionsEndpoint);
        req.Headers.Add("x-goog-api-key", apiKey);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        var json = JsonSerializer.Serialize(payload, CompactJson);
        req.Content = new StringContent(json, Encoding.UTF8, "application/json");

        using var res = await http.SendAsync(req, ct);
        var respBody = await res.Content.ReadAsStringAsync(ct);

        if (!res.IsSuccessStatusCode)
        {
            var detail = TryExtractApiErrorMessage(respBody) ?? $"HTTP {(int)res.StatusCode}: {respBody}";
            throw new HttpRequestException(detail, null, res.StatusCode);
        }

        return JsonDocument.Parse(respBody);
    }

    private static string? TryExtractApiErrorMessage(string raw)
    {
        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.TryGetProperty("error", out var err) &&
                err.TryGetProperty("message", out var msg))
            {
                return msg.GetString();
            }
        }
        catch
        {
            // Keep raw message if not JSON
        }
        return null;
    }

    private static string? ExtractInteractionsOutputText(JsonElement root)
    {
        if (!root.TryGetProperty("steps", out var stepsEl) || stepsEl.ValueKind != JsonValueKind.Array)
            return null;

        var parts = new List<string>();
        foreach (var step in stepsEl.EnumerateArray())
        {
            if (!step.TryGetProperty("type", out var tEl) ||
                !string.Equals(tEl.GetString(), "model_output", StringComparison.Ordinal))
            {
                continue;
            }
            if (!step.TryGetProperty("content", out var contentEl) || contentEl.ValueKind != JsonValueKind.Array)
                continue;

            foreach (var item in contentEl.EnumerateArray())
            {
                if (item.TryGetProperty("type", out var ctEl) &&
                    string.Equals(ctEl.GetString(), "text", StringComparison.Ordinal) &&
                    item.TryGetProperty("text", out var txtEl))
                {
                    var t = txtEl.GetString();
                    if (!string.IsNullOrWhiteSpace(t)) parts.Add(t.Trim());
                }
            }
        }

        return parts.Count > 0 ? string.Join("\n\n", parts) : null;
    }

    private static List<object> BuildInteractionInputSteps(AssistantChatRequest request)
    {
        var steps = new List<object>(request.Messages.Count);
        var lastIdx = request.Messages.Count - 1;

        for (var i = 0; i < request.Messages.Count; i++)
        {
            var turn = request.Messages[i];
            var isModel = string.Equals(turn.Role, "model", StringComparison.OrdinalIgnoreCase);

            if (isModel)
            {
                steps.Add(new
                {
                    type = "model_output",
                    content = new object[]
                    {
                        new { type = "text", text = turn.Text ?? string.Empty }
                    }
                });
                continue;
            }

            var content = new List<object>
            {
                new { type = "text", text = turn.Text ?? string.Empty }
            };

            if (i == lastIdx && !string.IsNullOrWhiteSpace(request.ScreenshotDataUrl))
            {
                var imageBytes = DecodeScreenshotBase64(request.ScreenshotDataUrl, out var mimeType);
                if (imageBytes is { Length: > 0 })
                {
                    content.Add(new
                    {
                        type = "image",
                        data = Convert.ToBase64String(imageBytes),
                        mime_type = mimeType
                    });
                }
            }

            steps.Add(new
            {
                type = "user_input",
                content
            });
        }

        return steps;
    }

    private static List<object> BuildInteractionsToolsPayload()
    {
        var sdkTools = BuildTools();
        var declarations = sdkTools[0].FunctionDeclarations ?? [];
        var list = new List<object>(declarations.Count);

        foreach (var decl in declarations)
        {
            list.Add(new
            {
                type = "function",
                name = decl.Name,
                description = decl.Description,
                parameters = decl.Parameters is null ? null : SchemaToPlainJson(decl.Parameters)
            });
        }

        return list;
    }

    private static Dictionary<string, object?> SchemaToPlainJson(Schema schema)
    {
        var dict = new Dictionary<string, object?>();
        if (schema.Type is GenAiType t)
        {
            dict["type"] = t.ToString().ToLowerInvariant();
        }
        if (!string.IsNullOrWhiteSpace(schema.Description))
        {
            dict["description"] = schema.Description;
        }
        if (schema.Enum is { Count: > 0 })
        {
            dict["enum"] = schema.Enum;
        }
        if (schema.Properties is { Count: > 0 })
        {
            var props = new Dictionary<string, object?>(schema.Properties.Count);
            foreach (var (k, v) in schema.Properties)
            {
                props[k] = SchemaToPlainJson(v);
            }
            dict["properties"] = props;
        }
        if (schema.Required is { Count: > 0 })
        {
            dict["required"] = schema.Required;
        }
        return dict;
    }

    public async Task<Dictionary<string, object>> ExecuteSearchBimElementsAsync(
        IReadOnlyDictionary<string, object?> args,
        AssistantBimContextDto? bimContext,
        CancellationToken ct)
    {
        var query = GetString(args, "query") ?? string.Empty;
        var sectorFilter = GetString(args, "sectorId");
        var limit = Math.Clamp(GetInt(args, "limit") ?? 15, 1, 30);

        var activeBlockIds = bimContext?.Blocks?.Select(b => b.Id).ToList()
            ?? _storage.ListModels().Select(m => m.Id).ToList();

        var matches = new List<Dictionary<string, object?>>();
        var totalHits = 0;
        var terms = query.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

        foreach (var blockId in activeBlockIds)
        {
            var model = await _storage.GetModelAsync(blockId, ct);
            if (model is null) continue;

            var payload = model.Payload;
            var levelMap = payload.Summary.Levels.ToDictionary(l => l.Id, l => l.Name);
            var psetMap = payload.PropertySets.ToDictionary(p => p.Id);

            foreach (var el in payload.Elements)
            {
                if (!el.HasGeometry) continue;
                if (!string.IsNullOrWhiteSpace(sectorFilter) &&
                    !string.Equals(el.SectorId, sectorFilter, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                if (terms.Length > 0 && !MatchesAllTerms(el, payload.Summary.FileName, levelMap, psetMap, terms))
                    continue;

                totalHits++;
                if (matches.Count < limit)
                {
                    matches.Add(new Dictionary<string, object?>
                    {
                        ["compositeId"] = $"{blockId}:{el.Id}",
                        ["blockFileName"] = payload.Summary.FileName,
                        ["name"] = el.Name,
                        ["category"] = el.Category,
                        ["typeName"] = el.TypeName,
                        ["sectorId"] = el.SectorId,
                        ["level"] = el.LevelId is long lid && levelMap.TryGetValue(lid, out var ln) ? ln : null,
                        ["sourceId"] = el.IfcGuid ?? el.SourceId
                    });
                }
            }
        }

        return new Dictionary<string, object>
        {
            ["query"] = query,
            ["totalMatches"] = totalHits,
            ["returnedCount"] = matches.Count,
            ["matches"] = matches
        };
    }

    public async Task<Dictionary<string, object>> ExecuteGetElementPropertiesAsync(
        IReadOnlyDictionary<string, object?> args,
        CancellationToken ct)
    {
        var compositeId = GetString(args, "compositeId");
        if (string.IsNullOrWhiteSpace(compositeId))
            return new Dictionary<string, object> { ["error"] = "Parâmetro compositeId obrigatório." };

        var parts = compositeId.Split(':');
        if (parts.Length != 2 || !long.TryParse(parts[1], out var elementId))
            return new Dictionary<string, object> { ["error"] = $"compositeId inválido: {compositeId}" };

        var model = await _storage.GetModelAsync(parts[0], ct);
        if (model is null)
            return new Dictionary<string, object> { ["error"] = "Bloco não encontrado." };

        var el = model.Payload.Elements.FirstOrDefault(e => e.Id == elementId);
        if (el is null)
            return new Dictionary<string, object> { ["error"] = "Elemento não encontrado." };

        var psetMap = model.Payload.PropertySets.ToDictionary(p => p.Id);
        var psets = new List<Dictionary<string, object?>>();
        foreach (var pid in el.PropertySetIds)
        {
            if (!psetMap.TryGetValue(pid, out var ps)) continue;
            psets.Add(new Dictionary<string, object?>
            {
                ["name"] = ps.Name,
                ["properties"] = ps.Properties.Take(25).Select(p => new
                {
                    p.Name,
                    p.Value,
                    p.Unit
                }).ToList()
            });
        }

        return new Dictionary<string, object>
        {
            ["compositeId"] = compositeId,
            ["blockFileName"] = model.Payload.Summary.FileName,
            ["name"] = el.Name,
            ["category"] = el.Category ?? "—",
            ["typeName"] = el.TypeName ?? "—",
            ["sectorId"] = el.SectorId,
            ["guid"] = el.IfcGuid ?? el.SourceId ?? "—",
            ["propertySets"] = psets
        };
    }

    public static AssistantClientActionDto? BuildClientAction(string toolName, Dictionary<string, object?> args)
    {
        return toolName switch
        {
            "set_view_mode" => BuildViewModeAction(args),
            "set_camera_preset" => BuildCameraPresetAction(args),
            "control_sector" => BuildSectorAction(args),
            "control_block" => BuildBlockAction(args),
            "set_floor_cut" => BuildFloorCutAction(args),
            "focus_element" => BuildFocusElementAction(args),
            "set_color_mode" => BuildColorModeAction(args),
            "set_explode_layers" => BuildExplodeAction(args),
            "set_performance_mode" => BuildPerformanceAction(args),
            "activate_measurement_tool" => BuildMeasureToolAction(args),
            _ => null
        };
    }

    public static List<Tool> BuildTools()
    {
        var sectorEnum = SectorCatalog.All.Select(s => s.Id).ToList();

        return
        [
            new Tool
            {
                FunctionDeclarations =
                [
                    new FunctionDeclaration
                    {
                        Name = "search_bim_elements",
                        Description = "Busca elementos BIM nos arquivos IFC/NWC carregados pelo nome, tipo, categoria IFC, pavimento ou propriedades (retorna compositeId exato).",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["query"] = new Schema { Type = GenAiType.String, Description = "Termos de busca (ex: 'porta', 'viga', 'mesa', 'telha', 'tubo', 'pilar'). Vazio lista elementos do setor." },
                                ["sectorId"] = new Schema { Type = GenAiType.String, Enum = sectorEnum, Description = "Opcional: filtrar por ID de setor/disciplina." },
                                ["limit"] = new Schema { Type = GenAiType.Integer, Description = "Quantidade máxima (1 a 30)." }
                            },
                            Required = ["query"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "get_element_properties",
                        Description = "Consulta todos os PropertySets (Psets) e metadados BIM detalhados de um elemento pelo compositeId.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["compositeId"] = new Schema { Type = GenAiType.String, Description = "Identificador completo '<blockId>:<elementId>' retornado por search_bim_elements ou da seleção atual." }
                            },
                            Required = ["compositeId"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_view_mode",
                        Description = "Alterna o modo de visualização principal do ParanaBIM.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["mode"] = new Schema { Type = GenAiType.String, Enum = ["3d", "plan-3d", "2d-plan", "2d-section"], Description = "3d=Perspectiva completa, plan-3d=Planta 3D em corte, 2d-plan=Planta Baixa 2D, 2d-section=Corte Frontal 2D." }
                            },
                            Required = ["mode"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_camera_preset",
                        Description = "Ajusta o enquadramento ou ângulo padrão da câmera na cena.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["preset"] = new Schema { Type = GenAiType.String, Enum = ["fit", "iso", "top", "front", "side"], Description = "Direção da vista ou fit para enquadrar tudo." }
                            },
                            Required = ["preset"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "control_sector",
                        Description = "Controla visibilidade, isolamento ou transparência raio-X de setores/disciplinas BIM.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["action"] = new Schema { Type = GenAiType.String, Enum = ["isolate", "show", "hide", "ghost", "highlight_mep", "show_all"], Description = "Ação sobre o setor." },
                                ["sectorId"] = new Schema { Type = GenAiType.String, Enum = sectorEnum, Description = "ID do setor alvo (necessário exceto para show_all e highlight_mep)." }
                            },
                            Required = ["action"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "control_block",
                        Description = "Controla visibilidade, isolamento, raio-X ou foco de um arquivo/bloco federado.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["action"] = new Schema { Type = GenAiType.String, Enum = ["show", "hide", "isolate", "ghost", "focus", "show_all"] },
                                ["fileNameContains"] = new Schema { Type = GenAiType.String, Description = "Trecho do nome do arquivo do bloco (ex: 'EST', 'ELE', 'AR-BL1')." },
                                ["blockId"] = new Schema { Type = GenAiType.String, Description = "ID exato do bloco caso conhecido." }
                            },
                            Required = ["action"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_floor_cut",
                        Description = "Aplica ou limpa corte horizontal por pavimento ou cota de elevação em metros.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["levelName"] = new Schema { Type = GenAiType.String, Description = "Nome aproximado do pavimento (ex: 'TÉRREO', 'PAVIMENTO 2', 'COBERTURA')." },
                                ["heightMeters"] = new Schema { Type = GenAiType.Number, Description = "Cota Z máxima de corte em metros quando informada explicitamente." },
                                ["reset"] = new Schema { Type = GenAiType.Boolean, Description = "Se true, remove todos os cortes." }
                            }
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "focus_element",
                        Description = "Seleciona, dá zoom e opcionalmente mede (cotas azuis na tela) ou oculta um elemento BIM específico.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["compositeId"] = new Schema { Type = GenAiType.String, Description = "ID completo '<blockId>:<elementId>'." },
                                ["measure"] = new Schema { Type = GenAiType.Boolean, Description = "Se true, exibe as cotas 3D (altura, comprimento, espessura, m², m³) direto sobre o elemento." },
                                ["hide"] = new Schema { Type = GenAiType.Boolean, Description = "Se true, oculta esse elemento na vista." }
                            },
                            Required = ["compositeId"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_color_mode",
                        Description = "Altera o esquema de cores dos blocos/setores na tela.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["mode"] = new Schema { Type = GenAiType.String, Enum = ["sector", "block", "original", "technical"] }
                            },
                            Required = ["mode"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_explode_layers",
                        Description = "Separa verticalmente as disciplinas/camadas para inspeção (0 a 12 metros).",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["meters"] = new Schema { Type = GenAiType.Number, Description = "Fator de explosão em metros (0 desfaz)." }
                            },
                            Required = ["meters"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "set_performance_mode",
                        Description = "Ativa ou desativa o Modo Leve (shader rápido sem sombras/arestas pesadas para modelos grandes).",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["lightweight"] = new Schema { Type = GenAiType.Boolean }
                            },
                            Required = ["lightweight"]
                        }
                    },
                    new FunctionDeclaration
                    {
                        Name = "activate_measurement_tool",
                        Description = "Ativa, desativa ou limpa as ferramentas de cálculo/trena na tela.",
                        Parameters = new Schema
                        {
                            Type = GenAiType.Object,
                            Properties = new Dictionary<string, Schema>
                            {
                                ["tool"] = new Schema { Type = GenAiType.String, Enum = ["ruler", "element", "area", "box", "clear", "off"] }
                            },
                            Required = ["tool"]
                        }
                    }
                ]
            }
        ];
    }

    private static List<Content> BuildConversationContents(AssistantChatRequest request)
    {
        var contents = new List<Content>(request.Messages.Count);
        var lastIdx = request.Messages.Count - 1;

        for (var i = 0; i < request.Messages.Count; i++)
        {
            var turn = request.Messages[i];
            var role = string.Equals(turn.Role, "model", StringComparison.OrdinalIgnoreCase) ? "model" : "user";
            var parts = new List<Part> { Part.FromText(turn.Text ?? string.Empty) };

            if (i == lastIdx && role == "user" && !string.IsNullOrWhiteSpace(request.ScreenshotDataUrl))
            {
                var imageBytes = DecodeScreenshotBase64(request.ScreenshotDataUrl, out var mimeType);
                if (imageBytes is { Length: > 0 })
                {
                    parts.Add(Part.FromBytes(imageBytes, mimeType));
                }
            }

            contents.Add(new Content { Role = role, Parts = parts });
        }

        return contents;
    }

    private static string BuildSystemPrompt(AssistantBimContextDto? ctx)
    {
        var sb = new StringBuilder();
        sb.AppendLine("Você é o Assistente BIM Inteligente embarcado no ParanaBIM (sistema .NET de coordenação BIM para arquivos .IFC e .NWC/NWD).");
        sb.AppendLine("Responda sempre em Português do Brasil (pt-BR), de forma clara, técnica, direta e útil para engenheiros, arquitetos e orçamentistas da secretaria.");
        sb.AppendLine("Regras importantes:");
        sb.AppendLine("1. Baseie números, elementos, setores e medidas EXCLUSIVAMENTE nos dados reais do contexto abaixo, nas ferramentas executadas ou na captura de tela enviada.");
        sb.AppendLine("2. Quando o usuário pedir uma ação visual no modelo (ex: isolar elétrica, cortar no térreo, buscar/focar/medir elemento, abrir planta 3D, ativar Modo Leve), CHAME as ferramentas de viewport correspondentes além de explicar o resultado.");
        sb.AppendLine("3. Para encontrar elementos antes de usar focus_element, use search_bim_elements para obter o compositeId exato.");
        sb.AppendLine();

        if (ctx is not null)
        {
            sb.AppendLine("=== ESTADO ATUAL DA CENA BIM ===");
            sb.AppendLine(JsonSerializer.Serialize(ctx, CompactJson));
        }
        else
        {
            sb.AppendLine("Nenhum contexto BIM enviado (nenhum bloco carregado ou cena vazia).");
        }

        return sb.ToString();
    }

    private static readonly Dictionary<string, string[]> BilingualSearchAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["parede"] = ["wall", "alvenaria"],
        ["paredes"] = ["wall", "alvenaria"],
        ["viga"] = ["beam", "viga"],
        ["vigas"] = ["beam", "viga"],
        ["pilar"] = ["column", "pilar"],
        ["pilares"] = ["column", "pilar"],
        ["laje"] = ["slab", "floor", "laje"],
        ["lajes"] = ["slab", "floor", "laje"],
        ["porta"] = ["door", "porta"],
        ["portas"] = ["door", "porta"],
        ["janela"] = ["window", "janela"],
        ["janelas"] = ["window", "janela"],
        ["telhado"] = ["roof", "telha", "cobertura"],
        ["cobertura"] = ["roof", "telha", "cobertura"],
        ["escada"] = ["stair", "escada"],
        ["tubo"] = ["pipe", "tubo", "hidraulica"],
        ["tubulacao"] = ["pipe", "tubo", "hidraulica"],
        ["duto"] = ["duct", "duto", "hvac", "climatizacao"]
    };

    private static bool MatchesAllTerms(
        BimElementDto el,
        string blockFileName,
        Dictionary<long, string> levelMap,
        Dictionary<long, BimPropertySetDto> psetMap,
        string[] terms)
    {
        var levelName = el.LevelId is long lid && levelMap.TryGetValue(lid, out var ln) ? ln : string.Empty;

        foreach (var rawTerm in terms)
        {
            var candidates = BilingualSearchAliases.TryGetValue(rawTerm, out var aliases)
                ? [rawTerm, .. aliases]
                : new[] { rawTerm };

            var matched = false;
            foreach (var term in candidates)
            {
                matched =
                    ContainsIgnoreCase(el.Name, term) ||
                    ContainsIgnoreCase(el.Category, term) ||
                    ContainsIgnoreCase(el.TypeName, term) ||
                    ContainsIgnoreCase(el.SectorId, term) ||
                    ContainsIgnoreCase(blockFileName, term) ||
                    ContainsIgnoreCase(levelName, term) ||
                    ContainsIgnoreCase(el.IfcGuid, term);

                if (!matched && el.PropertySetIds.Count > 0)
                {
                    foreach (var pid in el.PropertySetIds)
                    {
                        if (!psetMap.TryGetValue(pid, out var ps)) continue;
                        if (ContainsIgnoreCase(ps.Name, term) ||
                            ps.Properties.Any(p => ContainsIgnoreCase(p.Name, term) || ContainsIgnoreCase(p.Value, term)))
                        {
                            matched = true;
                            break;
                        }
                    }
                }

                if (matched) break;
            }

            if (!matched) return false;
        }

        return true;
    }

    private static bool ContainsIgnoreCase(string? source, string term) =>
        !string.IsNullOrEmpty(source) && source.Contains(term, StringComparison.OrdinalIgnoreCase);

    private static AssistantClientActionDto BuildViewModeAction(Dictionary<string, object?> args)
    {
        var mode = GetString(args, "mode") ?? "3d";
        return new AssistantClientActionDto("set_view_mode", new() { ["mode"] = mode }, $"Vista: {mode}");
    }

    private static AssistantClientActionDto BuildCameraPresetAction(Dictionary<string, object?> args)
    {
        var preset = GetString(args, "preset") ?? "fit";
        return new AssistantClientActionDto("set_camera_preset", new() { ["preset"] = preset }, $"Câmera: {preset}");
    }

    private static AssistantClientActionDto BuildSectorAction(Dictionary<string, object?> args)
    {
        var action = GetString(args, "action") ?? "show_all";
        var sectorId = GetString(args, "sectorId");
        var label = string.IsNullOrWhiteSpace(sectorId) ? action : $"{action} ({sectorId})";
        return new AssistantClientActionDto("control_sector", new() { ["action"] = action, ["sectorId"] = sectorId }, $"Setor: {label}");
    }

    private static AssistantClientActionDto BuildBlockAction(Dictionary<string, object?> args)
    {
        var action = GetString(args, "action") ?? "show_all";
        var blockId = GetString(args, "blockId");
        var fileContains = GetString(args, "fileNameContains");
        return new AssistantClientActionDto(
            "control_block",
            new() { ["action"] = action, ["blockId"] = blockId, ["fileNameContains"] = fileContains },
            $"Bloco: {action} {(fileContains ?? blockId ?? string.Empty)}".Trim());
    }

    private static AssistantClientActionDto BuildFloorCutAction(Dictionary<string, object?> args)
    {
        var reset = GetBool(args, "reset") ?? false;
        var levelName = GetString(args, "levelName");
        var heightMeters = GetDouble(args, "heightMeters");
        var summary = reset
            ? "Cortes resetados"
            : levelName is not null
                ? $"Corte pavimento: {levelName}"
                : heightMeters is double h
                    ? $"Cota de corte: {h:F2} m"
                    : "Corte horizontal ajustado";
        return new AssistantClientActionDto(
            "set_floor_cut",
            new() { ["reset"] = reset, ["levelName"] = levelName, ["heightMeters"] = heightMeters },
            summary);
    }

    private static AssistantClientActionDto BuildFocusElementAction(Dictionary<string, object?> args)
    {
        var cid = GetString(args, "compositeId") ?? string.Empty;
        var measure = GetBool(args, "measure") ?? false;
        var hide = GetBool(args, "hide") ?? false;
        var summary = hide ? "Elemento ocultado" : measure ? "Foco + Cotas no elemento" : "Elemento selecionado";
        return new AssistantClientActionDto(
            "focus_element",
            new() { ["compositeId"] = cid, ["measure"] = measure, ["hide"] = hide },
            summary);
    }

    private static AssistantClientActionDto BuildColorModeAction(Dictionary<string, object?> args)
    {
        var mode = GetString(args, "mode") ?? "sector";
        return new AssistantClientActionDto("set_color_mode", new() { ["mode"] = mode }, $"Cores: {mode}");
    }

    private static AssistantClientActionDto BuildExplodeAction(Dictionary<string, object?> args)
    {
        var meters = Math.Clamp(GetDouble(args, "meters") ?? 0, 0, 12);
        return new AssistantClientActionDto("set_explode_layers", new() { ["meters"] = meters }, $"Explosão: {meters:F1} m");
    }

    private static AssistantClientActionDto BuildPerformanceAction(Dictionary<string, object?> args)
    {
        var lightweight = GetBool(args, "lightweight") ?? true;
        return new AssistantClientActionDto(
            "set_performance_mode",
            new() { ["lightweight"] = lightweight },
            lightweight ? "Modo Leve ativado" : "Qualidade total ativada");
    }

    private static AssistantClientActionDto BuildMeasureToolAction(Dictionary<string, object?> args)
    {
        var tool = GetString(args, "tool") ?? "ruler";
        return new AssistantClientActionDto("activate_measurement_tool", new() { ["tool"] = tool }, $"Ferramenta: {tool}");
    }

    private static byte[]? DecodeScreenshotBase64(string dataUrl, out string mimeType)
    {
        mimeType = "image/png";
        var raw = dataUrl.Trim();
        var commaIdx = raw.IndexOf(',');
        if (raw.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && commaIdx > 5)
        {
            var header = raw[5..commaIdx];
            var semiIdx = header.IndexOf(';');
            if (semiIdx > 0)
                mimeType = header[..semiIdx];
            raw = raw[(commaIdx + 1)..];
        }

        if (raw.Length > MaxScreenshotBytes * 2)
            return null;

        try
        {
            var bytes = Convert.FromBase64String(raw);
            return bytes.Length <= MaxScreenshotBytes ? bytes : null;
        }
        catch
        {
            return null;
        }
    }

    private static Dictionary<string, object?> NormalizeArgs(Dictionary<string, object>? raw)
    {
        var dict = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        if (raw is null) return dict;
        foreach (var (k, v) in raw)
        {
            dict[k] = v;
        }
        return dict;
    }

    private static string? GetString(IReadOnlyDictionary<string, object?> args, string key)
    {
        if (!args.TryGetValue(key, out var val) || val is null) return null;
        if (val is string s) return s;
        if (val is JsonElement je)
            return je.ValueKind == JsonValueKind.String ? je.GetString() : je.ToString();
        return val.ToString();
    }

    private static bool? GetBool(IReadOnlyDictionary<string, object?> args, string key)
    {
        if (!args.TryGetValue(key, out var val) || val is null) return null;
        if (val is bool b) return b;
        if (val is JsonElement je)
        {
            if (je.ValueKind == JsonValueKind.True) return true;
            if (je.ValueKind == JsonValueKind.False) return false;
            if (je.ValueKind == JsonValueKind.String && bool.TryParse(je.GetString(), out var parsed)) return parsed;
        }
        return bool.TryParse(val.ToString(), out var fb) ? fb : null;
    }

    private static double? GetDouble(IReadOnlyDictionary<string, object?> args, string key)
    {
        if (!args.TryGetValue(key, out var val) || val is null) return null;
        if (val is double d) return d;
        if (val is float f) return f;
        if (val is int i) return i;
        if (val is long l) return l;
        if (val is JsonElement je && je.ValueKind == JsonValueKind.Number && je.TryGetDouble(out var jd)) return jd;
        return double.TryParse(val.ToString(), out var parsed) ? parsed : null;
    }

    private static int? GetInt(IReadOnlyDictionary<string, object?> args, string key)
    {
        if (!args.TryGetValue(key, out var val) || val is null) return null;
        if (val is int i) return i;
        if (val is long l) return (int)l;
        if (val is double d) return (int)Math.Round(d);
        if (val is JsonElement je && je.ValueKind == JsonValueKind.Number && je.TryGetInt32(out var ji)) return ji;
        return int.TryParse(val.ToString(), out var parsed) ? parsed : null;
    }

    private sealed class FallbackHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new()
        {
            Timeout = TimeSpan.FromSeconds(60)
        };
    }
}
