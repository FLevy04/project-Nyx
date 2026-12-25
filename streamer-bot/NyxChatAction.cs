using System;
using System.Security.Cryptography;
using System.Text;

/// <summary>
/// Streamer.bot entry point for a chat event. Paste this file, HttpSender.cs,
/// and NyxAction.cs into ONE "Execute C# Code" sub-action. Adjust BackendUrl
/// and BackendToken to match your .env file, then rebuild the action.
/// </summary>
public class CPHInline
{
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
