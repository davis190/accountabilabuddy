/**
 * Is Slack set up? `SLACK_ENABLED=true` (tests/dev) or the SSM parameter `${SSM_PREFIX}/slack/enabled` = "true"
 * (production, set once the Slack app is installed — no redeploy). Cached for 5 minutes; missing = off.
 */
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { AppConfig } from './config.js';

let cached: { value: boolean; at: number } | undefined;
let ssm: SSMClient | undefined;

export async function slackEnabled(config: AppConfig): Promise<boolean> {
  if (config.slackEnabled) return true;
  const prefix = process.env.SSM_PREFIX;
  if (!prefix) return false;
  if (cached && Date.now() - cached.at < 300_000) return cached.value;
  try {
    ssm ??= new SSMClient({});
    const res = await ssm.send(new GetParameterCommand({ Name: `${prefix}/slack/enabled` }));
    cached = { value: res.Parameter?.Value === 'true', at: Date.now() };
  } catch {
    cached = { value: false, at: Date.now() };
  }
  return cached.value;
}
