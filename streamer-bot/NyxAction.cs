#nullable enable
using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;

/// <summary>
/// Thin Streamer.bot action: forwards one event to the backend and publishes
/// flat outputs plus named overlay arguments. Configure the actual YouTube /
/// OBS / VTube Studio routing in Streamer.bot; no business logic belongs here.
/// </summary>
public static class NyxAction
{
    public static async Task<BackendResponse> ExecuteAsync(
        BackendHttpSender sender,
        EventPayload payload,
        Action<string, string> setOutput,
        string replyKey = "nyx.replyText",
        string overlayKey = "nyx.overlayJson",
        string argumentPrefix = "nyx",
        int maxExpressions = 3)
    {
        BackendResponse response = await sender.SendEventAsync(payload).ConfigureAwait(false);

        setOutput(replyKey, response.Reply ?? string.Empty);
        setOutput(
            overlayKey,
            response.Overlay is null ? "[]" : JsonSerializer.Serialize(response.Overlay));

        string prefix = string.IsNullOrWhiteSpace(argumentPrefix) ? "nyx" : argumentPrefix.Trim();
        int limit = maxExpressions < 0 ? 0 : maxExpressions;

        setOutput(prefix + ".mode", response.Mode ?? string.Empty);
        setOutput(prefix + ".duplicate", response.Duplicate ? "true" : "false");

        bool typingActive = IsProviderSource(response.Meta);
        int count = 0;

        if (response.Overlay is not null)
        {
            foreach (JsonElement command in response.Overlay)
            {
                if (command.ValueKind != JsonValueKind.Object) continue;

                if (IsTypingActive(command)) typingActive = true;
                if (count >= limit) continue;

                if (!TryString(command, "type", out string commandType) ||
                    !string.Equals(commandType, "expression", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                string slot = prefix + ".expression" + count.ToString() + ".";
                setOutput(slot + "Name", TryString(command, "name", out string name) ? name : string.Empty);
                setOutput(slot + "Style", TryString(command, "style", out string style) ? style : string.Empty);
                setOutput(slot + "Target", TryString(command, "target", out string target) ? target : string.Empty);
                setOutput(slot + "DurationMs", TryString(command, "durationMs", out string duration) ? duration : string.Empty);
                count++;
            }
        }

        // Streamer.bot arguments persist between runs: clear every unused slot.
        for (int i = count; i < limit; i++)
        {
            string slot = prefix + ".expression" + i.ToString() + ".";
            setOutput(slot + "Name", string.Empty);
            setOutput(slot + "Style", string.Empty);
            setOutput(slot + "Target", string.Empty);
            setOutput(slot + "DurationMs", string.Empty);
        }

        setOutput(prefix + ".expressionCount", count.ToString());
        setOutput(prefix + ".typing", typingActive ? "true" : "false");

        return response;
    }

    private static bool IsProviderSource(Dictionary<string, JsonElement>? meta)
    {
        if (meta is null || !meta.TryGetValue("source", out JsonElement source)) return false;
        return source.ValueKind == JsonValueKind.String &&
               string.Equals(source.GetString(), "provider", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsTypingActive(JsonElement command)
    {
        if (!TryString(command, "type", out string type) ||
            !string.Equals(type, "typing", StringComparison.OrdinalIgnoreCase)) return false;
        return command.TryGetProperty("active", out JsonElement active) &&
               active.ValueKind == JsonValueKind.True;
    }

    private static bool TryString(JsonElement obj, string property, out string value)
    {
        value = string.Empty;
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(property, out JsonElement element)) return false;
        if (element.ValueKind == JsonValueKind.String)
        {
            value = element.GetString() ?? string.Empty;
            return true;
        }
        if (element.ValueKind == JsonValueKind.Number)
        {
            value = element.GetRawText();
            return true;
        }
        return false;
    }
}
