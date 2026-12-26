import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STREAMER_BOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../streamer-bot');

const GLOBAL_NAMES = [
  'nyx_api_base_url',
  'nyx_api_token',
  'nyx_trigger_names',
  'nyx_bot_name',
  'nyx_current_game',
  'nyx_stream_title',
  'nyx_broadcast_id',
];

/**
 * @param {string} name
 */
function readStreamerBotFile(name) {
  return readFileSync(join(STREAMER_BOT_DIR, name), 'utf8');
}

test('Streamer.bot example files exist and each action embeds the shared client', () => {
  const client = readStreamerBotFile('NyxClient.cs');
  const helperStart = client.indexOf('public sealed class NyxResult');
  assert.ok(helperStart >= 0);
  const helperBlock = client.slice(helperStart).trim();

  for (const file of ['ChatAction.cs', 'StreamStartAction.cs', 'GreetingAction.cs', 'AutoChatAction.cs']) {
    assert.ok(existsSync(join(STREAMER_BOT_DIR, file)), `${file} must exist`);
    const action = readStreamerBotFile(file);
    assert.ok(action.includes(helperBlock), `${file} must embed the shared NyxClient helper`);
    assert.ok(action.includes('public class CPHInline'));
    assert.ok(action.includes('public bool Execute()'), `${file} must override Execute with bool`);
    assert.ok(!action.includes('async Task<bool> Execute()'), `${file} must not use async Execute`);
    assert.ok(!/https?:\/\//i.test(action), `${file} must not hard-code URLs`);
    assert.ok(!action.includes('SetGlobalVar<'), `${file} must use non-generic SetGlobalVar`);
    assert.ok(!action.includes('test-client-api-key'));
    assert.ok(!action.includes('test-admin-token'));
  }

  assert.ok(helperBlock.includes('private static readonly HttpClient Http'));
  assert.ok(helperBlock.includes('private const int RequestTimeoutSeconds = 15;'));
  assert.ok(helperBlock.includes('request.Headers.TryAddWithoutValidation("x-api-key", token)'));
  assert.ok(helperBlock.includes('!response.IsSuccessStatusCode'));
  assert.ok(helperBlock.includes('reply.Length == 0'));
  assert.ok(helperBlock.includes('Action<string> logError'));
  assert.ok(helperBlock.includes('logError(error)'));
  assert.ok(!helperBlock.includes('CPH.'), 'helper outside CPHInline must not reference CPH directly');
  assert.ok(!helperBlock.includes('async Task<'), 'helper must use synchronous HTTP for bool Execute');
  assert.ok(!/https?:\/\//i.test(client));
});

test('Streamer.bot actions keep CPH access inside CPHInline and compile with bool Execute', () => {
  for (const file of ['ChatAction.cs', 'StreamStartAction.cs', 'GreetingAction.cs', 'AutoChatAction.cs']) {
    const action = readStreamerBotFile(file);
    const inlineEnd = action.indexOf('public sealed class NyxResult');
    assert.ok(inlineEnd > 0, `${file} must place CPHInline before the helper block`);
    const inlineClass = action.slice(0, inlineEnd);
    const helperClass = action.slice(inlineEnd);
    assert.ok(inlineClass.includes('public bool Execute()'));
    assert.ok(inlineClass.includes('CPH.GetGlobalVar<string>'));
    assert.ok(inlineClass.includes('CPH.LogError'));
    assert.ok(inlineClass.includes('CPH.SendYouTubeMessage(result.Body)'));
    assert.ok(!inlineClass.includes('CPH.SendMessage('), `${file} must not use Twitch-only SendMessage`);
    assert.ok(inlineClass.includes('NyxClient.PostJson(path, json, ReadGlobal, LogError)'));
    assert.ok(!helperClass.includes('CPH.'));
  }

  const stream = readStreamerBotFile('StreamStartAction.cs');
  assert.ok(stream.includes('CPH.SetGlobalVar("nyx_broadcast_id", broadcastId, true)'));
  assert.ok(stream.includes('CPH.SetGlobalVar("nyx_stream_title", streamTitle, true)'));
  assert.ok(stream.includes('CPH.SetGlobalVar("nyx_current_game", game, true)'));
  assert.ok(stream.includes('"broadcast.title"'));
  assert.ok(stream.includes('"broadcast.id"'));

  const chat = readStreamerBotFile('ChatAction.cs');
  assert.ok(chat.includes('GetArg("user"'));
  assert.ok(chat.includes('"userType"'));
  assert.ok(chat.includes('"userName"'));
  assert.ok(chat.includes('"userId"'));
});

test('Streamer.bot actions use runtime globals and call the expected Nyx endpoints', () => {
  const chat = readStreamerBotFile('ChatAction.cs');
  assert.ok(chat.includes('/api/chat'));
  assert.ok(chat.includes('nyx_trigger_names'));
  assert.ok(chat.includes('nyx_bot_name'));
  assert.ok(chat.includes('ContainsTrigger'));
  assert.ok(chat.includes('IsWordCharacter'));
  assert.ok(chat.includes('OrdinalIgnoreCase'));
  assert.ok(chat.includes('nyx_current_game'));
  assert.ok(chat.includes('nyx_stream_title'));

  const stream = readStreamerBotFile('StreamStartAction.cs');
  assert.ok(stream.includes('/api/stream'));
  assert.ok(stream.includes('nyx_broadcast_id'));
  assert.ok(stream.includes('nyx_current_game'));
  assert.ok(stream.includes('nyx_stream_title'));
  assert.ok(stream.includes('CPH.SetGlobalVar('));
  assert.ok(!/welcome/i.test(stream));

  const greeting = readStreamerBotFile('GreetingAction.cs');
  assert.ok(greeting.includes('/api/greetings'));

  const autochat = readStreamerBotFile('AutoChatAction.cs');
  assert.ok(autochat.includes('/api/autochat'));
  assert.ok(autochat.includes('nyx_current_game'));
  assert.ok(autochat.includes('nyx_stream_title'));

  const readme = readStreamerBotFile('README.md');
  for (const name of GLOBAL_NAMES) {
    assert.ok(readme.includes(name), `streamer-bot README must document ${name}`);
  }
  assert.match(readme, /10 minutes/i);
  assert.match(readme, /timeout/i);
  assert.match(readme, /manual verification/i);
  assert.match(readme, /first-time|First Words/i);
  assert.match(readme, /YouTube → Chat → Message/i);
  assert.match(readme, /YouTube → Broadcast → Started/i);
  assert.match(readme, /YouTube → Chat → First Words/i);
  assert.match(readme, /SendYouTubeMessage/);
});
