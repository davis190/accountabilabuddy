import type {
  AwayDay,
  Completion,
  Goal,
  GoalPlan,
  GoalSnooze,
  Group,
  Invitation,
  Membership,
  NotificationDelivery,
  QuantityEntry,
  SlackLink,
  SlackLinkCode,
  User,
  WeeklySnapshot,
} from '@accountabilabuddy/shared';

export interface Store {
  getUser(userId: string): Promise<User | null>;
  putUser(user: User): Promise<void>;
  deleteUser(userId: string): Promise<void>;

  getAwayDay(userId: string, localDate: string): Promise<AwayDay | null>;
  putAwayDay(away: AwayDay): Promise<void>;
  deleteAwayDay(userId: string, localDate: string): Promise<boolean>;
  listAwayDaysInRange(userId: string, from: string, to: string): Promise<AwayDay[]>;

  getGroup(groupId: string): Promise<Group | null>;
  putGroup(group: Group): Promise<void>;
  deleteGroup(groupId: string): Promise<void>;

  getMembership(groupId: string, userId: string): Promise<Membership | null>;
  putMembership(membership: Membership): Promise<void>;
  listMembershipsByUser(userId: string): Promise<Membership[]>;
  listMembershipsByGroup(groupId: string): Promise<Membership[]>;

  getGoal(groupId: string, userId: string, goalId: string): Promise<Goal | null>;
  putGoal(goal: Goal): Promise<void>;
  deleteGoal(groupId: string, userId: string, goalId: string): Promise<void>;
  listGoals(groupId: string, userId: string): Promise<Goal[]>;

  getCompletion(
    groupId: string,
    userId: string,
    weekStartDate: string,
    localDate: string,
    goalId: string,
  ): Promise<Completion | null>;
  putCompletion(completion: Completion): Promise<{ created: boolean; completion: Completion }>;
  deleteCompletion(
    groupId: string,
    userId: string,
    weekStartDate: string,
    localDate: string,
    goalId: string,
  ): Promise<boolean>;
  listCompletionsForWeek(
    groupId: string,
    userId: string,
    weekStartDate: string,
  ): Promise<Completion[]>;
  listCompletionsInRange(
    groupId: string,
    userId: string,
    from: string,
    to: string,
    weekStartsOn: import('@accountabilabuddy/shared').Weekday,
  ): Promise<Completion[]>;

  getWeeklySnapshot(
    groupId: string,
    weekStartDate: string,
    userId: string,
  ): Promise<WeeklySnapshot | null>;
  putWeeklySnapshot(snapshot: WeeklySnapshot): Promise<void>;

  getInvitation(invitationId: string): Promise<Invitation | null>;
  getInvitationByTokenHash(tokenHash: string): Promise<Invitation | null>;
  putInvitation(invitation: Invitation): Promise<void>;

  /** Entry ids start with their localDate, so they sort and range-query by date. */
  putQuantityEntry(entry: QuantityEntry): Promise<void>;
  getQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string): Promise<QuantityEntry | null>;
  deleteQuantityEntry(groupId: string, userId: string, goalId: string, entryId: string): Promise<void>;
  listQuantityEntries(
    groupId: string,
    userId: string,
    goalId: string,
    from: string,
    to: string,
  ): Promise<QuantityEntry[]>;

  putGoalPlan(plan: GoalPlan): Promise<void>;
  deleteGoalPlan(userId: string, weekStartDate: string, groupId: string, goalId: string): Promise<void>;
  listGoalPlans(userId: string, weekStartDate: string): Promise<GoalPlan[]>;
  putGoalSnooze(snooze: GoalSnooze): Promise<void>;
  deleteGoalSnooze(userId: string, groupId: string, goalId: string): Promise<void>;
  listGoalSnoozes(userId: string): Promise<GoalSnooze[]>;

  getSlackLink(userId: string): Promise<SlackLink | null>;
  getSlackLinkBySlackUser(teamId: string, slackUserId: string): Promise<SlackLink | null>;
  putSlackLink(link: SlackLink): Promise<void>;
  deleteSlackLink(link: SlackLink): Promise<void>;
  listSlackLinks(): Promise<SlackLink[]>;
  putSlackLinkCode(code: SlackLinkCode): Promise<void>;
  /** Returns and deletes the code (single use). */
  takeSlackLinkCode(codeHash: string): Promise<SlackLinkCode | null>;

  /** Every active membership (scheduler only; small deployment, so a scan is fine). */
  listAllActiveMemberships(): Promise<Membership[]>;

  putNotificationDelivery(
    delivery: NotificationDelivery,
  ): Promise<{ created: boolean }>;

  /** Test helper */
  reset?(): Promise<void>;
}
