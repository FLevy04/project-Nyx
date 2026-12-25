// Nyx — combined Streamer.bot C# action (chat).
// Paste this ENTIRE file into ONE "Execute C# Code" sub-action.
// Do not split HttpSender/NyxAction/NyxChatAction into separate C# sub-actions.
// Edit BackendUrl and BackendToken below, then rebuild the action.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;

/// <summary>Viewer identity nested under the event's "user" key.</summary>
public sealed class EventUser
{
    public string Id { get; set; } = "anonymous";
    public string Name { get; set; } = "anonymous";
}

/// <summary>Generic event envelope sent from Streamer.bot to the NodeJS backend.</summary>
public sealed class EventPayload
{
    public string Type { get; set; } = "chat";
    public string EventId { get; set; }
    public string Channel { get; set; }
    public string Source { get; set; }
    public EventUser User { get; set; } = new EventUser();
    public string Message { get; set; }
    public string Summary { get; set; }
    public long? Timestamp { get; set; }
    public Dictionary<string, object> Meta { get; set; }
    public Dictionary<string, object> Payload { get; set; }
}

/// <summary>Generic decision envelope returned by the backend.</summary>
public sealed class BackendResponse
{
    public bool Ok { get; set; }
    public bool Duplicate { get; set; }
    public string EventId { get; set; }
    public string Mode { get; set; }
    public string Reply { get; set; }
    public List<Dictionary<string, object>> Overlay { get; set; }
    public Dictionary<string, object> Meta { get; set; }
    public object Error { get; set; }
}

/// <summary>HTTP transport only. No persona, context, or decision logic.</summary>
public sealed class BackendHttpSender : IDisposable
{
    private static readonly JsonSerializerSettings RequestSettings = new JsonSerializerSettings
    {
        ContractResolver = new CamelCasePropertyNamesContractResolver(),
        NullValueHandling = NullValueHandling.Ignore
    };

    private readonly HttpClient _client;
    private readonly string _endpoint;
    private readonly string _token;

    /// <param name="timeout">Transport timeout; default 10s stays above the backend provider timeout (4s).</param>
    public BackendHttpSender(
        string baseUrl,
        string token = null,
        TimeSpan? timeout = null,
        HttpClient client = null)
    {
        _endpoint = new Uri(new Uri(baseUrl.TrimEnd('/') + "/"), "events").ToString();
        _token = token;
        _client = client ?? new HttpClient { Timeout = timeout ?? TimeSpan.FromSeconds(10) };
    }

    public async Task<BackendResponse> SendEventAsync(
        EventPayload payload,
        CancellationToken cancellationToken = default(CancellationToken))
    {
        string json = JsonConvert.SerializeObject(payload, RequestSettings);

        using (var request = new HttpRequestMessage(HttpMethod.Post, _endpoint))
        {
            request.Content = new StringContent(json, Encoding.UTF8, "application/json");

            if (!string.IsNullOrEmpty(_token))
            {
                request.Headers.TryAddWithoutValidation("X-Backend-Token", _token);
            }

            using (HttpResponseMessage response = await _client
                .SendAsync(request, cancellationToken)
                .ConfigureAwait(false))
            {
                string body = await response.Content
                    .ReadAsStringAsync()
                    .ConfigureAwait(false);

                BackendResponse result = null;
                try
                {
                    result = JsonConvert.DeserializeObject<BackendResponse>(body);
                }
                catch (JsonException)
                {
                    // Fall through to the status/body error below.
                }

                if (!response.IsSuccessStatusCode || result == null || !result.Ok)
                {
                    throw new InvalidOperationException(
                        "Backend error (" + (int)response.StatusCode + "): " + body);
                }

                return result;
            }
        }
    }

    public void Dispose()
    {
        _client.Dispose();
    }
}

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

/// <summary>
/// Streamer.bot entry point for a chat event. This file is the only C# file
/// Streamer.bot executes; the transport classes above are helpers compiled with it.
/// </summary>
public class CPHInline
{
    // EDIT THESE TWO VALUES.
    private const string BackendUrl = "http://127.0.0.1:8787";
    private const string BackendToken = "";

    private static BackendHttpSender _sender;

    public void Init()
    {
        try
        {
            _sender = CreateSender();
        }
        catch (Exception ex)
        {
            CPH.LogError("Nyx: failed to initialize backend sender: " + ex.Message);
        }
    }

    public void Dispose()
    {
        if (_sender != null)
        {
            _sender.Dispose();
            _sender = null;
        }
    }

    public bool Execute()
    {
        try
        {
            if (_sender == null)
            {
                _sender = CreateSender();
            }

            string message;
            if (!CPH.TryGetArg("message", out message) ||
                string.IsNullOrWhiteSpace(message))
            {
                return true;
            }

            string userName = GetArg("user", "userName") ?? "anonymous";
            string userId = GetArg("userId", "user") ?? userName;
            string channel = GetArg("broadcaster", "channel") ?? string.Empty;
            string eventId = GetArg("messageId", "msgId", "id");

            if (string.IsNullOrWhiteSpace(eventId))
            {
                // Stable fallback, never a random Guid: retries must reuse eventId.
                eventId = "fb-" + Sha256(
                    userId + "|" + message + "|" +
                    (GetArg("publishedAt", "messageTimestamp", "timestamp") ?? string.Empty));
            }

            var payload = new EventPayload
            {
                Type = "chat",
                Source = "streamer.bot",
                EventId = eventId,
                Channel = channel,
                User = new EventUser
                {
                    Id = userId,
                    Name = userName
                },
                Message = message,
                Timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };

            var response = NyxAction
                .ExecuteAsync(_sender, payload, (key, value) => CPH.SetArgument(key, value))
                .GetAwaiter()
                .GetResult();

            if (!string.IsNullOrWhiteSpace(response.Reply))
            {
                CPH.LogInfo("Nyx reply: " + response.Reply);
            }

            return true;
        }
        catch (Exception ex)
        {
            NyxAction.ClearOutputs((key, value) => CPH.SetArgument(key, value));
            CPH.LogError("Nyx backend error: " + ex.Message);
            return false;
        }
    }

    private static BackendHttpSender CreateSender()
    {
        return new BackendHttpSender(
            BackendUrl,
            BackendToken,
            TimeSpan.FromSeconds(10));
    }

    private string GetArg(params string[] names)
    {
        foreach (var name in names)
        {
            string value;
            if (CPH.TryGetArg(name, out value) && !string.IsNullOrWhiteSpace(value))
            {
                return value;
            }
        }
        return null;
    }

    private static string Sha256(string text)
    {
        using (SHA256 sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(text ?? string.Empty));
            return BitConverter.ToString(hash).Replace("-", string.Empty);
        }
    }
}
