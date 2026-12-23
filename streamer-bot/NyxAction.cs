#nullable enable
using System;
using System.Text.Json;
using System.Threading.Tasks;

/// <summary>
/// Thin Streamer.bot action: forwards one event to the backend and publishes
/// routing outputs. Configure the actual YouTube / OBS / VTube Studio routing
/// in Streamer.bot; no business logic belongs in this file.
/// </summary>
public static class NyxAction
{
    public static async Task<BackendResponse> ExecuteAsync(
        BackendHttpSender sender,
        EventPayload payload,
        Action<string, string> setOutput,
        string replyKey = "nyx.replyText",
        string overlayKey = "nyx.overlayJson")
    {
        BackendResponse response = await sender.SendEventAsync(payload).ConfigureAwait(false);

        setOutput(replyKey, response.Reply ?? string.Empty);
        setOutput(
            overlayKey,
            response.Overlay is null ? "[]" : JsonSerializer.Serialize(response.Overlay));

        return response;
    }
}
