# Accountabilabuddy

Lightweight habit accountability for supportive groups. Mobile-first PWA: Google sign-in (Cognito), multiple isolated groups, daily check-offs, Away days that proportionally lower weekly targets, uncapped weekly points, friendly ties, full group-local history, and optional email reminders.

Product rules and acceptance criteria live in [`spec.md`](./spec.md).

## Monorepo layout

| Path | Purpose |
|---|---|
| `packages/shared` | Domain types, week math, scoring, ties, validation, IDs |
| `apps/api` | Hono API (local Node server + Lambda handler) |
| `apps/web` | React PWA (Vite) |
| `infra/` | SAM/CloudFormation app stack, CodePipeline, buildspecs |

## Local development

```bash
npm install
npm run dev
```

- Web: http://localhost:5173

- API: http://localhost:3001 (`AUTH_MODE=dev`, in-memory store)

Dev sign-in uses `Authorization: Bearer dev:userId|email|name`. The landing page “Continue (dev sign-in)” sets this automatically.

```bash
npm test
npm run build
```

Home-screen / PWA icons in `apps/web/public` are generated from `favicon.svg` and `apps/web/icons/icon-full-bleed.svg`. After changing either, run `./scripts/generate-icons.sh` (needs `brew install librsvg imagemagick`) and commit the PNGs.

## Core product rules (enforced in shared + API)

- One point per goal per local day; weekly frequency does **not** cap points (`4/2` still contributes 4).
- Away days (per person, current week) block check-offs and lower that week’s goal + point targets proportionally.
- Groups are fully isolated (goals, targets, history, reminders).
- Weekly comparison allows ties (`1, 2, 2, 4`); no hidden tie-breakers.
- Completions are idempotent; future dates rejected; only the owner may write their check-offs.

## AWS deployment

Prerequisites (outside CloudFormation): Google OAuth client, SES identity/domain, Route 53 hosted zone if using a custom domain, CodeConnections to GitHub.

```bash
# Application stack (dev)
sam deploy \
  --template-file infra/template.yaml \
  --stack-name accountabilabuddy-dev \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
  --resolve-s3 \
  --parameter-overrides Environment=dev AppOrigin=https://your-cloudfront-domain

# Pipeline (once per account/env)
aws cloudformation deploy \
  --template-file infra/pipeline.yaml \
  --stack-name accountabilabuddy-pipeline-dev \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    GitHubConnectionArn=arn:aws:codeconnections:... \
    GitHubOwner=your-org \
    AppOrigin=https://your-app-origin
```

The pipeline stages: Source → Validate (lint/tests/typecheck) → Build → Manual approval → Deploy (SAM + S3 sync).

## Auth modes

| Mode | When | Notes |
|---|---|---|
| `AUTH_MODE=dev` | Local | Implicit or `Bearer dev:…` header |
| `AUTH_MODE=cognito` | Deployed | API validates Cognito JWTs; Google federated via Cognito IdP |

Wire Google as a Cognito identity provider after the user pool exists (secret in Secrets Manager; never commit).

## Notifications

Per-membership daily/weekly preferences. Delivery uses SES when `SES_FROM_EMAIL` is set; otherwise emails log to the API console. The scheduler Lambda (`apps/api/src/scheduler.ts`) runs every 15 minutes: each reminder is due from the member's local time and claimed once in the notification delivery ledger. It also queues Slack check-ins and Monday recaps.

## Quantity goals

A goal can track an amount toward a weekly, monthly, yearly or custom target (miles, pages…): checking it off asks how many, and its goal page (`/app/goal/:userId/:goalId`) shows pace, week-over-week, cumulative and monthly charts and the entry log. Rules: `packages/shared/src/quantity.ts`, spec §6.8.

## Slack check-ins

A Python agent in [`agent/`](agent/README.md) (Strands on Bedrock AgentCore Runtime) posts a daily check-in in each linked member's private channel and understands replies such as "I'll run Wednesday and Friday" (it then won't ask on Tuesday). Every rule lives in the TypeScript app: the agent calls the internal `agentHandler` Lambda. Spec §6.9 and §10.7.

## License

Private — all rights reserved.
