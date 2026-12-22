# stub-model

A no-dependency node stub of the Anthropic Messages API, so claude-code 2.1.330 (and a paseo 0.20.1 daemon running it) can do agent turns with no credential.

- `stub-model.js --script turns.json [--port 8788] [--log file.jsonl]`: serves `POST /v1/messages` (SSE and non-streaming), `count_tokens`, `/v1/models`, `/health`.
- Point claude-code at it: `ANTHROPIC_BASE_URL=http://127.0.0.1:8788`, `ANTHROPIC_API_KEY=<any dummy string>`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
- Script: JSON array of turns, `{"text":".."}` and/or `{"tool_use":{"name":"Bash","input":{..}}}` (an array of tool_use is allowed). One turn is consumed per request that carries tools; requests without tools (side calls) get `ok`. After the last turn the stub says `DONE`. `{"match":"substr"}` on a turn waits for a request whose last user content contains it.
- `spike.sh`: first proof (direct `claude -p`, stream-json, then a daemon agent).
- `run-turns.sh TURNS [POST]`: one mac-job that installs claude and paseo, starts the stub and a headless daemon, runs one agent through the script, then sources POST for checks.
- `chaos1-*`: chaos 1 (crash mid-save), plumbing half, as the worked example.
