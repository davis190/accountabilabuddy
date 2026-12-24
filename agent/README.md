# Slack check-in agent

Python 3.13, [Strands](https://strandsagents.com) on Amazon Bedrock AgentCore Runtime. Modeled on the
cholesterol app's health agent.

```
Slack ─► /slack/events (ingress Lambda: signature, workspace, dedupe) ─► SQS FIFO (per channel)
       ─► worker Lambda ─► buttons, /buddy and bare amounts: code only
                         └► free text: AgentCore Runtime (Strands + Claude) ─► tools
                                                 │
Scheduler (TS, 15 min) ─► check-in / recap jobs ─┘   tools ─► agentHandler Lambda (TS: every rule, every write)
```

- The member is always the verified Slack sender, resolved through the link (`resolve_slack_user`); only their
  own linked channel is answered. The model never sees or picks a user id.
- No goal logic in Python: tools are thin calls to `apps/api/src/agentHandler.ts`, whose errors go back to the
  model verbatim. Away is never set by the model: it proposes, the member taps Confirm.
- Bugs and ideas: "log this bug: …" / "log an idea: …" in a member's channel, or `/buddy feedback <text>`, go
  straight to App Hub feedback (`feedback_log.py`, vendored `apphub_feedback.py` from app-hub; keep in sync), no
  model. In a thread the whole thread and its files are kept.
- Amounts: the model must pass a number the member typed (`amount_problem` in `agent/tools.py`): no unit
  conversion, no sums.
- Config: `src/abbagent/config/models.yaml` (model per role, prices, fallback), `config/app.yaml` (limits).
  Secrets in SSM under `/accountabilabuddy/slack/` (`signing_secret`, `bot_token`, `team_id`, `app_id`);
  `/accountabilabuddy/slack/enabled` = `true` shows "Connect Slack" in the web app.

## Develop

```sh
cd agent
uv sync                       # uv's managed Python 3.13
uv run pytest -q              # no AWS needed: fake app API, fake Slack, in-memory state
uv run ruff check src tests evals
```

## Evals (calls Bedrock)

Real agent and model against the real app rules (`apps/api/dist/evalBridge.js`, in memory). Cases in
`evals/cases/cases.yaml`, checked by code against the resulting plans, entries, completions and snoozes.

```sh
npm run build -w @accountabilabuddy/api
cd agent && AWS_PROFILE=<this app's account> AWS_REGION=us-east-1 \
  uv run python -m evals.run --suite smoke --gate     # critical failures → exit 1
uv run python -m evals.run --suite full --repeats 3
uv run python -m evals.run --suite matrix           # every candidate in models.yaml
```

Run the full suite before changing the prompt, tools or model.

## Slack app

Create from `slack/manifest.yaml` (replace `REQUEST_URL` with the stack output `SlackRequestUrl`), install to
the workspace, then put the four SSM parameters and `slack/enabled`.
