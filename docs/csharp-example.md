# C# Code action example (Streamer.bot)

This is an example wiring guide. `"Astra"` below is an obvious fictional placeholder; no persona name lives in C# or NodeJS source. The C# side is **transport only**: no persona strings, no lore, no decision logic. See `streamer-bot/README.md` for the full named-argument table and routing layout.

## 1. Paste the transport files into ONE C# sub-action

In Streamer.bot, create **one** `Execute C# Code` sub-action and paste **`streamer-bot/NyxChatAction.Combined.cs`** into the code box. That file already contains all three pieces:

- `streamer-bot/HttpSender.cs`
- `streamer-bot/NyxAction.cs`
- `streamer-bot/NyxChatAction.cs` (contains `public class CPHInline` / `Execute()`)

Do not split them into two C# sub-actions. The classes compile together and the wrapper is the only entry point.

Then edit the constants at the top of `NyxChatAction.cs`:

```csharp
private const string BackendUrl = "http://127.0.0.1:8787";
private const string BackendToken = ""; // same value as BACKEND_TOKEN in .env
```

Rebuild the action after changing either value.

## 2. Stable `eventId` (critical)

Duplicate protection and reply-state retries only work when retries carry the **same** `eventId`. The wrapper uses the incoming message id first:

- YouTube: `messageId`
- Twitch: `msgId`
- fallback: `id`

If none exists, `NyxChatAction.cs` hashes `userId|message|publishedAt` deterministically. It never generates a random Guid. Do not replace that fallback with `Guid.NewGuid()`.

## 3. Call site for a chat event

The complete call site lives in `NyxChatAction.cs`; the important part is:

```csharp
var payload = new EventPayload
{
    Type      = "chat",
    Source    = "streamer.bot",
    EventId   = eventId,
    Channel   = channel,
    User      = new EventUser { Id = userId, Name = userName },
    Message   = message,
    Timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
};

var response = NyxAction
    .ExecuteAsync(_sender, payload, (key, value) => CPH.SetArgument(key, value))
    .GetAwaiter()
    .GetResult();
```

`user` must be a nested object (`EventUser`). Do not send `userId`/`userName` at the top level of the payload; the backend uses `body.user`.

The wrapper uses `CPH.TryGetArg(...)` instead of reading `args["..."]` directly, and it uses `CPH.SetArgument`, not `CPH.set`.

## 4. Non-chat events (gacha / patpat / donation)

Reuse the same transport classes in a second action with the appropriate trigger, and change the payload type:

```csharp
var activity = new EventPayload
{
    Type      = "gacha",                  // or "patpat", "donation"
    Source    = "streamer.bot",
    EventId   = stableActivityId,
    User      = new EventUser { Id = userId, Name = userName },
    Summary   = "lost 1000 points",
    Payload   = new Dictionary<string, object> {
        { "outcome", "lost" },
        { "delta", -1000 }
    },
    Timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
};

var activityResponse = await NyxAction
    .ExecuteAsync(sender, activity, (key, value) => CPH.SetArgument(key, value));
```

`Summary` is short and human-readable so it costs fewer tokens and reads clearly in the prompt; `Payload` keeps structured details for grounding. Chat text itself is still captured separately by the chat-event action, so activity never replaces the chat stream.

## 5. Routing after the call

- Toggle the "typing" VTube Studio expression **ON before** the C# sub-action and **OFF after** it. The `typing` commands inside the response arrive together after the LLM finishes, so they are a hint only, not a usable timer (cross-reference `streamer-bot/README.md`; set `overlay.typingToggle: false` in `src/config/default.json` if you toggle in the action).
- Add a separate **YouTube → Send Message** sub-action using `%nyx.replyText%`, guarded by a non-empty check. This is not another C# sub-action.
- Chain one static sub-action per expression you own: `if %nyx.expression0Name% == <name>` -> Run Action `VTS: <name>`, then Delay `%nyx.expression0DurationMs%` and reset the hotkey/expression. `%nyx.expression0Style%` is the opaque identifier you put in `expressions.visual_style`. Repeat for `expression1Name` / `expression2Name` as needed; see `streamer-bot/README.md` for the full argument table and stale-slot clearing rules.
- If the backend fails or times out, `NyxAction` clears `nyx.replyText`, `nyx.overlayJson`, and every expression slot so a previous reply cannot be sent by a later run.

## 6. Sanity test without a stream

With the backend running (`npm start`) and example lore loaded (`docs/lore-example.sql`), post the same `eventId` twice (add `-H "X-Backend-Token: <BACKEND_TOKEN>"` if configured):

```sh
curl -s -X POST http://127.0.0.1:<PORT>/events \
  -H "Content-Type: application/json" \
  -d '{"type":"chat","eventId":"example-stable-id","user":{"id":"u1","name":"viewer"},"message":"Astra, halo!"}'

curl -s -X POST http://127.0.0.1:<PORT>/events \
  -H "Content-Type: application/json" \
  -d '{"type":"chat","eventId":"example-stable-id","user":{"id":"u1","name":"viewer"},"message":"Astra, halo!"}'
```

Expected: first call returns `duplicate: false` (with `mode: "reactive"` and a clean `reply` if Groq credentials are set); second call returns `duplicate: true` and `mode: "none"` with `meta.skipped: "already_replied"`. If a provider error occurred on the first call, retrying the same `eventId` re-evaluates instead of returning `already_replied`.

**C# is not covered by `npm test`; verify the action inside Streamer.bot.**
