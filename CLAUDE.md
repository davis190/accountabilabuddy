# Accountabilabuddy — notes for Claude

Read `README.md` first. Deploys from `main` through the pipeline in `infra/`.

## Bugs & ideas (App Hub feedback)
When asked "any bugs to fix?", "what's on the list?" or similar: read this app's open items from DynamoDB
`apphub-feedback` in this app's own AWS account (us-east-1). Items: `pk` = `accountabilabuddy`, `sk` = id (`FB-XXXXXX`), `text`,
`status` (open | done | wontfix), `source`, `context` (Slack thread messages, page), `files` (keys in
`s3://apphub-feedback-<account>/accountabilabuddy/<id>/`). They come from the web footer's "Report a problem or idea" (signed-in members) and App Hub. Use your AWS profile for this app's account (this repo is public: no account ids here). Bugs and ideas aren't split: decide when fixing.
- List open: `aws dynamodb query --table-name apphub-feedback --key-condition-expression "pk = :a" --filter-expression "#s = :o" --expression-attribute-names '{"#s":"status"}' --expression-attribute-values '{":a":{"S":"accountabilabuddy"},":o":{"S":"open"}}' --profile "$AWS_PROFILE"`
- Files: `aws s3 cp s3://apphub-feedback-<account>/accountabilabuddy/<id>/ . --recursive --profile "$AWS_PROFILE"`
- After the fix is pushed: `aws dynamodb update-item --table-name apphub-feedback --key '{"pk":{"S":"accountabilabuddy"},"sk":{"S":"FB-XXXXXX"}}' --update-expression "SET #s = :d, note = :n, updated_at = :t" --expression-attribute-names '{"#s":"status"}' --expression-attribute-values '{":d":{"S":"done"},":n":{"S":"<commit sha>: <what changed>"},":t":{"S":"<ISO time>"}}' --profile "$AWS_PROFILE"`
  (`wontfix` + a note for ones you decide against). Everyone's list, across apps: https://hub.claytondavis.dev/feedback

## Slack agent
`agent/` is Python (uv; see `agent/README.md`). Keep goal rules in TypeScript (`apps/api/src/services/agent.ts`, `packages/shared`); Python tools stay thin. Before changing the prompt, tools or model: `uv run python -m evals.run --suite full` (needs Bedrock).
