using System;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;

public class CPHInline
{
    public bool Execute()
    {
        string currentGame = ReadGlobal("nyx_current_game");
        string streamTitle = ReadGlobal("nyx_stream_title");

        var json = new StringBuilder();
        json.Append("{");
        if (currentGame.Length > 0) json.Append("\"currentGame\":").Append(NyxClient.JsonString(currentGame));
        if (streamTitle.Length > 0)
        {
            if (json.Length > 1) json.Append(",");
            json.Append("\"streamTitle\":").Append(NyxClient.JsonString(streamTitle));
        }
        json.Append("}");

        NyxResult result = Post("/api/autochat", json.ToString());
        if (!result.Ok) return false;

        CPH.SendYouTubeMessage(result.Body);
        return true;
    }

    private string ReadGlobal(string name)
    {
        try
        {
            string value = CPH.GetGlobalVar<string>(name, true);
            return string.IsNullOrWhiteSpace(value) ? string.Empty : value.Trim();
        }
        catch (Exception ex)
        {
            CPH.LogWarn("[Nyx] Could not read global variable '" + name + "': " + ex.Message);
            return string.Empty;
        }
    }

    private void LogError(string message)
    {
        CPH.LogError(message);
    }

    private NyxResult Post(string path, string json)
    {
        return NyxClient.PostJson(path, json, ReadGlobal, LogError);
    }
}

public sealed class NyxResult
{
    public bool Ok { get; private set; }
    public int StatusCode { get; private set; }
    public string Body { get; private set; }
    public string Error { get; private set; }

    public static NyxResult Success(int statusCode, string body)
    {
        return new NyxResult
        {
            Ok = true,
            StatusCode = statusCode,
            Body = body,
            Error = null
        };
    }

    public static NyxResult Failure(int statusCode, string body, string error)
    {
        return new NyxResult
        {
            Ok = false,
            StatusCode = statusCode,
            Body = body,
            Error = error
        };
    }
}

public static class NyxClient
{
    // Streamer.bot actions run synchronously (Execute returns bool), so the
    // shared client uses blocking waits over one static HttpClient instance.
    // Keep this larger than Nyx REQUEST_DEADLINE_MS (default 11000 ms).
    private const int RequestTimeoutSeconds = 15;
    private static readonly HttpClient Http = CreateHttpClient();

    private static HttpClient CreateHttpClient()
    {
        var client = new HttpClient();
        client.Timeout = TimeSpan.FromSeconds(RequestTimeoutSeconds);
        return client;
    }

    public static string JsonString(string value)
    {
        if (value == null) return "null";
        var builder = new StringBuilder();
        builder.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '"': builder.Append("\\\""); break;
                case '\\': builder.Append("\\\\"); break;
                case '\b': builder.Append("\\b"); break;
                case '\f': builder.Append("\\f"); break;
                case '\n': builder.Append("\\n"); break;
                case '\r': builder.Append("\\r"); break;
                case '\t': builder.Append("\\t"); break;
                default:
                    if (c < 0x20)
                    {
                        builder.Append("\\u");
                        builder.Append(((int)c).ToString("x4"));
                    }
                    else
                    {
                        builder.Append(c);
                    }
                    break;
            }
        }
        builder.Append('"');
        return builder.ToString();
    }

    public static NyxResult PostJson(
        string path,
        string jsonBody,
        Func<string, string> readGlobal,
        Action<string> logError)
    {
        if (readGlobal == null) throw new ArgumentNullException("readGlobal");
        if (logError == null) logError = delegate(string message) { };

        string baseUrl = (readGlobal("nyx_api_base_url") ?? string.Empty).Trim().TrimEnd('/');
        string token = (readGlobal("nyx_api_token") ?? string.Empty).Trim();

        if (!IsValidBaseUrl(baseUrl))
        {
            string message = "[Nyx] Global variable 'nyx_api_base_url' must be an absolute http or https URL.";
            logError(message);
            return NyxResult.Failure(0, null, message);
        }
        if (string.IsNullOrEmpty(token))
        {
            string message = "[Nyx] Global variable 'nyx_api_token' is empty.";
            logError(message);
            return NyxResult.Failure(0, null, message);
        }
        if (string.IsNullOrEmpty(path) || !path.StartsWith("/"))
        {
            string message = "[Nyx] Request path must start with '/'.";
            logError(message);
            return NyxResult.Failure(0, null, message);
        }

        try
        {
            using (var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + path))
            {
                request.Headers.TryAddWithoutValidation("x-api-key", token);
                request.Content = new StringContent(jsonBody ?? "{}", Encoding.UTF8, "application/json");

                using (HttpResponseMessage response = Http.SendAsync(request).GetAwaiter().GetResult())
                {
                    string body = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                    int status = (int)response.StatusCode;

                    if (!response.IsSuccessStatusCode)
                    {
                        string error = "[Nyx] POST " + path + " failed with HTTP " + status + ": " + Truncate(body, 1000);
                        logError(error);
                        return NyxResult.Failure(status, body, error);
                    }

                    string reply = (body ?? string.Empty).Trim();
                    if (reply.Length == 0)
                    {
                        string error = "[Nyx] POST " + path + " returned an empty response body.";
                        logError(error);
                        return NyxResult.Failure(status, body, error);
                    }

                    return NyxResult.Success(status, reply);
                }
            }
        }
        catch (TaskCanceledException ex)
        {
            string error = "[Nyx] POST " + path + " timed out after " + RequestTimeoutSeconds + "s: " + ex.Message;
            logError(error);
            return NyxResult.Failure(0, null, error);
        }
        catch (Exception ex)
        {
            string error = "[Nyx] POST " + path + " failed: " + ex.GetType().Name + ": " + ex.Message;
            logError(error);
            return NyxResult.Failure(0, null, error);
        }
    }

    private static bool IsValidBaseUrl(string value)
    {
        Uri uri;
        if (string.IsNullOrWhiteSpace(value) || !Uri.TryCreate(value, UriKind.Absolute, out uri))
        {
            return false;
        }
        return uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps;
    }

    private static string Truncate(string value, int maxLength)
    {
        if (string.IsNullOrEmpty(value) || value.Length <= maxLength) return value ?? string.Empty;
        return value.Substring(0, maxLength) + "...";
    }
}
