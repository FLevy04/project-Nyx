# Nyx Streamer.bot C# Actions

This folder contains example Streamer.bot C# actions that call the Nyx backend from **YouTube live chat**. The actions send replies with `CPH.SendYouTubeMessage` (not the Twitch-only `CPH.SendMessage`). They contain transport code only: no persona, lore, RAG, content rules, character names, tokens, or server addresses are hard-coded. All character behavior comes from the Nyx database, and all deployment values come from Streamer.bot global variables.

> In Streamer.bot, connect your **YouTube Broadcaster** account under **Platforms → YouTube → Accounts**. This is required for YouTube chat and events. A YouTube **Bot Account** is optional; when the bot account is not connected, `SendYouTubeMessage` falls back to the broadcaster account by default.

## Files

| File | Purpose |
|---|---|
| `NyxClient.cs` | Shared C# helper for reading Streamer.bot globals, building JSON, reusing one `HttpClient`, calling Nyx, logging failures, and rejecting empty replies. |
| `ChatAction.cs` | YouTube chat message action. Detects configured trigger names with case-insensitive word-boundary matching, ignores the bot's own messages, and calls `POST /api/chat`. |
| `StreamStartAction.cs` | YouTube broadcast start action. Saves the broadcast ID, extracts the stream title and optional game, updates the stream globals, and calls `POST /api/stream`. |
| `GreetingAction.cs` | YouTube First Words action. Calls `POST /api/greetings` for the new viewer. |
| `AutoChatAction.cs` | Timed reminder action. Calls `POST /api/autochat` and sends the returned text to YouTube chat. |

Streamer.bot compiles each C# action independently, so every action file in this folder is self-contained and already includes the helper classes from `NyxClient.cs`. If you edit the helper, update `NyxClient.cs` and copy the same helper block into every action file. The helper uses a static `HttpClient` with a 15-second timeout by default and performs synchronous HTTP calls because Streamer.bot requires `public bool Execute()`. Calls to `CPH` stay inside `CPHInline`; the helper receives global-reading and logging callbacks from it.

There is no hard-coded welcome message. Every message sent to chat is the non-empty text returned by Nyx.

## Global variables to create

Create these as **persistent global variables** in Streamer.bot (Global Variables window). The actions read them at runtime and never contain their values in C# source.

| Global variable | Type | Value |
|---|---|---|
| `nyx_api_base_url` | String | Nyx backend URL reachable from the Streamer.bot machine, for example `http://<server-ip>:8787`. Do not include a trailing slash; the client also trims trailing slashes. |
| `nyx_api_token` | String | The value of `API_KEY` from Nyx `.env` (not `ADMIN_TOKEN`). |
| `nyx_trigger_names` | String | Comma-separated trigger names, for example `name one, name two`. Matching is case-insensitive with word boundaries. |
| `nyx_bot_name` | String | Display name of the Streamer.bot bot account (YouTube display name), used to ignore the bot's own chat messages. |
| `nyx_current_game` | String | Current game/category. YouTube's Broadcast Started event does not always include a category, so set this manually or let the stream start action keep the existing value. |
| `nyx_stream_title` | String | Current stream title. Can be set by the stream start action or manually. |
| `nyx_broadcast_id` | String | Broadcast ID saved by the stream start action for moderation/timeout use. |

Notes:

- Do not put `nyx_api_token` into source code, screenshots, or commits. It is read from the global variable at runtime and is never logged by the C# client.
- `nyx_api_base_url` must use `http` or `https`. Use the server's LAN address when Streamer.bot runs on another machine.
- To change the current game or stream title manually, update `nyx_current_game` and `nyx_stream_title`; the chat and autochat actions include them when non-empty.

## Actions and Streamer.bot events

| Action | File | Required Streamer.bot event / trigger |
|---|---|---|
| Chat reply | `ChatAction.cs` | **YouTube → Chat → Message**. Moderation and trigger detection happen before the HTTP call; this action reads `nyx_trigger_names` at runtime and skips other messages. |
| Stream opening | `StreamStartAction.cs` | **YouTube → Broadcast → Started**. Pass the event arguments to the action; the action also falls back to the existing stream globals when a field is missing. |
| New viewer greeting | `GreetingAction.cs` | **YouTube → Chat → First Words**. |
| Timed reminder | `AutoChatAction.cs` | A Streamer.bot timer that runs every 10 minutes, or an action executed by a 10-minute timer trigger. |

The chat action ignores messages from `nyx_bot_name`. It also ignores messages without a trigger name and does not call Nyx in that case. Trigger matching treats letters, digits, and underscore as word characters, so a trigger inside a larger word is not treated as a match.

YouTube event variables used by the actions:

- Chat/first-words: `user` (display name), `userName` (login name), `userId`, and `message`. On YouTube the display name is preferred for `username` and for comparing against `nyx_bot_name`.
- Broadcast started: `broadcastId` / `broadcast.id` and `broadcast.title` (or a nested `broadcast` object). Broadcast Started does not reliably include a game/category, so the action keeps `nyx_current_game` from the global variable or manual input.
- All outgoing replies use `CPH.SendYouTubeMessage(...)`, which sends to the most recently monitored YouTube broadcast and falls back to the broadcaster account if the bot account is not connected.

The stream start action extracts the broadcast ID, stream title, and optional game from YouTube event arguments or nested `broadcast` objects. It stores the broadcast ID in `nyx_broadcast_id`, updates `nyx_stream_title` and `nyx_current_game` when present, and does not call `/api/stream` if no stream title can be found.

## Installation order

1. Start the Nyx backend and confirm it is reachable from the Streamer.bot machine (for example open `http://<server-ip>:8787/api/health` in a browser on that machine). If Streamer.bot is on another computer, set `HOST=0.0.0.0` in Nyx `.env`, set a strong `API_KEY`, and allow the port through the firewall for the local network only.
2. In Streamer.bot, create the seven persistent globals listed above and fill in `nyx_api_base_url`, `nyx_api_token`, `nyx_trigger_names`, and `nyx_bot_name`.
3. Create four actions, for example `Nyx - Chat`, `Nyx - Stream Start`, `Nyx - Greeting`, and `Nyx - Auto Chat`.
4. In each action, add the C# code sub-action (or use the action's C# code editor) and paste the entire contents of the matching file from this folder. Compile and test the compile result in Streamer.bot.
5. Connect the YouTube Broadcaster account under **Platforms → YouTube → Accounts** and attach triggers:
   - `Nyx - Chat` to **YouTube → Chat → Message**.
   - `Nyx - Stream Start` to **YouTube → Broadcast → Started**.
   - `Nyx - Greeting` to **YouTube → Chat → First Words**.
   - `Nyx - Auto Chat` to a timer that fires every 10 minutes.
6. Make sure the Nyx database has a configured character, endpoint configs, and the content needed by the endpoints you use (endpoint rules, fallback templates, required mentions for `/api/stream`, and at least one enabled topic for `/api/autochat`). Use the Nyx admin panel at `/admin` or edit the database directly.
7. Run the manual checks below.

## Timeout configuration

The C# helper uses a static `HttpClient` with `RequestTimeoutSeconds = 15` (15 seconds). This is intentionally larger than Nyx's default `REQUEST_DEADLINE_MS=11000` (11 seconds), so Nyx can finish its own retries/fallback before the C# client gives up.

If you change `REQUEST_DEADLINE_MS` in Nyx `.env`, keep the C# timeout larger than the backend deadline plus a margin. Change `RequestTimeoutSeconds` in `NyxClient.cs` and in the embedded helper block at the bottom of every action file (or copy the updated `NyxClient.cs` helper into each action). The client logs `TaskCanceledException` as a timeout and does not send a chat message.

## Manual verification

1. **Backend reachability:** From the Streamer.bot computer, open `http://<server-ip>:8787/api/health`. Confirm `status` is `ready` (or understand the degraded flag) and no secrets are shown.
2. **YouTube connection:** Confirm the YouTube Broadcaster account (and optional Bot Account) is connected in Streamer.bot and the live broadcast is being monitored.
3. **Chat trigger:** Send a YouTube chat message containing a configured trigger name as a standalone word. The Streamer.bot log should show the HTTP request and the reply should appear in YouTube live chat. Send a message with the trigger inside a larger word (for example `xtriggerx`) and confirm no request is made. Send a message from the bot account and confirm it is ignored.
4. **Stream start:** Trigger **YouTube → Broadcast → Started** (or run the action with a test payload containing a title). Confirm `nyx_stream_title`, optional `nyx_current_game`, and `nyx_broadcast_id` update, the opening message appears in YouTube live chat, and any required mention configured in Nyx is present.
5. **Greeting:** Test **YouTube → Chat → First Words** with a new viewer. Confirm the greeting appears in YouTube live chat and empty responses are never sent.
6. **Auto chat:** Run the auto-chat action manually or wait for the 10-minute timer. Confirm a reminder appears in YouTube live chat. If there is no enabled/eligible topic, the Nyx log will show `no_autochat_topics` and the C# action logs the non-2xx response without sending a message.
7. **Failure handling:** Stop Nyx and run an action. Confirm Streamer.bot logs a connection error and sends nothing. Start Nyx with a wrong `nyx_api_token` and confirm the log shows HTTP 401 and the error body, with no token value printed. Confirm the error body does not expose the token.

## Troubleshooting checklist

- `401 unauthorized`: check that `nyx_api_token` equals `API_KEY` in Nyx `.env`, with no extra spaces or newlines.
- Connection error from Streamer.bot: check `nyx_api_base_url`, the server IP, that Nyx listens on `HOST=0.0.0.0`, and the firewall rule for the port.
- Reply does not appear in YouTube live chat: confirm the YouTube Broadcaster (or Bot Account) is connected, the broadcast is live and monitored, and the action uses the latest files with `CPH.SendYouTubeMessage` (not `CPH.SendMessage`, which is for Twitch).
- Empty response is never sent: the client trims the body and treats whitespace-only success bodies as failures; inspect the Streamer.bot log for the logged error.
- For endpoint errors such as `character_not_configured`, `no_autochat_topics`, or provider timeouts, check the Nyx admin panel and Nyx logs using the request ID shown in the error body.
