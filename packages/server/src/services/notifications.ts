import {
  jobs,
  notificationDeliveries,
  notificationPreferences,
  notifications,
  type PgDb,
  type PgTransaction,
  users,
} from "@kuintessence/db";
import { AppError, ErrorCode } from "@kuintessence/shared";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { WebhookDispatcher } from "./metering-webhook";

type Notice = typeof notifications.$inferSelect;
type Preferences = typeof notificationPreferences.$inferSelect;
type Event = Pick<Notice, "userId" | "orgId" | "eventKey" | "kind" | "message">;

export async function enqueueNotification(
  tx: PgTransaction,
  event: Event,
  options: { inboxOnly?: boolean; requiredWebhook?: string } = {},
) {
  const [notice] = await tx
    .insert(notifications)
    .values(event)
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  if (!notice || options.inboxOnly) return;
  const [preferences] = await tx
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, event.userId))
    .for("share");
  if (options.requiredWebhook && options.requiredWebhook !== preferences?.webhookUrl)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Milestone URL must match your configured notification webhook",
      400,
    );
  const channels: Array<"email" | "webhook"> = [];
  if (preferences?.emailEnabled) channels.push("email");
  if (preferences?.webhookUrl) channels.push("webhook");
  if (channels.length)
    await tx
      .insert(notificationDeliveries)
      .values(channels.map((channel) => ({ notificationId: notice.id, channel })));
}

export class NotificationService {
  constructor(
    private readonly db: PgDb,
    private readonly webhook: Pick<WebhookDispatcher, "send">,
    private readonly email?: (recipient: string, notice: Notice) => Promise<void>,
  ) {}

  async unreadCount(userId: string) {
    const [row] = await this.db
      .select({ total: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return row?.total ?? 0;
  }

  async inbox(userId: string, offset: number, unreadOnly = false) {
    const pageSize = 25;
    const rows = await this.db
      .select({
        id: notifications.id,
        eventKey: notifications.eventKey,
        kind: notifications.kind,
        message: notifications.message,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          unreadOnly ? isNull(notifications.readAt) : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(pageSize + 1)
      .offset(offset);
    const items = rows.slice(0, pageSize).map(({ eventKey, ...notice }) => {
      // The event key is server-generated. A message can contain arbitrary workflow text.
      const [source, id] = eventKey.split(":", 2);
      const subjectId =
        source === notice.kind.split(".")[0] && z.string().uuid().safeParse(id).success ? id : null;
      return { ...notice, subjectId };
    });
    // Keep names out of webhook/email payloads. Only resolve the recipient's own jobs on this page.
    const jobIds = items.flatMap((item) =>
      item.kind.startsWith("job.") && item.subjectId ? [item.subjectId] : [],
    );
    const ownedJobs = jobIds.length
      ? await this.db
          .select({ id: jobs.id, name: jobs.name })
          .from(jobs)
          .where(and(eq(jobs.submittedBy, userId), inArray(jobs.id, jobIds)))
      : [];
    const names = new Map(ownedJobs.map((job) => [job.id, job.name]));
    return {
      items: items.map((item) => {
        const jobName = item.subjectId && item.kind.startsWith("job.") && names.get(item.subjectId);
        return jobName ? { ...item, jobName } : item;
      }),
      hasNext: rows.length > pageSize,
    };
  }

  async read(userId: string, id: string) {
    const [item] = await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .returning({ id: notifications.id });
    if (!item) throw new AppError(ErrorCode.NOT_FOUND, "Notification not found", 404);
  }

  async preferences(userId: string) {
    const [row] = await this.db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId));
    return {
      emailAvailable: Boolean(this.email),
      emailEnabled: row?.emailEnabled ?? false,
      webhookUrl: row?.webhookUrl ?? null,
    };
  }

  async configure(
    userId: string,
    input: { emailEnabled: boolean; webhookUrl: string | null; webhookSecret?: string },
  ) {
    if (input.emailEnabled && !this.email)
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Email delivery is not configured", 409);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
      const [prior] = await tx
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, userId))
        .for("update");
      const secret = input.webhookUrl
        ? (input.webhookSecret ??
          (prior?.webhookUrl === input.webhookUrl ? prior.webhookSecret : null))
        : null;
      if (input.webhookUrl && !secret)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "A signing secret is required for this webhook",
          400,
        );
      const values = {
        emailEnabled: input.emailEnabled,
        webhookUrl: input.webhookUrl,
        webhookSecret: secret,
      };
      await tx
        .insert(notificationPreferences)
        .values({ userId, ...values })
        .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });
      // Never redirect pending messages to a replacement endpoint.
      const changed: Array<"email" | "webhook"> = [];
      if (!input.emailEnabled) changed.push("email");
      if (prior?.webhookUrl !== input.webhookUrl || !input.webhookUrl) changed.push("webhook");
      for (const channel of changed)
        await tx.execute(sql`update ${notificationDeliveries} d set next_attempt_at = null from ${notifications} n
        where d.notification_id = n.id and n.user_id = ${userId} and d.channel = ${channel} and d.next_attempt_at is not null`);
    });
  }

  async deliverDue(now: () => Date = () => new Date()) {
    for (let i = 0; i < 25; i++) {
      const claim = await this.db.transaction(async (tx) => {
        const [pending] = await tx
          .select()
          .from(notificationDeliveries)
          .where(lte(notificationDeliveries.nextAttemptAt, now()))
          .orderBy(asc(notificationDeliveries.nextAttemptAt))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!pending) return null;
        const attempts = pending.attempts + 1;
        const key = and(
          eq(notificationDeliveries.notificationId, pending.notificationId),
          eq(notificationDeliveries.channel, pending.channel),
        );
        // Persist the attempt before sending so a crash preserves its retry delay and count.
        await tx
          .update(notificationDeliveries)
          .set({ attempts, nextAttemptAt: new Date(now().getTime() + 5 * 60_000) })
          .where(key);
        return { key, attempts, channel: pending.channel };
      });
      if (!claim) break;
      const { key, attempts, channel } = claim;
      await this.db.transaction(async (tx) => {
        const [item] = await tx
          .select({
            notice: notifications,
            recipient: users.email,
            suspended: users.suspended,
            preferences: notificationPreferences,
          })
          .from(notificationDeliveries)
          .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
          .innerJoin(users, eq(users.id, notifications.userId))
          .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
          .where(
            and(
              key,
              eq(notificationDeliveries.attempts, attempts),
              isNotNull(notificationDeliveries.nextAttemptAt),
            ),
          )
          .for("update", { of: notificationDeliveries });
        // A cancellation or a newer claim may have won before this transaction started.
        if (!item) return;
        let deliveredAt: Date | null = null;
        let nextAttemptAt: Date | null = null;
        if (attempts <= 12 && !item.suspended && item.preferences) {
          try {
            if (await this.send(channel, item.notice, item.recipient, item.preferences))
              deliveredAt = now();
          } catch {
            if (attempts < 12)
              nextAttemptAt = new Date(
                now().getTime() + Math.min(3_600_000, 30_000 * 2 ** (attempts - 1)),
              );
          }
        }
        // Keep this one row locked through the send so even a slow recipient has only one sender.
        await tx.update(notificationDeliveries).set({ deliveredAt, nextAttemptAt }).where(key);
      });
    }
  }

  private async send(
    channel: "email" | "webhook",
    notice: Notice,
    recipient: string,
    prefs: Preferences,
  ) {
    if (channel === "email") {
      if (!prefs.emailEnabled) return false;
      if (!this.email) throw new Error("Mail transport unavailable");
      await this.email(recipient, notice);
      return true;
    }
    if (!prefs.webhookUrl || !prefs.webhookSecret) return false;
    const result = await this.webhook.send(
      {
        id: notice.id,
        orgId: notice.orgId ?? "",
        url: prefs.webhookUrl,
        secret: prefs.webhookSecret,
        enabled: true,
        events: [notice.kind],
        failures: 0,
      },
      {
        event: notice.kind,
        orgId: notice.orgId ?? "",
        occurredAt: notice.createdAt,
        payload: { id: notice.id, message: notice.message },
      },
    );
    if (!result.ok) throw new Error("Webhook delivery failed");
    return true;
  }
}
