/**
 * EventBridge Scheduler (every 15 minutes): email reminders + Slack check-ins and weekly recaps.
 *
 * Each send is due from its local wall-clock time for a 2-hour grace window (shared/checkins.isDueAt) and is
 * claimed once per local date in the notification-deliveries ledger, so overlapping ticks, retries and deploys
 * never double-send. Slack jobs go to the agent's FIFO queue; the Python worker renders and posts them.
 */
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { isDueAt, localTimeInTimezone, todayInTimezone, weekdayOf, type SlackLink } from '@accountabilabuddy/shared';
import { loadConfig } from './config.js';
import { processDailyReminders, processWeeklyCheckIns } from './services/notifications.js';
import { createStore, type Store } from './store/index.js';

export const RECAP_LOCAL_TIME = '08:00';

export interface SlackJob {
  kind: 'checkin' | 'recap';
  userId: string;
  channelId: string;
  date: string;
  key: string;
}

export async function dueSlackJobs(store: Store, now = new Date()): Promise<SlackJob[]> {
  const jobs: SlackJob[] = [];
  const links: SlackLink[] = await store.listSlackLinks();
  for (const link of links) {
    if (link.paused || !link.channelId) continue;
    const user = await store.getUser(link.userId);
    if (!user || user.accountStatus !== 'active') continue;
    const tz = user.timezone || 'UTC';
    const date = todayInTimezone(tz, now);
    const time = localTimeInTimezone(tz, now);
    const candidates: Array<Omit<SlackJob, 'userId' | 'channelId'>> = [];
    if (link.checkInEnabled && isDueAt(time, link.checkInLocalTime)) {
      candidates.push({ kind: 'checkin', date, key: `slack#${link.userId}#checkin#${date}` });
    }
    if (link.weeklyRecapEnabled && weekdayOf(date) === 'monday' && isDueAt(time, RECAP_LOCAL_TIME)) {
      candidates.push({ kind: 'recap', date, key: `slack#${link.userId}#recap#${date}` });
    }
    for (const c of candidates) {
      const { created } = await store.putNotificationDelivery({
        deliveryKey: c.key,
        attempt: 1,
        status: 'pending',
        scheduledFor: c.date,
        createdAt: now.toISOString(),
        ttl: Math.floor(now.getTime() / 1000) + 30 * 86_400,
      });
      if (created) jobs.push({ ...c, userId: link.userId, channelId: link.channelId });
    }
  }
  return jobs;
}

let sqs: SQSClient | undefined;

export async function enqueue(jobs: SlackJob[], queueUrl: string) {
  sqs ??= new SQSClient({});
  for (const job of jobs) {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(job),
        MessageGroupId: `user#${job.userId}`,
        MessageDeduplicationId: job.key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128),
      }),
    );
  }
}

let store: Store | undefined;

export const handler = async () => {
  store ??= createStore();
  const config = loadConfig();
  const out: Record<string, unknown> = {};
  // One failing part never stops the others.
  for (const [name, fn] of [
    ['daily_email', () => processDailyReminders(store!, config)],
    ['weekly_email', () => processWeeklyCheckIns(store!, config)],
    [
      'slack',
      async () => {
        if (!process.env.AGENT_QUEUE_URL) return { skipped: 'no queue' };
        const jobs = await dueSlackJobs(store!);
        await enqueue(jobs, process.env.AGENT_QUEUE_URL);
        return { queued: jobs.length };
      },
    ],
  ] as const) {
    try {
      out[name] = await fn();
    } catch (e) {
      console.error(JSON.stringify({ event: 'scheduler_part_failed', part: name, error: (e as Error).name, message: (e as Error).message }));
      out[name] = { failed: true };
    }
  }
  console.log(JSON.stringify({ event: 'scheduler_tick', ...out }));
  return out;
};
