/**
 * DynamoDB store adapter (production).
 *
 * Tables and GSIs are defined in infra/template.yaml matching the access patterns
 * in spec §12. Wire this store when TABLE_PREFIX / table name env vars are set.
 *
 * MVP local/dev uses MemoryStore. Deployments should replace createStore() to return
 * DynamoDbStore once AWS credentials and tables are available.
 */
import {
  DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  DeleteCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  completionSortKey,
  groupUserKey,
  groupUserWeekKey,
  groupWeekKey,
  weekStartDate,
  type AwayDay,
  type Completion,
  type Goal,
  type GoalPlan,
  type GoalSnooze,
  type Group,
  type Invitation,
  type Membership,
  type NotificationDelivery,
  type QuantityEntry,
  type SlackLink,
  type SlackLinkCode,
  type User,
  type Weekday,
  type WeeklySnapshot,
} from '@accountabilabuddy/shared';
import type { Store } from './types.js';

export interface DynamoTableNames {
  users: string;
  groups: string;
  memberships: string;
  goals: string;
  completions: string;
  weeklySnapshots: string;
  invitations: string;
  notificationDeliveries: string;
  awayDays: string;
  quantityEntries: string;
  /** Single table: plans, snoozes, Slack links and link codes (pk/sk). */
  agent: string;
}

export function tablesFromEnv(env: NodeJS.ProcessEnv = process.env): DynamoTableNames {
  return {
    users: env.USERS_TABLE ?? `${env.TABLE_PREFIX}-users`,
    groups: env.GROUPS_TABLE ?? `${env.TABLE_PREFIX}-groups`,
    memberships: env.MEMBERSHIPS_TABLE ?? `${env.TABLE_PREFIX}-memberships`,
    goals: env.GOALS_TABLE ?? `${env.TABLE_PREFIX}-goals`,
    completions: env.COMPLETIONS_TABLE ?? `${env.TABLE_PREFIX}-completions`,
    weeklySnapshots: env.WEEKLY_SNAPSHOTS_TABLE ?? `${env.TABLE_PREFIX}-weekly-snapshots`,
    invitations: env.INVITATIONS_TABLE ?? `${env.TABLE_PREFIX}-invitations`,
    notificationDeliveries:
      env.NOTIFICATION_DELIVERIES_TABLE ?? `${env.TABLE_PREFIX}-notification-deliveries`,
    awayDays: env.AWAY_DAYS_TABLE ?? `${env.TABLE_PREFIX}-away-days`,
    quantityEntries: env.QUANTITY_ENTRIES_TABLE ?? `${env.TABLE_PREFIX}-quantity-entries`,
    agent: env.AGENT_TABLE ?? `${env.TABLE_PREFIX}-agent`,
  };
}

export class DynamoDbStore implements Store {
  private doc: DynamoDBDocumentClient;

  constructor(
    private tables: DynamoTableNames,
    client = new DynamoDBClient({}),
  ) {
    this.doc = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async getAwayDay(userId: string, localDate: string): Promise<AwayDay | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.awayDays,
        Key: { userId, localDate },
      }),
    );
    return (res.Item as AwayDay) ?? null;
  }

  async putAwayDay(away: AwayDay): Promise<void> {
    await this.doc.send(
      new PutCommand({ TableName: this.tables.awayDays, Item: away }),
    );
  }

  async deleteAwayDay(userId: string, localDate: string): Promise<boolean> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.awayDays,
        Key: { userId, localDate },
      }),
    );
    return true;
  }

  async listAwayDaysInRange(
    userId: string,
    from: string,
    to: string,
  ): Promise<AwayDay[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.awayDays,
        KeyConditionExpression: 'userId = :u AND localDate BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':u': userId, ':from': from, ':to': to },
      }),
    );
    return ((res.Items as AwayDay[]) ?? []).sort((a, b) =>
      a.localDate.localeCompare(b.localDate),
    );
  }

  async getUser(userId: string): Promise<User | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.tables.users, Key: { userId } }),
    );
    return (res.Item as User) ?? null;
  }

  async putUser(user: User): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tables.users, Item: user }));
  }

  async deleteUser(userId: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({ TableName: this.tables.users, Key: { userId } }),
    );
  }

  async getGroup(groupId: string): Promise<Group | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.tables.groups, Key: { groupId } }),
    );
    return (res.Item as Group) ?? null;
  }

  async putGroup(group: Group): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tables.groups, Item: group }));
  }

  async deleteGroup(groupId: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({ TableName: this.tables.groups, Key: { groupId } }),
    );
  }

  async getMembership(groupId: string, userId: string): Promise<Membership | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.tables.memberships, Key: { groupId, userId } }),
    );
    return (res.Item as Membership) ?? null;
  }

  async putMembership(membership: Membership): Promise<void> {
    await this.doc.send(
      new PutCommand({ TableName: this.tables.memberships, Item: membership }),
    );
  }

  async listMembershipsByUser(userId: string): Promise<Membership[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.memberships,
        IndexName: 'MembershipsByUser',
        KeyConditionExpression: 'userId = :u',
        ExpressionAttributeValues: { ':u': userId },
      }),
    );
    return (res.Items as Membership[]) ?? [];
  }

  async listMembershipsByGroup(groupId: string): Promise<Membership[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.memberships,
        KeyConditionExpression: 'groupId = :g',
        ExpressionAttributeValues: { ':g': groupId },
      }),
    );
    return (res.Items as Membership[]) ?? [];
  }

  async getGoal(groupId: string, userId: string, goalId: string): Promise<Goal | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.goals,
        Key: { groupUserKey: groupUserKey(groupId, userId), goalId },
      }),
    );
    return (res.Item as Goal) ?? null;
  }

  async putGoal(goal: Goal): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.goals,
        Item: { ...goal, groupUserKey: groupUserKey(goal.groupId, goal.userId) },
      }),
    );
  }

  async deleteGoal(groupId: string, userId: string, goalId: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.goals,
        Key: { groupUserKey: groupUserKey(groupId, userId), goalId },
      }),
    );
  }

  async listGoals(groupId: string, userId: string): Promise<Goal[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.goals,
        KeyConditionExpression: 'groupUserKey = :k',
        ExpressionAttributeValues: { ':k': groupUserKey(groupId, userId) },
      }),
    );
    return ((res.Items as Goal[]) ?? []).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async getCompletion(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
    localDate: string,
    goalId: string,
  ): Promise<Completion | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.completions,
        Key: {
          groupUserWeek: groupUserWeekKey(groupId, userId, weekStartDateValue),
          localDateGoalId: completionSortKey(localDate, goalId),
        },
      }),
    );
    return (res.Item as Completion) ?? null;
  }

  async putCompletion(
    completion: Completion,
  ): Promise<{ created: boolean; completion: Completion }> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.completions,
          Item: {
            ...completion,
            groupUserWeek: groupUserWeekKey(
              completion.groupId,
              completion.userId,
              completion.weekStartDate,
            ),
            localDateGoalId: completionSortKey(completion.localDate, completion.goalId),
            groupUserGoal: `${completion.groupId}#${completion.userId}#${completion.goalId}`,
          },
          ConditionExpression:
            'attribute_not_exists(groupUserWeek) AND attribute_not_exists(localDateGoalId)',
        }),
      );
      return { created: true, completion };
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'ConditionalCheckFailedException') {
        const existing = await this.getCompletion(
          completion.groupId,
          completion.userId,
          completion.weekStartDate,
          completion.localDate,
          completion.goalId,
        );
        return { created: false, completion: existing ?? completion };
      }
      throw e;
    }
  }

  async deleteCompletion(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
    localDate: string,
    goalId: string,
  ): Promise<boolean> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.completions,
        Key: {
          groupUserWeek: groupUserWeekKey(groupId, userId, weekStartDateValue),
          localDateGoalId: completionSortKey(localDate, goalId),
        },
      }),
    );
    return true;
  }

  async listCompletionsForWeek(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
  ): Promise<Completion[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.completions,
        KeyConditionExpression: 'groupUserWeek = :k',
        ExpressionAttributeValues: {
          ':k': groupUserWeekKey(groupId, userId, weekStartDateValue),
        },
      }),
    );
    return (res.Items as Completion[]) ?? [];
  }

  async listCompletionsInRange(
    groupId: string,
    userId: string,
    from: string,
    to: string,
    weekStartsOn: Weekday,
  ): Promise<Completion[]> {
    const weeks = new Set<string>();
    let cursor = from;
    while (cursor <= to) {
      weeks.add(weekStartDate(cursor, weekStartsOn));
      const [y, m, d] = cursor.split('-').map(Number);
      cursor = new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
    }
    const all: Completion[] = [];
    for (const week of weeks) {
      const rows = await this.listCompletionsForWeek(groupId, userId, week);
      all.push(...rows.filter((c) => c.localDate >= from && c.localDate <= to));
    }
    return all.sort(
      (a, b) => a.localDate.localeCompare(b.localDate) || a.goalId.localeCompare(b.goalId),
    );
  }

  async getWeeklySnapshot(
    groupId: string,
    weekStartDateValue: string,
    userId: string,
  ): Promise<WeeklySnapshot | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.weeklySnapshots,
        Key: { groupWeek: groupWeekKey(groupId, weekStartDateValue), userId },
      }),
    );
    return (res.Item as WeeklySnapshot) ?? null;
  }

  async putWeeklySnapshot(snapshot: WeeklySnapshot): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.weeklySnapshots,
        Item: {
          ...snapshot,
          groupWeek: groupWeekKey(snapshot.groupId, snapshot.weekStartDate),
        },
      }),
    );
  }

  async getInvitation(invitationId: string): Promise<Invitation | null> {
    const res = await this.doc.send(
      new GetCommand({ TableName: this.tables.invitations, Key: { invitationId } }),
    );
    return (res.Item as Invitation) ?? null;
  }

  async getInvitationByTokenHash(tokenHash: string): Promise<Invitation | null> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.invitations,
        IndexName: 'InvitationsByTokenHash',
        KeyConditionExpression: 'tokenHash = :t',
        ExpressionAttributeValues: { ':t': tokenHash },
        Limit: 1,
      }),
    );
    return ((res.Items as Invitation[]) ?? [])[0] ?? null;
  }

  async putInvitation(invitation: Invitation): Promise<void> {
    await this.doc.send(
      new PutCommand({ TableName: this.tables.invitations, Item: invitation }),
    );
  }

  async putNotificationDelivery(
    delivery: NotificationDelivery,
  ): Promise<{ created: boolean }> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.notificationDeliveries,
          Item: delivery,
          ConditionExpression: 'attribute_not_exists(deliveryKey)',
        }),
      );
      return { created: true };
    } catch (e) {
      if ((e as { name?: string }).name === 'ConditionalCheckFailedException') {
        return { created: false };
      }
      throw e;
    }
  }

  // ── Quantity entries: pk groupUserGoal, sk entryId (starts with localDate) ──
  private gug(groupId: string, userId: string, goalId: string): string {
    return `${groupId}#${userId}#${goalId}`;
  }

  async putQuantityEntry(entry: QuantityEntry): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.quantityEntries,
        Item: { ...entry, groupUserGoal: this.gug(entry.groupId, entry.userId, entry.goalId) },
      }),
    );
  }

  async getQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string) {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.quantityEntries,
        Key: { groupUserGoal: this.gug(groupId, userId, goalId), entryId },
      }),
    );
    return (res.Item as QuantityEntry) ?? null;
  }

  async deleteQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string) {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.quantityEntries,
        Key: { groupUserGoal: this.gug(groupId, userId, goalId), entryId },
      }),
    );
  }

  async listQuantityEntries(groupId: string, userId: string, goalId: string, from: string, to: string) {
    const items: QuantityEntry[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new QueryCommand({
          TableName: this.tables.quantityEntries,
          KeyConditionExpression: 'groupUserGoal = :k AND entryId BETWEEN :from AND :to',
          ExpressionAttributeValues: { ':k': this.gug(groupId, userId, goalId), ':from': from, ':to': `${to}~` },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...((res.Items as QuantityEntry[]) ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return items;
  }

  // ── Agent single table ──
  private async agentGet<T>(pk: string, sk: string): Promise<T | null> {
    const res = await this.doc.send(new GetCommand({ TableName: this.tables.agent, Key: { pk, sk } }));
    return (res.Item as T) ?? null;
  }

  private async agentQuery<T>(pk: string, prefix: string): Promise<T[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.agent,
        KeyConditionExpression: 'pk = :p AND begins_with(sk, :s)',
        ExpressionAttributeValues: { ':p': pk, ':s': prefix },
      }),
    );
    return (res.Items as T[]) ?? [];
  }

  async putGoalPlan(plan: GoalPlan): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.agent,
        Item: { ...plan, pk: `USER#${plan.userId}`, sk: `PLAN#${plan.weekStartDate}#${plan.groupId}#${plan.goalId}` },
      }),
    );
  }

  async deleteGoalPlan(userId: string, weekStartDate: string, groupId: string, goalId: string) {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.agent,
        Key: { pk: `USER#${userId}`, sk: `PLAN#${weekStartDate}#${groupId}#${goalId}` },
      }),
    );
  }

  async listGoalPlans(userId: string, weekStartDate: string) {
    return this.agentQuery<GoalPlan>(`USER#${userId}`, `PLAN#${weekStartDate}#`);
  }

  async putGoalSnooze(snooze: GoalSnooze): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.agent,
        Item: { ...snooze, pk: `USER#${snooze.userId}`, sk: `SNOOZE#${snooze.groupId}#${snooze.goalId}` },
      }),
    );
  }

  async deleteGoalSnooze(userId: string, groupId: string, goalId: string) {
    await this.doc.send(
      new DeleteCommand({ TableName: this.tables.agent, Key: { pk: `USER#${userId}`, sk: `SNOOZE#${groupId}#${goalId}` } }),
    );
  }

  async listGoalSnoozes(userId: string) {
    return this.agentQuery<GoalSnooze>(`USER#${userId}`, 'SNOOZE#');
  }

  async getSlackLink(userId: string) {
    return this.agentGet<SlackLink>(`USER#${userId}`, 'SLACK');
  }

  async getSlackLinkBySlackUser(teamId: string, slackUserId: string) {
    const ref = await this.agentGet<{ userId: string }>(`SLACKUSER#${teamId}#${slackUserId}`, 'LINK');
    return ref ? this.getSlackLink(ref.userId) : null;
  }

  async putSlackLink(link: SlackLink): Promise<void> {
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.tables.agent, Item: { ...link, pk: `USER#${link.userId}`, sk: 'SLACK' } } },
          {
            Put: {
              TableName: this.tables.agent,
              Item: { pk: `SLACKUSER#${link.teamId}#${link.slackUserId}`, sk: 'LINK', userId: link.userId },
            },
          },
        ],
      }),
    );
  }

  async deleteSlackLink(link: SlackLink): Promise<void> {
    await this.doc.send(
      new TransactWriteCommand({
        TransactItems: [
          { Delete: { TableName: this.tables.agent, Key: { pk: `USER#${link.userId}`, sk: 'SLACK' } } },
          { Delete: { TableName: this.tables.agent, Key: { pk: `SLACKUSER#${link.teamId}#${link.slackUserId}`, sk: 'LINK' } } },
        ],
      }),
    );
  }

  async listSlackLinks() {
    const out: SlackLink[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new ScanCommand({
          TableName: this.tables.agent,
          FilterExpression: 'sk = :s',
          ExpressionAttributeValues: { ':s': 'SLACK' },
          ExclusiveStartKey: start,
        }),
      );
      out.push(...((res.Items as SlackLink[]) ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  async putSlackLinkCode(code: SlackLinkCode): Promise<void> {
    await this.doc.send(
      new PutCommand({ TableName: this.tables.agent, Item: { ...code, pk: `LINKCODE#${code.codeHash}`, sk: 'CODE' } }),
    );
  }

  async takeSlackLinkCode(codeHash: string) {
    const res = await this.doc.send(
      new DeleteCommand({
        TableName: this.tables.agent,
        Key: { pk: `LINKCODE#${codeHash}`, sk: 'CODE' },
        ReturnValues: 'ALL_OLD',
      }),
    );
    return (res.Attributes as SlackLinkCode) ?? null;
  }

  async listAllActiveMemberships() {
    const out: Membership[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new ScanCommand({
          TableName: this.tables.memberships,
          FilterExpression: '#s = :a',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':a': 'active' },
          ExclusiveStartKey: start,
        }),
      );
      out.push(...((res.Items as Membership[]) ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }
}
