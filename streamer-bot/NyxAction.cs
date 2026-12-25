using System;
using System.Collections.Generic;
using System.Globalization;
using System.Threading.Tasks;
using Newtonsoft.Json;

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
        BackendResponse response;
        try
        {
            response = await sender.SendEventAsync(payload).ConfigureAwait(false);
        }
        catch
        {
            // Streamer.bot arguments persist between runs: never leave stale
            // reply/overlay values behind when the backend fails or times out.
            ClearOutputs(setOutput, replyKey, overlayKey, argumentPrefix, maxExpressions);
            throw;
        }

        setOutput(replyKey, response.Reply ?? string.Empty);
        setOutput(
            overlayKey,
            response.Overlay == null
                ? "[]"
                : JsonConvert.SerializeObject(response.Overlay, Formatting.None));

        string prefix = string.IsNullOrWhiteSpace(argumentPrefix) ? "nyx" : argumentPrefix.Trim();
        int limit = maxExpressions < 0 ? 0 : maxExpressions;

        setOutput(prefix + ".mode", response.Mode ?? string.Empty);
        setOutput(prefix + ".duplicate", response.Duplicate ? "true" : "false");

        bool typingActive = IsProviderSource(response.Meta);
        int count = 0;

        if (response.Overlay != null)
        {
            foreach (Dictionary<string, object> command in response.Overlay)
            {
                if (command == null) continue;

                if (IsTypingActive(command)) typingActive = true;
                if (count >= limit) continue;

                string commandType;
                if (!TryString(command, "type", out commandType) ||
                    !string.Equals(commandType, "expression", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                string slot = prefix + ".expression" + count.ToString();
                setOutput(slot + "Name", GetString(command, "name"));
                setOutput(slot + "Style", GetString(command, "style"));
                setOutput(slot + "Target", GetString(command, "target"));
                setOutput(slot + "DurationMs", GetString(command, "durationMs"));
                count++;
            }
        }

        // Streamer.bot arguments persist between runs: clear every unused slot.
        for (int i = count; i < limit; i++)
        {
            string slot = prefix + ".expression" + i.ToString();
            setOutput(slot + "Name", string.Empty);
            setOutput(slot + "Style", string.Empty);
            setOutput(slot + "Target", string.Empty);
            setOutput(slot + "DurationMs", string.Empty);
        }

        setOutput(prefix + ".expressionCount", count.ToString());
        setOutput(prefix + ".typing", typingActive ? "true" : "false");

        return response;
    }

    /// <summary>
    /// Clears every argument this transport can set. Call this in your own
    /// catch block as a second safety net, or when reusing a C# action.
    /// </summary>
    public static void ClearOutputs(
        Action<string, string> setOutput,
        string replyKey = "nyx.replyText",
        string overlayKey = "nyx.overlayJson",
        string argumentPrefix = "nyx",
        int maxExpressions = 3)
    {
        string prefix = string.IsNullOrWhiteSpace(argumentPrefix) ? "nyx" : argumentPrefix.Trim();
        int limit = maxExpressions < 0 ? 0 : maxExpressions;

        setOutput(replyKey, string.Empty);
        setOutput(overlayKey, "[]");
        setOutput(prefix + ".mode", string.Empty);
        setOutput(prefix + ".duplicate", "false");
        setOutput(prefix + ".typing", "false");
        setOutput(prefix + ".expressionCount", "0");

        for (int i = 0; i < limit; i++)
        {
            string slot = prefix + ".expression" + i.ToString();
            setOutput(slot + "Name", string.Empty);
            setOutput(slot + "Style", string.Empty);
            setOutput(slot + "Target", string.Empty);
            setOutput(slot + "DurationMs", string.Empty);
        }
    }

    private static bool IsProviderSource(Dictionary<string, object> meta)
    {
        if (meta == null) return false;

        object source;
        if (!meta.TryGetValue("source", out source) || source == null) return false;
        return string.Equals(
            Convert.ToString(source, CultureInfo.InvariantCulture),
            "provider",
            StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsTypingActive(Dictionary<string, object> command)
    {
        string type;
        if (!TryString(command, "type", out type) ||
            !string.Equals(type, "typing", StringComparison.OrdinalIgnoreCase)) return false;

        object active;
        if (!command.TryGetValue("active", out active) || active == null) return false;

        if (active is bool) return (bool)active;
        return string.Equals(
            Convert.ToString(active, CultureInfo.InvariantCulture),
            "true",
            StringComparison.OrdinalIgnoreCase);
    }

    private static string GetString(Dictionary<string, object> obj, string property)
    {
        string value;
        return TryString(obj, property, out value) ? value : string.Empty;
    }

    private static bool TryString(Dictionary<string, object> obj, string property, out string value)
    {
        value = string.Empty;
        if (obj == null) return false;

        object element;
        if (!obj.TryGetValue(property, out element) || element == null) return false;

        value = Convert.ToString(element, CultureInfo.InvariantCulture);
        return !string.IsNullOrEmpty(value);
    }
}
