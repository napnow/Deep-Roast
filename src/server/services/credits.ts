import { db } from "@/db";
import { users, creditTransactions, requestIdempotency } from "@/db/schema";
import { eq, desc, sql, and, gt, type SQL } from "drizzle-orm";
import { CREDIT_PER_IMAGE, CHECKIN_REWARD } from "@/types";
import { ApiError } from "@/server/http";
import { shanghaiToday } from "@/lib/shanghai-date";
import { getRegistrationBenefitSettings } from "@/server/services/site-settings";
import { resolveCheckinReward } from "@/server/services/registration-benefits";

export async function getUserCredits(userId: string): Promise<number> {
  const [user] = await db
    .select({ credits: users.credits })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new ApiError("用户不存在", 404);
  return user.credits;
}

export async function getUserRow(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new ApiError("用户不存在", 404);
  return user;
}

export async function assertEnoughCredits(
  userId: string,
  cost = CREDIT_PER_IMAGE,
): Promise<void> {
  const credits = await getUserCredits(userId);
  if (credits < cost) {
    throw new ApiError(
      "积分不足，请先签到或联系管理员",
      402,
      "INSUFFICIENT_CREDITS",
    );
  }
}

export function assertCreditAmount(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ApiError("积分金额必须是正整数", 400, "INVALID_CREDIT_AMOUNT");
  }
}

const REFUND_ALREADY_APPLIED = Symbol("refund-already-applied");
const REQUEST_UUID_PREFIX_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::|$)/i;

export function extractIdempotencyRequestId(
  value?: string,
): string | undefined {
  if (!value) return undefined;
  const match = REQUEST_UUID_PREFIX_RE.exec(value.trim());
  return match ? match[1] : undefined;
}

function removePendingReservationBodySql(txId: string): SQL {
  return sql`CASE
    WHEN EXISTS (
      SELECT 1
      FROM jsonb_array_elements(coalesce(${requestIdempotency.responseBody}->'pendingReservations', '[]'::jsonb)) AS elem
      WHERE elem->>'txId' <> ${txId}::text
    )
    THEN jsonb_set(
      coalesce(${requestIdempotency.responseBody}, '{}'::jsonb),
      '{pendingReservations}',
      (
        SELECT jsonb_agg(elem)
        FROM jsonb_array_elements(coalesce(${requestIdempotency.responseBody}->'pendingReservations', '[]'::jsonb)) AS elem
        WHERE elem->>'txId' <> ${txId}::text
      )
    )
    ELSE coalesce(${requestIdempotency.responseBody}, '{}'::jsonb) - 'pendingReservations'
  END`;
}

function staleIdempotencyRequestError(): ApiError {
  return new ApiError(
    "先前的同 ID 请求已超时，请使用新的请求 ID 重试",
    409,
    "IDEMPOTENCY_STALE_REQUEST",
  );
}

async function consumeCreditOperation(
  userId: string,
  amount: number,
  note: string,
  requestId?: string,
): Promise<{ balance: number; transactionId: string }> {
  assertCreditAmount(amount);
  const validRequestId = extractIdempotencyRequestId(requestId);
  return db.transaction(async (tx) => {
    const now = new Date();
    // 原子扣减：UPDATE ... SET credits = credits - amount WHERE credits >= amount。
    // 避免并发请求 check-then-act 绕过余额限制（超扣 / 负余额）。
    const rows = await tx
      .update(users)
      .set({
        credits: sql`${users.credits} - ${amount}`,
        updatedAt: now,
      })
      .where(and(eq(users.id, userId), sql`${users.credits} >= ${amount}`))
      .returning({ id: users.id, credits: users.credits });

    const row = rows[0];
    if (!row) {
      throw new ApiError(
        "积分不足，请先签到或联系管理员",
        402,
        "INSUFFICIENT_CREDITS",
      );
    }

    const [transaction] = await tx
      .insert(creditTransactions)
      .values({
        userId,
        type: "consume",
        amount: -amount,
        balanceAfter: row.credits,
        note,
      })
      .returning({ id: creditTransactions.id });
    if (!transaction) throw new ApiError("积分流水写入失败", 500);

    if (validRequestId) {
      const updated = await tx
        .update(requestIdempotency)
        .set({
          responseBody: sql`jsonb_set(
            coalesce(${requestIdempotency.responseBody}, '{}'::jsonb),
            '{pendingReservations}',
            coalesce(${requestIdempotency.responseBody}->'pendingReservations', '[]'::jsonb)
              || jsonb_build_array(jsonb_build_object(
                   'txId', ${transaction.id}::text,
                   'amount', ${amount}::int,
                   'settled', false
                 ))
          )`,
          updatedAt: now,
        })
        .where(
          and(
            eq(requestIdempotency.id, validRequestId),
            eq(requestIdempotency.userId, userId),
            eq(requestIdempotency.status, "processing"),
            gt(requestIdempotency.expiresAt, now),
          ),
        )
        .returning({ id: requestIdempotency.id });
      if (updated.length === 0) {
        throw staleIdempotencyRequestError();
      }
    }

    return { balance: row.credits, transactionId: transaction.id };
  });
}

export async function consumeCredits(
  userId: string,
  amount: number,
  note: string,
): Promise<number> {
  const result = await consumeCreditOperation(userId, amount, note);
  return result.balance;
}

export async function refundCredits(
  userId: string,
  amount: number,
  note: string,
  reservationId?: string,
  requestId?: string,
): Promise<number> {
  assertCreditAmount(amount);
  const validRequestId = extractIdempotencyRequestId(requestId);
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const rows = await tx
        .update(users)
        .set({
          credits: sql`${users.credits} + ${amount}`,
          updatedAt: now,
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id, credits: users.credits });
      const row = rows[0];
      if (!row) throw new ApiError("用户不存在", 404);

      const [transaction] = await tx
        .insert(creditTransactions)
        .values({
          userId,
          type: "refund",
          amount,
          balanceAfter: row.credits,
          note,
          reservationId,
        })
        .onConflictDoNothing({ target: creditTransactions.reservationId })
        .returning({ id: creditTransactions.id });
      if (!transaction && reservationId) throw REFUND_ALREADY_APPLIED;
      if (!transaction) throw new ApiError("积分流水写入失败", 500);

      if (validRequestId && reservationId) {
        await tx
          .update(requestIdempotency)
          .set({
            responseBody: removePendingReservationBodySql(reservationId),
            updatedAt: now,
          })
          .where(
            and(
              eq(requestIdempotency.id, validRequestId),
              eq(requestIdempotency.userId, userId),
            ),
          );
      }
      return row.credits;
    });
  } catch (error) {
    // The transaction is rolled back when a prior refund owns this reservation.
    // Returning the current balance makes retries safe even after an ambiguous
    // network failure following the original commit.
    if (error === REFUND_ALREADY_APPLIED) {
      if (validRequestId && reservationId) {
        await db
          .update(requestIdempotency)
          .set({
            responseBody: removePendingReservationBodySql(reservationId),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(requestIdempotency.id, validRequestId),
              eq(requestIdempotency.userId, userId),
            ),
          );
      }
      return getUserCredits(userId);
    }
    throw error;
  }
}

type CreditDbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface CreditReservation {
  refund(note: string): Promise<void>;
  settle?(tx?: CreditDbTransaction): Promise<void>;
}

export interface ReserveCreditsOptions {
  requestId?: string;
}

export function createCreditReservation(
  refundAction: (note: string) => Promise<void>,
): CreditReservation {
  let refundPromise: Promise<void> | null = null;
  let refunded = false;

  return {
    async refund(note: string) {
      if (refunded) return;

      if (!refundPromise) {
        refundPromise = refundAction(note)
          .then(() => {
            refunded = true;
          })
          .catch((error) => {
            refundPromise = null;
            throw error;
          });
      }

      await refundPromise;
    },
  };
}

export async function reserveCredits(
  userId: string,
  amount: number,
  debitNote: string,
  options?: ReserveCreditsOptions,
): Promise<CreditReservation> {
  const validRequestId = extractIdempotencyRequestId(options?.requestId);
  const debit = await consumeCreditOperation(
    userId,
    amount,
    debitNote,
    validRequestId,
  );
  const base = createCreditReservation((note) =>
    refundCredits(
      userId,
      amount,
      note,
      debit.transactionId,
      validRequestId,
    ).then(() => undefined),
  );
  return {
    ...base,
    async settle(tx?: CreditDbTransaction) {
      if (!validRequestId) return;
      const executor = tx ?? db;
      const now = new Date();
      const updated = await executor
        .update(requestIdempotency)
        .set({
          responseBody: removePendingReservationBodySql(debit.transactionId),
          updatedAt: now,
        })
        .where(
          and(
            eq(requestIdempotency.id, validRequestId),
            eq(requestIdempotency.userId, userId),
            eq(requestIdempotency.status, "processing"),
            gt(requestIdempotency.expiresAt, now),
            sql`EXISTS (
              SELECT 1
              FROM jsonb_array_elements(coalesce(${requestIdempotency.responseBody}->'pendingReservations', '[]'::jsonb)) AS elem
              WHERE elem->>'txId' = ${debit.transactionId}::text
            )`,
          ),
        )
        .returning({ id: requestIdempotency.id });
      if (updated.length === 0) {
        throw staleIdempotencyRequestError();
      }
    },
  };
}

/** 每日签到：仅普通用户，Asia/Shanghai 自然日一次 +动态签到奖励（原子防并发双签） */
export async function performCheckin(userId: string) {
  const user = await getUserRow(userId);

  if (user.status === "banned") {
    throw new ApiError("账号已被封禁", 403);
  }
  if (user.role !== "user") {
    throw new ApiError("管理员无需签到", 403);
  }

  const today = shanghaiToday();
  const reward = resolveCheckinReward(
    await getRegistrationBenefitSettings(),
    user.restrictedUntil,
  );

  return db.transaction(async (tx) => {
    const rows = await tx
      .update(users)
      .set({
        credits: sql`${users.credits} + ${reward}`,
        lastCheckinOn: today,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.id, userId),
          sql`COALESCE(${users.lastCheckinOn}, '') <> ${today}`,
        ),
      )
      .returning({ id: users.id, credits: users.credits });

    const row = rows[0];
    if (!row) {
      // 已被并发请求抢先签到，或今日已签
      throw new ApiError("今日已签到", 409);
    }

    await tx.insert(creditTransactions).values({
      userId,
      type: "checkin",
      amount: reward,
      balanceAfter: row.credits,
      note: `每日签到 ${today}`,
    });

    return {
      credits: row.credits,
      checkinOn: today,
      reward,
      todayChecked: true,
    };
  });
}

export function checkinStatusFromUser(user: {
  role: string;
  lastCheckinOn: string | null;
}, reward = CHECKIN_REWARD) {
  const today = shanghaiToday();
  const isUser = user.role === "user";
  return {
    eligible: isUser,
    todayChecked: isUser && user.lastCheckinOn === today,
    checkinOn: user.lastCheckinOn,
    reward,
    today,
  };
}

export async function adjustCredits(
  userId: string,
  amount: number,
  note?: string,
) {
  if (!amount || amount === 0) throw new ApiError("参数不完整", 400);

  const type = amount > 0 ? "admin_grant" : "admin_deduct";

  return db.transaction(async (tx) => {
    // 原子增减：余额不允许扣成负数
    const rows = await tx
      .update(users)
      .set({
        credits: sql`${users.credits} + ${amount}`,
        updatedAt: new Date(),
      })
      .where(
        and(eq(users.id, userId), sql`${users.credits} + ${amount} >= 0`),
      )
      .returning({ id: users.id, credits: users.credits });

    const row = rows[0];
    if (!row) {
      const [exists] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId));
      if (!exists) throw new ApiError("用户不存在", 404);
      throw new ApiError("积分不足，无法扣减", 400);
    }

    const [transaction] = await tx
      .insert(creditTransactions)
      .values({
        userId,
        type,
        amount,
        balanceAfter: row.credits,
        note: note || "",
      })
      .returning();

    return { balance: row.credits, transaction };
  });
}

export async function listUserTransactions(userId: string, limit = 50) {
  return db
    .select()
    .from(creditTransactions)
    .where(eq(creditTransactions.userId, userId))
    .orderBy(desc(creditTransactions.createdAt))
    .limit(limit);
}

export async function listAdminTransactions(opts: {
  userId?: string | null;
  type?: string | null;
}) {
  const conditions: SQL[] = [];
  if (opts.userId) conditions.push(eq(creditTransactions.userId, opts.userId));
  if (opts.type && opts.type !== "all") {
    conditions.push(eq(creditTransactions.type, opts.type));
  }

  const rows = await db
    .select({
      id: creditTransactions.id,
      userId: creditTransactions.userId,
      username: users.username,
      type: creditTransactions.type,
      amount: creditTransactions.amount,
      balanceAfter: creditTransactions.balanceAfter,
      planId: creditTransactions.planId,
      note: creditTransactions.note,
      createdAt: creditTransactions.createdAt,
    })
    .from(creditTransactions)
    .leftJoin(users, eq(creditTransactions.userId, users.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(creditTransactions.createdAt))
    .limit(200);

  const [stats] = await db
    .select({
      totalCheckinAmount: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'checkin' THEN ${creditTransactions.amount} ELSE 0 END), 0)::int`,
      totalConsumeAmount: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'consume' THEN ABS(${creditTransactions.amount}) ELSE 0 END), 0)::int`,
      totalSignupBonus: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'signup_bonus' THEN ${creditTransactions.amount} ELSE 0 END), 0)::int`,
      totalAdminGrant: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} = 'admin_grant' THEN ${creditTransactions.amount} ELSE 0 END), 0)::int`,
      // 兼容旧字段名（仪表盘迁移期）
      totalRechargeAmount: sql<number>`COALESCE(SUM(CASE WHEN ${creditTransactions.type} IN ('checkin', 'recharge') THEN ${creditTransactions.amount} ELSE 0 END), 0)::int`,
    })
    .from(creditTransactions);

  return { transactions: rows, stats };
}
