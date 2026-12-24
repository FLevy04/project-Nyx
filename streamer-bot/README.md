# Streamer.bot transport (C#)

Thin HTTP bridge executed inside Streamer.bot. All decisions, lore, and memory live in the NodeJS backend.

## Files
- `HttpSender.cs` — `EventPayload`, `BackendResponse`, and `BackendHttpSender` (POST JSON with optional `X-Backend-Token`).
- `NyxAction.cs` — `NyxAction.ExecuteAsync(...)` forwards one event and publishes flat outputs plus named overlay arguments.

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
   `await NyxAction.ExecuteAsync(sender, payload, (key, value) => CPH.set(key, value));`
   Optional arguments: `replyKey = "nyx.replyText"`, `overlayKey = "nyx.overlayJson"`, `argumentPrefix = "nyx"`, `maxExpressions = 3`. Bind `sender` to `new BackendHttpSender("http://<BACKEND_HOST>:<BACKEND_PORT>", "<token>")` (optional third argument: `TimeSpan? timeout`, default 10s). This URL must match the backend's `HOST`/`PORT` (default `127.0.0.1:8787`); if you change `PORT` or `ADMIN_PORT`, restart the processes and update this C# URL to match.
5. Route the configured reply property to YouTube chat (only when `response.Reply` is non-empty) and the overlay property / named arguments as described below.

## Routing overlay commands

Streamer.bot sub-actions are static and cannot iterate a JSON array. `NyxAction.ExecuteAsync` therefore publishes flat named arguments in addition to the `nyx.overlayJson` blob. All values are strings; `{prefix}` defaults to `nyx`, and `{i}` runs from `0` to `maxExpressions - 1` (default 3):

| Argument | Meaning | Example |
|----------|---------|---------|
| `{prefix}.mode` | Decision mode (`reactive`, `greeting`, `proactive`, `none`) | `reactive` |
| `{prefix}.duplicate` | `"true"` on a retried `eventId` | `false` |
| `{prefix}.typing` | `"true"` when `meta.source == "provider"` or an overlay `typing` command with `active: true` exists | `true` |
| `{prefix}.expressionCount` | Number of `expression` commands emitted, capped at `maxExpressions` | `1` |
| `{prefix}.expression{i}Name` | Expression identifier from `expressions.name` | `cheer` |
| `{prefix}.expression{i}Style` | Opaque style/hotkey identifier from `expressions.visual_style` | `VTS_Happy` |
| `{prefix}.expression{i}Target` | Target from the command | `overlay` |
| `{prefix}.expression{i}DurationMs` | Duration from the command | `2000` |

Only `expression` commands are indexed (`typing` commands are never indexed). Every unused slot `0..maxExpressions-1` is explicitly cleared to `""` so stale values from a previous run cannot trigger the wrong sub-action. Null/empty overlay yields `"[]"`, count `0`, and all slots cleared.

### Recommended Streamer.bot action layout (hybrid approach)

1. `[Sub-action]` VTube Studio: set "typing" expression ON (before the call)
2. `[Sub-action]` C#: Run `NyxAction.ExecuteAsync` (publishes all arguments above)
3. `[Sub-action]` YouTube: send `%nyx.replyText%` (only if not empty)
4. `[Loop/static chain]` if `%nyx.expression0Name% == <name>` -> Run Action `VTS: <name>` (one static sub-action per expression you own; repeat for `expression1Name`, `expression2Name` as needed)
5. `[Sub-action]` Delay `%nyx.expression0DurationMs%` then reset the hotkey/expression
6. `[Sub-action]` VTube Studio: set "typing" OFF

**IMPORTANT typing note:** the backend answers only AFTER the LLM finishes, so the `typing` commands inside `nyx.overlayJson` arrive as a pair in the same response and must NOT be used for timing — they would flash for 0 ms. Toggle typing in the action itself BEFORE and AFTER the HTTP call (steps 1 and 6). If you do that, set `"typingToggle": false` under `overlay` in `src/config/default.json` so the backend stops emitting the redundant pair (`OVERLAY_ENABLED` is unaffected). The default remains `true` for backward compatibility.

`style` is an opaque identifier owned by the streamer: put the real VTube Studio expression file/hotkey name in `expressions.visual_style` so the mapping lives in data, not code, for example:

```sql
INSERT INTO expressions (name, trigger_condition, visual_style, enabled, updated_at)
VALUES ('cheer', 'mode:reactive,keyword:gacha', 'VTS_Happy', 1, strftime('%s','now') * 1000);
```

**C# is not covered by `npm test`; verify it inside Streamer.bot.** No character names, lore, or reply rules are stored here.
