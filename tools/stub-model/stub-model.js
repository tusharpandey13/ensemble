#!/usr/bin/env node
// Stub Anthropic Messages API server for claude-code. No npm deps.
// Usage: node stub-model.js --script turns.json [--port 8788] [--log requests.jsonl]
// Env alternatives: STUB_SCRIPT, STUB_PORT, STUB_LOG.
//
// Script file: JSON array of turns. Each turn is one of
//   {"text": "hello"}
//   {"tool_use": {"name": "Bash", "input": {"command": "echo ok"}}, "text": "optional lead-in"}
//   {"tool_use": [ {...}, {...} ]}                        several tool calls in one reply
//   {"match": "substring"}                                optional: only consumed by a request whose
//                                                         last user text/tool_result contains it
// Turns are consumed in order, one per "agent" request (a request that carries tools).
// Helper requests (no tools: title, topic, quota ping, haiku side calls) get a fixed short
// text reply and do not consume a turn. When the script is exhausted: text "DONE".
// tool_use ids are generated. {"tool_use":{"name":"Bash","input":{...}}} must name a tool
// the request actually offers, or claude-code reports an unknown tool (and the script
// continues with the next turn after the error result).
'use strict';
const http = require('http');
const fs = require('fs');

function arg(name, env, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  return process.env[env] || dflt;
}
const PORT = Number(arg('port', 'STUB_PORT', '8788'));
const SCRIPT = arg('script', 'STUB_SCRIPT', '');
const LOG = arg('log', 'STUB_LOG', '');

let turns = [];
if (SCRIPT) turns = JSON.parse(fs.readFileSync(SCRIPT, 'utf8'));
let next = 0;
let idn = 0;
const nid = (p) => p + '_stub' + String(++idn).padStart(6, '0');

function log(o) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...o });
  if (LOG) fs.appendFileSync(LOG, line + '\n');
  else process.stderr.write(line + '\n');
}

function lastUserText(body) {
  const ms = (body && body.messages) || [];
  for (let i = ms.length - 1; i >= 0; i--) {
    if (ms[i].role !== 'user') continue;
    const c = ms[i].content;
    if (typeof c === 'string') return c;
    return (c || []).map((b) => (typeof b.content === 'string' ? b.content : JSON.stringify(b.content || b.text || ''))).join('\n');
  }
  return '';
}

function pickTurn(body) {
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (!hasTools) return { helper: true, turn: { text: 'ok' } };
  const hay = lastUserText(body);
  for (let i = next; i < turns.length; i++) {
    const t = turns[i];
    if (t.match && !hay.includes(t.match)) continue;
    next = i + 1; // turns before i with unmet match are skipped
    return { helper: false, turn: t, index: i };
  }
  return { helper: false, turn: { text: 'DONE' }, index: -1 };
}

function blocksOf(turn) {
  const bl = [];
  if (turn.text) bl.push({ type: 'text', text: turn.text });
  const tu = turn.tool_use ? (Array.isArray(turn.tool_use) ? turn.tool_use : [turn.tool_use]) : [];
  for (const u of tu) bl.push({ type: 'tool_use', id: nid('toolu'), name: u.name, input: u.input || {} });
  if (!bl.length) bl.push({ type: 'text', text: '' });
  return bl;
}

function usage() { return { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }; }

function messageObj(body, blocks) {
  const stop = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
  return { id: nid('msg'), type: 'message', role: 'assistant', model: body.model || 'claude-stub', content: blocks, stop_reason: stop, stop_sequence: null, usage: usage() };
}

function sse(res, ev, data) { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n'); }

function streamMessage(res, body, blocks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const msg = messageObj(body, blocks);
  sse(res, 'message_start', { type: 'message_start', message: { ...msg, content: [], stop_reason: null, usage: { ...usage(), output_tokens: 1 } } });
  blocks.forEach((b, i) => {
    if (b.type === 'text') {
      sse(res, 'content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
      sse(res, 'content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: b.text } });
    } else {
      sse(res, 'content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      sse(res, 'content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: i });
  });
  sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
  sse(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

function json(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch (e) { /* not json */ }
    const path = req.url.split('?')[0];
    const info = { method: req.method, url: req.url, keys: body ? Object.keys(body) : [] };
    if (body) {
      info.model = body.model; info.stream = !!body.stream; info.max_tokens = body.max_tokens;
      info.tools = Array.isArray(body.tools) ? body.tools.length : 0;
      info.nmsg = (body.messages || []).length;
      const lm = (body.messages || []).slice(-1)[0];
      if (lm) info.last = { role: lm.role, types: Array.isArray(lm.content) ? lm.content.map((b) => b.type) : 'string' };
    }
    if (req.method === 'POST' && path === '/v1/messages') {
      const { helper, turn, index } = pickTurn(body || {});
      info.helper = helper; info.turn = index;
      info.reply = turn.tool_use ? 'tool_use' : 'text';
      log(info);
      const blocks = blocksOf(turn);
      if (body && body.stream) return streamMessage(res, body, blocks);
      return json(res, 200, messageObj(body || {}, blocks));
    }
    log(info);
    if (req.method === 'POST' && path === '/v1/messages/count_tokens') return json(res, 200, { input_tokens: 100 });
    if (req.method === 'GET' && path === '/v1/models') return json(res, 200, { data: [], has_more: false, first_id: null, last_id: null });
    if (path === '/health') return json(res, 200, { ok: true, consumed: next, total: turns.length });
    return json(res, 200, {});
  });
}).listen(PORT, '127.0.0.1', () => log({ listening: PORT, script: SCRIPT, turns: turns.length }));
