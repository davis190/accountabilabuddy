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

export class MemoryStore implements Store {
  users = new Map<string, User>();
  groups = new Map<string, Group>();
  memberships = new Map<string, Membership>();
  goals = new Map<string, Goal>();
  completions = new Map<string, Completion>();
  snapshots = new Map<string, WeeklySnapshot>();
  invitations = new Map<string, Invitation>();
  invitationsByHash = new Map<string, string>();
  deliveries = new Map<string, NotificationDelivery>();
  awayDays = new Map<string, AwayDay>();
  entries = new Map<string, QuantityEntry>();
  plans = new Map<string, GoalPlan>();
  snoozes = new Map<string, GoalSnooze>();
  slackLinks = new Map<string, SlackLink>();
  slackCodes = new Map<string, SlackLinkCode>();

  async reset(): Promise<void> {
    this.users.clear();
    this.groups.clear();
    this.memberships.clear();
    this.goals.clear();
    this.completions.clear();
    this.snapshots.clear();
    this.invitations.clear();
    this.invitationsByHash.clear();
    this.deliveries.clear();
    this.awayDays.clear();
    this.entries.clear();
    this.plans.clear();
    this.snoozes.clear();
    this.slackLinks.clear();
    this.slackCodes.clear();
  }

  private awayKey(userId: string, localDate: string): string {
    return `${userId}#${localDate}`;
  }

  async getAwayDay(userId: string, localDate: string): Promise<AwayDay | null> {
    return this.awayDays.get(this.awayKey(userId, localDate)) ?? null;
  }

  async putAwayDay(away: AwayDay): Promise<void> {
    this.awayDays.set(this.awayKey(away.userId, away.localDate), away);
  }

  async deleteAwayDay(userId: string, localDate: string): Promise<boolean> {
    return this.awayDays.delete(this.awayKey(userId, localDate));
  }

  async listAwayDaysInRange(
    userId: string,
    from: string,
    to: string,
  ): Promise<AwayDay[]> {
    return [...this.awayDays.values()]
      .filter((a) => a.userId === userId && a.localDate >= from && a.localDate <= to)
      .sort((a, b) => a.localDate.localeCompare(b.localDate));
  }

  async getUser(userId: string): Promise<User | null> {
    return this.users.get(userId) ?? null;
  }

  async putUser(user: User): Promise<void> {
    this.users.set(user.userId, user);
  }

  async deleteUser(userId: string): Promise<void> {
    this.users.delete(userId);
  }

  async getGroup(groupId: string): Promise<Group | null> {
    return this.groups.get(groupId) ?? null;
  }

  async putGroup(group: Group): Promise<void> {
    this.groups.set(group.groupId, group);
  }

  async deleteGroup(groupId: string): Promise<void> {
    this.groups.delete(groupId);
  }

  private membershipKey(groupId: string, userId: string): string {
    return `${groupId}#${userId}`;
  }

  async getMembership(groupId: string, userId: string): Promise<Membership | null> {
    return this.memberships.get(this.membershipKey(groupId, userId)) ?? null;
  }

  async putMembership(membership: Membership): Promise<void> {
    this.memberships.set(
      this.membershipKey(membership.groupId, membership.userId),
      membership,
    );
  }

  async listMembershipsByUser(userId: string): Promise<Membership[]> {
    return [...this.memberships.values()]
      .filter((m) => m.userId === userId)
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  }

  async listMembershipsByGroup(groupId: string): Promise<Membership[]> {
    return [...this.memberships.values()].filter((m) => m.groupId === groupId);
  }

  private goalKey(groupId: string, userId: string, goalId: string): string {
    return `${groupUserKey(groupId, userId)}#${goalId}`;
  }

  async getGoal(groupId: string, userId: string, goalId: string): Promise<Goal | null> {
    return this.goals.get(this.goalKey(groupId, userId, goalId)) ?? null;
  }

  async putGoal(goal: Goal): Promise<void> {
    this.goals.set(this.goalKey(goal.groupId, goal.userId, goal.goalId), goal);
  }

  async deleteGoal(groupId: string, userId: string, goalId: string): Promise<void> {
    this.goals.delete(this.goalKey(groupId, userId, goalId));
  }

  async listGoals(groupId: string, userId: string): Promise<Goal[]> {
    const prefix = `${groupUserKey(groupId, userId)}#`;
    return [...this.goals.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, g]) => g)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  private completionKey(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
    localDate: string,
    goalId: string,
  ): string {
    return `${groupUserWeekKey(groupId, userId, weekStartDateValue)}#${completionSortKey(localDate, goalId)}`;
  }

  async getCompletion(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
    localDate: string,
    goalId: string,
  ): Promise<Completion | null> {
    return (
      this.completions.get(
        this.completionKey(groupId, userId, weekStartDateValue, localDate, goalId),
      ) ?? null
    );
  }

  async putCompletion(
    completion: Completion,
  ): Promise<{ created: boolean; completion: Completion }> {
    const key = this.completionKey(
      completion.groupId,
      completion.userId,
      completion.weekStartDate,
      completion.localDate,
      completion.goalId,
    );
    const existing = this.completions.get(key);
    if (existing) {
      return { created: false, completion: existing };
    }
    this.completions.set(key, completion);
    return { created: true, completion };
  }

  async deleteCompletion(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
    localDate: string,
    goalId: string,
  ): Promise<boolean> {
    return this.completions.delete(
      this.completionKey(groupId, userId, weekStartDateValue, localDate, goalId),
    );
  }

  async listCompletionsForWeek(
    groupId: string,
    userId: string,
    weekStartDateValue: string,
  ): Promise<Completion[]> {
    const prefix = `${groupUserWeekKey(groupId, userId, weekStartDateValue)}#`;
    return [...this.completions.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, c]) => c)
      .sort((a, b) => a.localDate.localeCompare(b.localDate) || a.goalId.localeCompare(b.goalId));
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
      const next = weekStartDate(cursor, weekStartsOn);
      // advance day by day
      const [y, m, d] = cursor.split('-').map(Number);
      const date = new Date(Date.UTC(y!, m! - 1, d! + 1));
      cursor = date.toISOString().slice(0, 10);
      void next;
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
    return (
      this.snapshots.get(`${groupWeekKey(groupId, weekStartDateValue)}#${userId}`) ?? null
    );
  }

  async putWeeklySnapshot(snapshot: WeeklySnapshot): Promise<void> {
    this.snapshots.set(
      `${groupWeekKey(snapshot.groupId, snapshot.weekStartDate)}#${snapshot.userId}`,
      snapshot,
    );
  }

  async getInvitation(invitationId: string): Promise<Invitation | null> {
    return this.invitations.get(invitationId) ?? null;
  }

  async getInvitationByTokenHash(tokenHash: string): Promise<Invitation | null> {
    const id = this.invitationsByHash.get(tokenHash);
    if (!id) return null;
    return this.invitations.get(id) ?? null;
  }

  async putInvitation(invitation: Invitation): Promise<void> {
    this.invitations.set(invitation.invitationId, invitation);
    this.invitationsByHash.set(invitation.tokenHash, invitation.invitationId);
  }

  async putNotificationDelivery(
    delivery: NotificationDelivery,
  ): Promise<{ created: boolean }> {
    const key = `${delivery.deliveryKey}#${delivery.attempt}`;
    if (this.deliveries.has(key) || [...this.deliveries.values()].some(
      (d) => d.deliveryKey === delivery.deliveryKey && d.status === 'sent',
    )) {
      return { created: false };
    }
    this.deliveries.set(key, delivery);
    return { created: true };
  }

  private entryKey(groupId: string, userId: string, goalId: string, entryId: string): string {
    return `${groupId}#${userId}#${goalId}#${entryId}`;
  }

  async putQuantityEntry(entry: QuantityEntry): Promise<void> {
    this.entries.set(this.entryKey(entry.groupId, entry.userId, entry.goalId, entry.entryId), entry);
  }

  async getQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string) {
    return this.entries.get(this.entryKey(groupId, userId, goalId, entryId)) ?? null;
  }

  async deleteQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string) {
    this.entries.delete(this.entryKey(groupId, userId, goalId, entryId));
  }

  async listQuantityEntries(groupId: string, userId: string, goalId: string, from: string, to: string) {
    return [...this.entries.values()]
      .filter(
        (e) =>
          e.groupId === groupId &&
          e.userId === userId &&
          e.goalId === goalId &&
          e.localDate >= from &&
          e.localDate <= to,
      )
      .sort((a, b) => a.entryId.localeCompare(b.entryId));
  }

  async putGoalPlan(plan: GoalPlan): Promise<void> {
    this.plans.set(`${plan.userId}#${plan.weekStartDate}#${plan.groupId}#${plan.goalId}`, plan);
  }

  async deleteGoalPlan(userId: string, weekStartDate: string, groupId: string, goalId: string) {
    this.plans.delete(`${userId}#${weekStartDate}#${groupId}#${goalId}`);
  }

  async listGoalPlans(userId: string, weekStartDate: string) {
    return [...this.plans.values()].filter((p) => p.userId === userId && p.weekStartDate === weekStartDate);
  }

  async putGoalSnooze(snooze: GoalSnooze): Promise<void> {
    this.snoozes.set(`${snooze.userId}#${snooze.groupId}#${snooze.goalId}`, snooze);
  }

  async deleteGoalSnooze(userId: string, groupId: string, goalId: string) {
    this.snoozes.delete(`${userId}#${groupId}#${goalId}`);
  }

  async listGoalSnoozes(userId: string) {
    return [...this.snoozes.values()].filter((s) => s.userId === userId);
  }

  async getSlackLink(userId: string) {
    return this.slackLinks.get(userId) ?? null;
  }

  async getSlackLinkBySlackUser(teamId: string, slackUserId: string) {
    return [...this.slackLinks.values()].find((l) => l.teamId === teamId && l.slackUserId === slackUserId) ?? null;
  }

  async putSlackLink(link: SlackLink): Promise<void> {
    this.slackLinks.set(link.userId, link);
  }

  async deleteSlackLink(link: SlackLink): Promise<void> {
    this.slackLinks.delete(link.userId);
  }

  async listSlackLinks() {
    return [...this.slackLinks.values()];
  }

  async putSlackLinkCode(code: SlackLinkCode): Promise<void> {
    this.slackCodes.set(code.codeHash, code);
  }

  async takeSlackLinkCode(codeHash: string) {
    const code = this.slackCodes.get(codeHash) ?? null;
    this.slackCodes.delete(codeHash);
    return code;
  }

  async listAllActiveMemberships() {
    return [...this.memberships.values()].filter((m) => m.status === 'active');
  }
}
