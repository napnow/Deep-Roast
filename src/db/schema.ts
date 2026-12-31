import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  check,
  uuid,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";
import type { MessageMetadata } from "@/types";

// ── LLM Config (single row) ──
export const llmConfig = pgTable(
  "llm_config",
  {
    id: integer("id").primaryKey().default(1),
    arkApiKey: text("ark_api_key").notNull().default(""),
    arkApiKeyCiphertext: text("ark_api_key_ciphertext"),
    arkApiKeyIv: text("ark_api_key_iv"),
    arkApiKeyAuthTag: text("ark_api_key_auth_tag"),
    baseUrl: text("base_url")
      .notNull()
      .default(""),
    textModel: text("text_model")
      .notNull()
      .default("doubao-seed-2-0-pro-260215"),
    imageModel: text("image_model")
      .notNull()
      .default("gpt-image-2"),
    imageSystemPrompt: text("image_system_prompt")
      .notNull()
      .default(""),
    assistantImagePrompt: text("assistant_image_prompt")
      .notNull()
      .default(""),
    /** 图推 / 反推提示词所用的视觉模型（可在设置页从 API 目录选择；空则回落 textModel） */
    reversePromptModel: text("reverse_prompt_model")
      .notNull()
      .default(""),
    /** 文生图提示词润色模型（空则回落 textModel；需为文本模型） */
    polishPromptModel: text("polish_prompt_model")
      .notNull()
      .default(""),
    // JSON 数组字符串：用户启用的模型 id 列表（设置页勾选，顶栏只显示这些）
    enabledTextModels: text("enabled_text_models")
      .notNull()
      .default(
        '["doubao-seed-2-0-pro-260215","doubao-seed-2-0-lite-260428","grok-4.20-fast"]',
      ),
    enabledImageModels: text("enabled_image_models")
      .notNull()
      .default(
        '["gpt-image-2","gpt-image-2.5-flare","gpt-image-2.5-sunburst"]',
      ),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    singleRowCheck: check("llm_config_single_row", sql`${table.id} = 1`),
  }),
);

// Multiple upstream channels may provide the same model id. The default
// binding is selected independently for text and image workloads.
export const llmChannels = pgTable(
  "llm_channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull().default(""),
    apiKey: text("api_key").notNull().default(""),
    apiKeyCiphertext: text("api_key_ciphertext"),
    apiKeyIv: text("api_key_iv"),
    apiKeyAuthTag: text("api_key_auth_tag"),
    enabled: integer("enabled").notNull().default(1),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    channelNameIndex: uniqueIndex("llm_channels_name_unique").on(table.name),
  }),
);

export const llmChannelModels = pgTable(
  "llm_channel_models",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => llmChannels.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    kind: text("kind").notNull(),
    enabled: integer("enabled").notNull().default(1),
    isDefault: integer("is_default").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    channelModelUnique: uniqueIndex(
      "llm_channel_models_channel_kind_model_unique",
    ).on(table.channelId, table.kind, table.modelId),
    defaultModelUnique: uniqueIndex(
      "llm_channel_models_default_kind_model_unique",
    )
      .on(table.kind, table.modelId)
      .where(sql`${table.isDefault} = 1`),
  }),
);

// Per-image credit cost for each normalized image model id.
export const imageModelCreditCosts = pgTable(
  "image_model_credit_costs",
  {
    modelId: text("model_id").primaryKey(),
    creditsPerImage: integer("credits_per_image").notNull().default(5),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    minimumCost: check(
      "image_model_credit_costs_credits_per_image_check",
      sql`${table.creditsPerImage} >= 1`,
    ),
  }),
);

// ── Site settings (single row): admin contact on login, etc. ──
export const siteSettings = pgTable(
  "site_settings",
  {
    id: integer("id").primaryKey().default(1),
    adminContactText: text("admin_contact_text").notNull().default(""),
    adminContactImagePath: text("admin_contact_image_path")
      .notNull()
      .default(""),
    /** 是否开放注册；关闭后 register API 与登录页注册入口不可用 */
    registrationEnabled: integer("registration_enabled").notNull().default(1), // 1=开 0=关
    /** 新用户注册赠送积分，允许为 0 */
    signupBonusCredits: integer("signup_bonus_credits")
      .notNull()
      .default(50),
    /** 同一 IP 是否只能注册一个账号（1=开 0=关） */
    registrationIpLimitEnabled: integer("registration_ip_limit_enabled")
      .notNull()
      .default(1),
    /** 被三天清理后同 IP 重注册时，是否降低新用户奖励（1=开 0=关） */
    repeatRegistrationLimitEnabled: integer(
      "repeat_registration_limit_enabled",
    )
      .notNull()
      .default(1),
    /** 清理后识别同 IP 重注册的天数 */
    repeatRegistrationWindowDays: integer("repeat_registration_window_days")
      .notNull()
      .default(30),
    /** 受限重注册账号的注册赠送积分 */
    repeatRegistrationSignupBonus: integer("repeat_registration_signup_bonus")
      .notNull()
      .default(0),
    /** 受限重注册账号的每日签到积分 */
    repeatRegistrationCheckinReward: integer(
      "repeat_registration_checkin_reward",
    )
      .notNull()
      .default(10),
    /** 受限账号作为邀请人在受限期内获得的邀请奖励 */
    repeatRegistrationInvitationReward: integer(
      "repeat_registration_invitation_reward",
    )
      .notNull()
      .default(0),
    /** 普通用户生图总开关；管理员不受影响 */
    imageGenerationEnabled: integer("image_generation_enabled")
      .notNull()
      .default(1),
    /** 每日签到奖励积分，允许为 0 */
    checkinReward: integer("checkin_reward").notNull().default(50),
    /** 打赏功能开关（1=开 0=关）；关闭后用户端打赏入口隐藏 */
    donationEnabled: integer("donation_enabled").notNull().default(1),
    /** 打赏收款码图片路径（public/uploads/donation/ 下） */
    donationImagePath: text("donation_image_path").notNull().default(""),
    /** 打赏弹窗展示的自定义文案，空则显示默认文案 */
    donationText: text("donation_text").notNull().default(""),
    /** 画廊作品保留天数：到期自动从画廊下架（0=关闭）；图片本身保留在作者图库 */
    galleryRetentionDays: integer("gallery_retention_days")
      .notNull()
      .default(0),
    /** 邀请功能开关（1=开 0=关） */
    invitationEnabled: integer("invitation_enabled").notNull().default(1),
    /** 每次成功邀请奖励积分，允许为 0 */
    invitationReward: integer("invitation_reward").notNull().default(200),
    /** 被邀请人成功注册时获得的额外积分，允许为 0 */
    invitationInviteeReward: integer("invitation_invitee_reward")
      .notNull()
      .default(50),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    singleRowCheck: check("site_settings_single_row", sql`${table.id} = 1`),
    galleryRetentionDaysRange: check(
      "site_settings_gallery_retention_days_range",
      sql`${table.galleryRetentionDays} >= 0 and ${table.galleryRetentionDays} <= 3650`,
    ),
    signupBonusCreditsNonNegative: check(
      "site_settings_signup_bonus_credits_non_negative",
      sql`${table.signupBonusCredits} >= 0`,
    ),
    invitationRewardNonNegative: check(
      "site_settings_invitation_reward_non_negative",
      sql`${table.invitationReward} >= 0`,
    ),
    invitationInviteeRewardNonNegative: check(
      "site_settings_invitation_invitee_reward_non_negative",
      sql`${table.invitationInviteeReward} >= 0`,
    ),
    checkinRewardNonNegative: check(
      "site_settings_checkin_reward_non_negative",
      sql`${table.checkinReward} >= 0`,
    ),
    repeatRegistrationWindowDaysRange: check(
      "site_settings_repeat_registration_window_days_range",
      sql`${table.repeatRegistrationWindowDays} BETWEEN 1 AND 365`,
    ),
    repeatRegistrationSignupBonusNonNegative: check(
      "site_settings_repeat_registration_signup_bonus_non_negative",
      sql`${table.repeatRegistrationSignupBonus} >= 0`,
    ),
    repeatRegistrationCheckinRewardNonNegative: check(
      "site_settings_repeat_registration_checkin_reward_non_negative",
      sql`${table.repeatRegistrationCheckinReward} >= 0`,
    ),
    repeatRegistrationInvitationRewardNonNegative: check(
      "site_settings_repeat_registration_invitation_reward_non_negative",
      sql`${table.repeatRegistrationInvitationReward} >= 0`,
    ),
  }),
);

// ── Users ──
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
  role: text("role").notNull().default("user"), // 'user' | 'admin'
  credits: integer("credits").notNull().default(50), // 积分余额（新用户注册赠送 50）
  /** active | banned */
  status: text("status").notNull().default("active"),
  /** 永久保号：不参与管理员的三天未使用账号清理 */
  cleanupProtected: boolean("cleanup_protected").default(false).notNull(),
  /** 重复注册受限奖励到期时间；为空表示正常奖励 */
  restrictedUntil: timestamp("restricted_until"),
  /** 注册地址的 HMAC，用于账号清理后的风险标记 */
  registrationIpHash: text("registration_ip_hash"),
  /** 普通用户固定邀请代码；管理员保持 NULL */
  inviteCode: text("invite_code").unique(),
  /** 升级前的长邀请码；保留用于兼容已经发出的邀请链接 */
  legacyInviteCode: text("legacy_invite_code"),
  /** 上次签到的 Asia/Shanghai 日历日 YYYY-MM-DD */
  lastCheckinOn: text("last_checkin_on"),
  createdAt: timestamp("created_at").defaultNow(),
  lastLoginAt: timestamp("last_login_at"),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  legacyInviteCodeUnique: uniqueIndex("users_legacy_invite_code_unique").on(
    table.legacyInviteCode,
  ).where(sql`${table.legacyInviteCode} IS NOT NULL`),
}));

// ── Site announcements ──
export const announcements = pgTable("announcements", {
  id: uuid("id").defaultRandom().primaryKey(),
  body: text("body").notNull(),
  imagePath: text("image_path"),
  pinned: boolean("pinned").default(false).notNull(),
  createdBy: uuid("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── 注册 IP 记录：单 IP 限注册一个账号（防批量注册） ──
export const registrationRecords = pgTable("registration_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** 注册时客户端 IP（nginx 反代时应配置 X-Forwarded-For 覆盖为真实地址） */
  ip: text("ip").notNull().unique(),
  username: text("username").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

// ── 清理后同 IP 重注册风险记录：账号删除后仍保留 ──
export const registrationRiskMarks = pgTable(
  "registration_risk_marks",
  {
    /** HMAC-SHA256(normalized IP)，不保存新增明文 IP */
    ipHash: text("ip_hash").primaryKey(),
    cleanupCount: integer("cleanup_count").notNull().default(1),
    lastCleanedAt: timestamp("last_cleaned_at").notNull().defaultNow(),
    restrictedUntil: timestamp("restricted_until").notNull(),
    lastUsername: text("last_username").notNull().default(""),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    restrictedUntilIdx: index(
      "registration_risk_marks_restricted_until_idx",
    ).on(table.restrictedUntil),
  }),
);

// ── 用户邀请关系：账号删除后保留用户名快照和奖励历史 ──
export const userInvitations = pgTable(
  "user_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    inviterId: uuid("inviter_id").references(() => users.id, {
      onDelete: "set null",
    }),
    inviteeId: uuid("invitee_id").references(() => users.id, {
      onDelete: "set null",
    }),
    inviterUsername: text("inviter_username").notNull(),
    inviteeUsername: text("invitee_username").notNull(),
    rewardAmount: integer("reward_amount").notNull().default(0),
    inviteeRewardAmount: integer("invitee_reward_amount")
      .notNull()
      .default(0),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    inviteeUnique: uniqueIndex("user_invitations_invitee_unique").on(
      table.inviteeId,
    ),
    rewardNonNegative: check(
      "user_invitations_reward_non_negative",
      sql`${table.rewardAmount} >= 0`,
    ),
  }),
);

// ── Conversations ──
export const conversations = pgTable("conversations", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull().default("新对话"),
  model: text("model").notNull().default("doubao-seed-2-0-pro-260215"),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  userUpdatedIdx: index("conversations_user_updated_idx").on(table.userId, table.updatedAt),
}));

// ── Messages ──
export const messages = pgTable("messages", {
  id: uuid("id").defaultRandom().primaryKey(),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // 'user' | 'assistant' | 'system'
  content: text("content").notNull(),
  metadata: jsonb("metadata")
    .$type<MessageMetadata>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  conversationCreatedIdx: index("messages_conversation_created_idx").on(
    table.conversationId,
    table.createdAt,
  ),
}));

// ── Image Generations ──
export const imageGenerations = pgTable("image_generations", {
  id: uuid("id").defaultRandom().primaryKey(),
  prompt: text("prompt").notNull(),
  model: text("model").notNull().default("gpt-image-2"),
  imageUrl: text("image_url").notNull(),
  storageKey: text("storage_key"),
  thumbStorageKey: text("thumb_storage_key"),
  sourceImageId: uuid("source_image_id"),
  versionGroupId: uuid("version_group_id"),
  sourceMode: text("source_mode").$type<"text" | "edit">(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  size: text("size").notNull().default("1024x1024"),
  createdAt: timestamp("created_at").defaultNow(),
  /** 画廊：作者手动发布的时刻；null = 未发布 */
  publishedAt: timestamp("published_at"),
  /** 管理员下架时刻；与 publishedAt 组合表达状态 */
  takedownAt: timestamp("takedown_at"),
  takedownBy: uuid("takedown_by").references(() => users.id, {
    onDelete: "set null",
  }),
  takedownReason: text("takedown_reason"),
  /** 到期自动下架的时刻；与 takedown_at 区分（后者是人工下架，带审核锁） */
  autoRetiredAt: timestamp("auto_retired_at"),
}, (table) => ({
  userCreatedIdx: index("image_generations_user_created_idx").on(
    table.userId,
    table.createdAt,
  ),
  publishedIdx: index("image_generations_published_idx")
    .on(table.publishedAt, table.id)
    .where(sql`${table.publishedAt} is not null`),
  userVersionGroupIdx: index("image_generations_user_version_group_idx").on(
    table.userId,
    sql`coalesce(${table.versionGroupId}, ${table.id})`,
    sql`coalesce(${table.createdAt}, timestamp '1970-01-01 00:00:00') desc`,
    sql`${table.id} desc`,
  ),
  sourceNotSelf: check(
    "image_generations_source_not_self",
    sql`${table.sourceImageId} is null or ${table.sourceImageId} <> ${table.id}`,
  ),
  sourceModeValid: check(
    "image_generations_source_mode_valid",
    sql`${table.sourceMode} is null or ${table.sourceMode} in ('text', 'edit')`,
  ),
}));

// One layout per account. Revision is incremented atomically on every save.
export const imageCanvasLayouts = pgTable("image_canvas_layouts", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull().default(1),
  nodes: jsonb("nodes").$type<Array<
    | { id: string; kind?: "image"; x: number; y: number }
    | { id: string; kind: "text"; x: number; y: number; text: string }
  >>().notNull().default([]),
  connections: jsonb("connections").$type<Array<{ id: string; source: string; target: string }>>().notNull().default([]),
  hiddenIds: jsonb("hidden_ids").$type<string[]>().notNull().default([]),
  viewport: jsonb("viewport").$type<{ x: number; y: number; zoom: number }>().notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ── 图生图风格预设（管理端维护，published=1 才对普通用户可见） ──
export const styles = pgTable("styles", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** 风格标识（英文小写连字符），前端用作风格 id，如 "zine" */
  styleKey: text("style_key").notNull().unique(),
  /** 显示名称，如 "极简 Zine 海报" */
  label: text("label").notNull(),
  /** 风格规则文本，拼接在用户描述前，含 {color}/{texture} 槽位 */
  prefix: text("prefix").notNull(),
  /** 可选强调色（JSON 数组字符串，如 ["cobalt-blue"]） */
  colors: text("colors").notNull().default("[]"),
  /** 可选纹理（JSON 数组字符串） */
  textures: text("textures").notNull().default("[]"),
  /** 1=对普通用户公开（上架） 0=仅管理端测试可见（下架） */
  published: integer("published").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ── Credit Transactions ──
export const creditTransactions = pgTable(
  "credit_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // 'checkin' | 'recharge' | 'admin_grant' | 'admin_deduct' | 'consume' | 'signup_bonus' | 'invite_reward' | 'invitee_reward'
    amount: integer("amount").notNull(), // 正=增加, 负=扣除
    balanceAfter: integer("balance_after").notNull(),
    planId: text("plan_id"), // 充值档位, 仅 type=recharge 时
    note: text("note"), // 管理员备注
    /** 预扣交易 ID；退款使用唯一约束实现数据库级幂等 */
    reservationId: uuid("reservation_id"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userCreatedIdx: index("credit_transactions_user_created_idx").on(table.userId, table.createdAt),
    reservationIdUnique: uniqueIndex(
      "credit_transactions_reservation_id_unique",
    ).on(table.reservationId),
  }),
);

// ── Durable request idempotency ──
export const requestIdempotency = pgTable(
  "request_idempotency",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    leaseToken: uuid("lease_token").defaultRandom().notNull(),
    status: text("status").notNull().default("processing"),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => ({
    userScopeKeyUnique: uniqueIndex("request_idempotency_user_scope_key").on(
      table.userId,
      table.scope,
      table.key,
    ),
    expiresAtIdx: index("request_idempotency_expires_at_idx").on(
      table.expiresAt,
    ),
  }),
);

// ── API Keys（中转）──
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** 展示名（用户备注用途） */
  name: text("name").notNull().default(""),
  /** key 的 SHA-256 哈希（明文只在创建时展示一次） */
  keyHash: text("key_hash").notNull().unique(),
  /** 前缀（用于列表展示，如 sk-dr-a1b2…） */
  keyPrefix: text("key_prefix").notNull(),
  /** AES-256-GCM 密文；旧 Key 为空 */
  keyCiphertext: text("key_ciphertext"),
  /** AES-256-GCM 初始化向量；旧 Key 为空 */
  keyIv: text("key_iv"),
  /** AES-256-GCM 认证标签；旧 Key 为空 */
  keyAuthTag: text("key_auth_tag"),
  /** active | disabled */
  status: text("status").notNull().default("active"),
  usageCount: integer("usage_count").notNull().default(0),
  creditsConsumed: integer("credits_consumed").notNull().default(0),
  lastUsedAt: timestamp("last_used_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  userStatusIdx: index("api_keys_user_status_idx").on(table.userId, table.status),
}));

// ── Cards（卡片功能）──
export const cards = pgTable("cards", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("未命名卡片"),
  config: jsonb("config").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// 画廊点赞：主键天然防重复，图片或用户删除时级联清掉
export const galleryLikes = pgTable("gallery_likes", {
  imageId: uuid("image_id")
    .notNull()
    .references(() => imageGenerations.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // 主键 (image_id, user_id) 的前缀已经覆盖「按图片统计/按人查」的查询，不再单建 image_id 索引
  pk: primaryKey({ columns: [table.imageId, table.userId] }),
}));
