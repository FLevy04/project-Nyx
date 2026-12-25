# C# Code action example (Streamer.bot)

This is an example wiring guide. `"Astra"` below is an obvious fictional placeholder; no persona name lives in C# or NodeJS source. The C# side is **transport only**: no persona strings, no lore, no decision logic. See `streamer-bot/README.md` for the full named-argument table and routing layout.

## 1. Paste the transport files

In Streamer.bot, create a C# Code action and paste `streamer-bot/HttpSender.cs` and `streamer-bot/NyxAction.cs` **into the same action** (types are top-level for C# script compatibility; if your version uses `import` directives instead of `using`, replace them accordingly).

## 2. Stable `eventId` (critical)

Duplicate protection and reply-state retries only work when retries carry the **same** `eventId`. Use the incoming YouTube chat message id; do **not** generate a random `Guid` per attempt. The exact argument key depends on your Streamer.bot version - inspect the trigger's arguments in the UI and adjust the key list below.

```csharp
string EventIdFromArgs(IDictionary<string, object> args)
{
    foreach (var key in new[] { "messageId", "msgId", "id" })
        if (args.TryGetValue(key, out var v) && v != null && !string.IsNullOrWhiteSpace(v.ToString()))
            return v.ToString();

    // Fallback: stable-enough deterministic id (NOT a random Guid).
    var basis = $"{args["user"]}|{args["message"]}|{args["messageTimestamp"]}";
    using var sha = System.Security.Cryptography.SHA256.Create();
    return "fb-" + Convert.ToHexString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(basis)));
}
```

## 3. Call site for a chat event

```csharp
// inside the Code action, after the files are pasted
var sender = new BackendHttpSender("http://<BACKEND_HOST>:<BACKEND_PORT>", "<BACKEND_TOKEN>");
var payload = new EventPayload
{
    Type      = "chat",
    Source    = "streamer.bot",
    EventId   = EventIdFromArgs(args),
    UserId    = <viewer id>,
    UserName  = <viewer name>,
    Message   = <message>,
    Timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
    Channel   = <channel>
};
var response = await NyxAction.ExecuteAsync(sender, payload, (k, v) => CPH.SetArgument(k, v));
```

Replace `<BACKEND_HOST>`, `<BACKEND_PORT>`, and `<BACKEND_TOKEN>` with your `.env` values (`HOST`, `PORT`, `BACKEND_TOKEN`). Adjust `CPH.SetArgument` if your Streamer.bot version exposes a different argument setter.

## 4. Non-chat events (gacha / patpat / donation)

Send the same envelope with a different `Type`, an optional short `Summary`, and/or a `Payload` object:

```csharp
var activity = new EventPayload
{
    Type      = "gacha",                  // or "patpat", "donation"
    Source    = "streamer.bot",
    EventId   = <stable activity id>,
    UserId    = <viewer id>,
    UserName  = <viewer name>,
    Summary   = "lost 1000 points",
    Payload   = new Dictionary<string, object> { { "outcome", "lost" }, { "delta", -1000 } },
    Timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
};
var activityResponse = await NyxAction.ExecuteAsync(sender, activity, (k, v) => CPH.SetArgument(k, v));
```

`Summary` is short and human-readable so it costs fewer tokens and reads clearly in the prompt; `Payload` keeps structured details for grounding. Chat text itself is still captured separately by the chat-event action, so activity never replaces the chat stream.

## 5. Routing after the call

- Toggle the "typing" VTube Studio expression **ON before** the HTTP call and **OFF after** it. The `typing` commands inside the response arrive together after the LLM finishes, so they are a hint only, not a usable timer (cross-reference `streamer-bot/README.md`; set `overlay.typingToggle: false` in `src/config/default.json` if you toggle in the action).
- Send `%nyx.replyText%` to YouTube chat **only when non-empty** (and check `%nyx.duplicate%` if you want to ignore retries).
- Chain one static sub-action per expression you own: `if %nyx.expression0Name% == <name>` -> Run Action `VTS: <name>`, then Delay `%nyx.expression0DurationMs%` and reset the hotkey/expression. `%nyx.expression0Style%` is the opaque identifier you put in `expressions.visual_style`. Repeat for `expression1Name` / `expression2Name` as needed; see `streamer-bot/README.md` for the full argument table and stale-slot clearing rules.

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
