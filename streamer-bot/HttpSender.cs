#nullable enable
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

/// <summary>Generic event envelope sent from Streamer.bot to the NodeJS backend.</summary>
public sealed class EventPayload
{
    public string Type { get; set; } = "chat";
    public string? EventId { get; set; }
    public string? Channel { get; set; }
    public string? Source { get; set; }
    public string UserId { get; set; } = "anonymous";
    public string UserName { get; set; } = "anonymous";
    public string? Message { get; set; }
    public long? Timestamp { get; set; }
    public Dictionary<string, object>? Meta { get; set; }
    public Dictionary<string, object>? Payload { get; set; }
}

/// <summary>Generic decision envelope returned by the backend.</summary>
public sealed class BackendResponse
{
    public bool Ok { get; set; }
    public bool Duplicate { get; set; }
    public string? EventId { get; set; }
    public string? Mode { get; set; }
    public string? Reply { get; set; }
    public List<JsonElement>? Overlay { get; set; }
    public Dictionary<string, JsonElement>? Meta { get; set; }
    public JsonElement? Error { get; set; }
}

/// <summary>HTTP transport only. No persona, context, or decision logic.</summary>
public sealed class BackendHttpSender : IDisposable
{
    private static readonly JsonSerializerOptions RequestOptions = new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private static readonly JsonSerializerOptions ResponseOptions = new JsonSerializerOptions
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly HttpClient _client;
    private readonly string _endpoint;
    private readonly string? _token;

    /// <param name="timeout">Transport timeout; default 10s stays above the backend provider timeout (4s).</param>
    public BackendHttpSender(
        string baseUrl,
        string? token = null,
        TimeSpan? timeout = null,
        HttpClient? client = null)
    {
        _endpoint = new Uri(new Uri(baseUrl.TrimEnd('/') + "/"), "events").ToString();
        _token = token;
        _client = client ?? new HttpClient { Timeout = timeout ?? TimeSpan.FromSeconds(10) };
    }

    public async Task<BackendResponse> SendEventAsync(
        EventPayload payload,
        CancellationToken cancellationToken = default)
    {
        string json = JsonSerializer.Serialize(payload, RequestOptions);
        using var request = new HttpRequestMessage(HttpMethod.Post, _endpoint)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };

        if (!string.IsNullOrEmpty(_token))
        {
            request.Headers.TryAddWithoutValidation("X-Backend-Token", _token);
        }

        using HttpResponseMessage response = await _client
            .SendAsync(request, cancellationToken)
            .ConfigureAwait(false);
        string body = await response.Content
            .ReadAsStringAsync(cancellationToken)
            .ConfigureAwait(false);

        BackendResponse? result = JsonSerializer.Deserialize<BackendResponse>(body, ResponseOptions);
        if (result is null)
        {
            throw new InvalidOperationException("Empty backend response");
        }
        if (!response.IsSuccessStatusCode || !result.Ok)
        {
            throw new InvalidOperationException($"Backend error ({(int)response.StatusCode}): {body}");
        }

        return result;
    }

    public void Dispose()
    {
        _client.Dispose();
    }
}
