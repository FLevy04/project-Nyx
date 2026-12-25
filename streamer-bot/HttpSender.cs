using System;
using System.Collections.Generic;
using System.Net.Http;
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
