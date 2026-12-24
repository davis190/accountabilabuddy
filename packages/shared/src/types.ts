export type Weekday =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export type MembershipRole = 'owner' | 'member';
export type MembershipStatus = 'active' | 'left' | 'removed';
export type AccountStatus = 'active' | 'deleting' | 'deleted';
export type GroupStatus = 'active' | 'deleted';

export interface User {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  timezone: string;
  createdAt: string;
  updatedAt: string;
  accountStatus: AccountStatus;
  termsAcceptedAt?: string;
}

export interface Group {
  groupId: string;
  name: string;
  ownerUserId: string;
  weekStartsOn: Weekday;
  memberInviteEnabled: boolean;
  status: GroupStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface Membership {
  groupId: string;
  userId: string;
  role: MembershipRole;
  status: MembershipStatus;
  joinedAt: string;
  leftAt?: string;
  weeklyPointTarget: number;
  targetEffectiveAt: string;
  dailyReminderEnabled: boolean;
  dailyReminderLocalTime?: string;
  weeklyCheckInEnabled: boolean;
  weeklyCheckInDay?: Weekday;
  weeklyCheckInLocalTime?: string;
  timezone: string;
  lastUsedAt?: string;
  version: number;
}

export interface Goal {
  goalId: string;
  groupId: string;
  userId: string;
  name: string;
  icon?: string;
  description?: string;
  targetDaysPerWeek: number;
  activeFrom: string;
  archivedAt?: string;
  sortOrder: number;
  /** Optional amount tracking toward a period target (miles per year, pages per month…). */
  measure?: GoalMeasure;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/**
 * week = the group's week; month/year = calendar month/year (repeating) — or, with a start date, a month / a year
 * from it, repeating; custom = one fixed date range.
 */
export type MeasurePeriod = 'week' | 'month' | 'year' | 'custom';

export interface GoalMeasure {
  /** Plural unit as the member types it: "miles", "pages", "km". */
  unit: string;
  period: MeasurePeriod;
  /** Amount to reach within each period (or within the custom range). */
  targetAmount: number;
  /**
   * Custom: first day of the range (required). Week/month/year: optional day counting starts; amounts logged
   * before it are kept but not counted, charted or paced. Month/year periods then run from it and repeat (a year
   * from Jan 5 ends Jan 4; a month from Dec 24 ends Jan 23); weeks stay the group's weeks.
   */
  startDate?: string;
  /** Custom period only (inclusive). */
  endDate?: string;
}

/** One logged amount (a run of 4.2 miles). Several per day are allowed; each implies that day's check-off. */
export interface QuantityEntry {
  entryId: string;
  groupId: string;
  userId: string;
  goalId: string;
  localDate: string;
  amount: number;
  note?: string;
  source?: 'web' | 'slack';
  createdAt: string;
  updatedAt: string;
}

/** Days a member said they'll do a goal in one week ("I'll run Wed and Fri"). Replaces the default ask rule. */
export interface GoalPlan {
  userId: string;
  groupId: string;
  goalId: string;
  weekStartDate: string;
  plannedDates: string[];
  note?: string;
  source: 'slack' | 'web';
  updatedAt: string;
}

/** "Don't ask me about X until <date>": no check-in question before `until` (exclusive). */
export interface GoalSnooze {
  userId: string;
  groupId: string;
  goalId: string;
  until: string;
  note?: string;
  updatedAt: string;
}

/** A member's linked Slack account and bot preferences (one workspace, one private channel per member). */
export interface SlackLink {
  userId: string;
  teamId: string;
  slackUserId: string;
  channelId?: string;
  checkInEnabled: boolean;
  /** HH:MM in the member's timezone. */
  checkInLocalTime: string;
  weeklyRecapEnabled: boolean;
  paused: boolean;
  linkedAt: string;
  updatedAt: string;
}

export interface SlackLinkCode {
  codeHash: string;
  userId: string;
  expiresAt: string;
  ttl: number;
}

export interface Completion {
  completionId: string;
  groupId: string;
  userId: string;
  goalId: string;
  localDate: string;
  weekStartDate: string;
  createdAt: string;
  updatedAt: string;
}

/** Per-person Away day — blocks check-offs and proportionally lowers that week's targets. */
export interface AwayDay {
  userId: string;
  localDate: string;
  createdAt: string;
}

export interface WeeklySnapshot {
  groupId: string;
  weekStartDate: string;
  userId: string;
  weeklyPointTargetSnapshot: number;
  points: number;
  goalTargetSnapshot: Record<string, number>;
  lastRecalculatedAt: string;
  version: number;
}

export interface Invitation {
  invitationId: string;
  groupId: string;
  tokenHash: string;
  createdBy: string;
  expiresAt: string;
  maxUses: number;
  useCount: number;
  revokedAt?: string;
  createdAt: string;
  ttl?: number;
}

export interface NotificationDelivery {
  deliveryKey: string;
  attempt: number;
  status: 'pending' | 'sent' | 'failed' | 'suppressed';
  sesMessageId?: string;
  scheduledFor: string;
  sentAt?: string;
  errorCode?: string;
  createdAt: string;
  ttl?: number;
}

export interface MemberWeekSummary {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  pointsEarned: number;
  weeklyPointTarget: number;
  progressPercent: number;
  position: number;
  tied: boolean;
  statusLabel: 'On track' | 'Target reached' | 'Keep going';
  awayDates?: string[];
  goalProgress: Array<{
    goalId: string;
    name: string;
    icon?: string;
    completedDays: number;
    targetDays: number;
    unit?: string;
    weekAmount?: number;
  }>;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  requestId: string;
  fields?: Record<string, string>;
}

export const SAFE_GOAL_ICONS = [
  'run',
  'lift',
  'stretch',
  'walk',
  'bike',
  'swim',
  'yoga',
  'water',
  'veggie',
  'protein',
  'sleep',
  'read',
  'meditate',
  'journal',
  'cook',
] as const;

export type SafeGoalIcon = (typeof SAFE_GOAL_ICONS)[number];
