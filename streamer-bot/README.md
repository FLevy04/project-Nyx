# Streamer.bot transport (C#)

Thin HTTP bridge executed inside Streamer.bot. All decisions, lore, and memory live in the NodeJS backend.

## Files
- `HttpSender.cs` — `EventPayload`, `BackendResponse`, and `BackendHttpSender` (POST JSON with optional `X-Backend-Token`).
- `NyxAction.cs` — `NyxAction.ExecuteAsync(...)` forwards one event and publishes two outputs.

## HTTP contract

`POST {BACKEND_URL}/events`

```json
{
  "type": "chat",
  "eventId": "optional-id",
  "channel": "optional-channel",
  "source": "streamer.bot",
  "user": { "id": "viewer-id", "name": "viewer-name" },
  "message": "hello",
  "timestamp": 1766448000000,
  "meta": {}
}
```

Response (`mode: "reactive"` carries a clean `reply` when a trigger fires; `duplicate` is `true` on a retried `eventId`, and `meta.skipped` can be `already_replied`, `cooldown`, `in_flight`, or `empty_reply`):

```json
{
  "ok": true,
  "eventId": "optional-id",
  "duplicate": false,
  "mode": "reactive",
  "reply": "One short sentence.",
  "overlay": [],
  "meta": { "source": "provider", "loreChunks": 1 }
}
```

Error responses use `{ "ok": false, "error": { "code": "...", "message": "..." } }` with codes `unauthorized` (401), `provider_rate_limited` (429), `provider_error` (502), `database_busy` / `provider_unavailable` (503), plus 400/404/413.

**Timeout rule:** C# transport timeout must be greater than the backend provider timeout (`REACTIVE_TIMEOUT_MS`, default 4s). `BackendHttpSender` defaults to 10s; pass a custom `TimeSpan` if you raise the backend timeout.

`GET {BACKEND_URL}/health` returns status and supported modes/event types.

## Setup in Streamer.bot
1. Start the NodeJS backend (`npm start`) and note its host/port and `BACKEND_TOKEN` (if set).
2. Create custom properties to hold outputs: `nyx.replyText` and `nyx.overlayJson`.
3. In a C# Code action, paste `HttpSender.cs` and `NyxAction.cs` into the same action (types are declared at top level for C# script compatibility; if your Streamer.bot version uses `import` directives instead of `using`, replace them accordingly).
4. Build an `EventPayload` from the trigger arguments and call:
   `await NyxAction.ExecuteAsync(sender, payload, (key, value) => CPH.set(key, value), "nyx.replyText", "nyx.overlayJson");`
   The last two arguments are optional and default to `nyx.replyText` / `nyx.overlayJson`. Bind `sender` to `new BackendHttpSender("http://127.0.0.1:8787", "<token>")` (optional third argument: `TimeSpan? timeout`, default 10s).
5. Route the configured reply property to YouTube chat (only when `response.Reply` is non-empty) and the overlay property to OBS / VTube Studio using normal Streamer.bot sub-actions. `nyx.overlayJson` contains procedural `typing` (active true/false) and `expression` commands (empty array when overlay is disabled or no reply was produced).

No character names, lore, or reply rules are stored here.
