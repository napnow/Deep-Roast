import { eq } from "drizzle-orm";
import { db } from "@/db";
import { siteSettings } from "@/db/schema";
import { assertImageGenerationPolicy } from "./image-generation-access";
import { parseInvitationReward } from "./invitations";
import type { InvitationSettingsPatch } from "./invitation-settings-input";
import { parseCheckinReward } from "./checkin-settings-input";
import { parseSignupBonusCredits } from "./signup-bonus-settings-input";
import type { RepeatRegistrationSettingsPatch } from "./repeat-registration-settings-input";
import type { RegistrationBenefitSettings } from "./registration-benefits";
import { parseGalleryRetentionDays } from "./gallery-retention-input";
import { resetRetentionSweepClock } from "./gallery-retention-clock";
import { removeSiteAsset, saveSiteAsset } from "./site-assets";

async function ensureRow() {
  const rows = await db
    .select()
    .from(siteSettings)
    .where(eq(siteSettings.id, 1))
    .limit(1);
  if (rows[0]) return rows[0];
  const [row] = await db.insert(siteSettings).values({ id: 1 }).returning();
  return row!;
}

function mapSettings(row: typeof siteSettings.$inferSelect) {
  return {
    adminContactText: row.adminContactText ?? "",
    adminContactImagePath: row.adminContactImagePath ?? "",
    registrationEnabled: (row.registrationEnabled ?? 1) !== 0,
    registrationIpLimitEnabled: (row.registrationIpLimitEnabled ?? 1) !== 0,
    imageGenerationEnabled: (row.imageGenerationEnabled ?? 1) !== 0,
    signupBonusCredits: row.signupBonusCredits ?? 50,
    checkinReward: row.checkinReward ?? 50,
    donationEnabled: (row.donationEnabled ?? 1) !== 0,
    donationImagePath: row.donationImagePath ?? "",
    donationText: row.donationText ?? "",
    galleryRetentionDays: row.galleryRetentionDays ?? 0,
    invitationEnabled: (row.invitationEnabled ?? 1) !== 0,
    invitationReward: row.invitationReward ?? 200,
    invitationInviteeReward: row.invitationInviteeReward ?? 50,
    repeatRegistrationLimitEnabled:
      (row.repeatRegistrationLimitEnabled ?? 1) !== 0,
    repeatRegistrationWindowDays: row.repeatRegistrationWindowDays ?? 30,
    repeatRegistrationSignupBonus: row.repeatRegistrationSignupBonus ?? 0,
    repeatRegistrationCheckinReward:
      row.repeatRegistrationCheckinReward ?? 10,
    repeatRegistrationInvitationReward:
      row.repeatRegistrationInvitationReward ?? 0,
    updatedAt: row.updatedAt,
  };
}

export async function getSiteSettings() {
  const row = await ensureRow();
  return mapSettings(row);
}

export async function isRegistrationEnabled(): Promise<boolean> {
  const s = await getSiteSettings();
  return s.registrationEnabled;
}

/** 画廊作品保留天数；0 表示关闭自动下架 */
export async function getGalleryRetentionDays(): Promise<number> {
  const settings = await getSiteSettings();
  return settings.galleryRetentionDays;
}

export async function setGalleryRetentionDays(value: unknown) {
  const days = parseGalleryRetentionDays(value);
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ galleryRetentionDays: days, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  // 刚改完天数就允许下一轮扫描，管理员不用等到节流窗口结束
  resetRetentionSweepClock();
  return mapSettings(row!);
}

export async function getCheckinReward(): Promise<number> {
  const settings = await getSiteSettings();
  return settings.checkinReward;
}

/** 注册与签到奖励决策所需的设置快照 */
export async function getRegistrationBenefitSettings(): Promise<RegistrationBenefitSettings> {
  const settings = await getSiteSettings();
  return {
    repeatRegistrationLimitEnabled: settings.repeatRegistrationLimitEnabled,
    repeatRegistrationSignupBonus: settings.repeatRegistrationSignupBonus,
    repeatRegistrationCheckinReward: settings.repeatRegistrationCheckinReward,
    repeatRegistrationInvitationReward:
      settings.repeatRegistrationInvitationReward,
    signupBonusCredits: settings.signupBonusCredits,
    checkinReward: settings.checkinReward,
  };
}

export async function isImageGenerationEnabled(): Promise<boolean> {
  const settings = await getSiteSettings();
  return settings.imageGenerationEnabled;
}

export async function assertImageGenerationAllowed(
  role: string,
): Promise<void> {
  assertImageGenerationPolicy(role, await isImageGenerationEnabled());
}

export async function getPublicAdminContact() {
  const s = await getSiteSettings();
  return {
    text: s.adminContactText,
    imageUrl: s.adminContactImagePath ? s.adminContactImagePath : null,
    registrationEnabled: s.registrationEnabled,
  };
}

export async function updateAdminContactText(text: string) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ adminContactText: text, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setRegistrationEnabled(enabled: boolean) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({
      registrationEnabled: enabled ? 1 : 0,
      updatedAt: new Date(),
    })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setImageGenerationEnabled(enabled: boolean) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({
      imageGenerationEnabled: enabled ? 1 : 0,
      updatedAt: new Date(),
    })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setRegistrationIpLimitEnabled(enabled: boolean) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({
      registrationIpLimitEnabled: enabled ? 1 : 0,
      updatedAt: new Date(),
    })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function clearAdminContactImage() {
  const s = await getSiteSettings();
  const [row] = await db
    .update(siteSettings)
    .set({ adminContactImagePath: "", updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  await removeSiteAsset("contact", s.adminContactImagePath).catch((error) =>
    console.error("Failed to remove replaced contact image", error),
  );
  return mapSettings(row!);
}

export async function saveAdminContactImage(
  data: Buffer,
  mime: string,
): Promise<{ adminContactImagePath: string }> {
  await ensureRow();
  const prev = await getSiteSettings();
  const publicPath = await saveSiteAsset("contact", data, mime);
  try {
    await db
      .update(siteSettings)
      .set({ adminContactImagePath: publicPath, updatedAt: new Date() })
      .where(eq(siteSettings.id, 1));
  } catch (error) {
    await removeSiteAsset("contact", publicPath).catch(() => undefined);
    throw error;
  }
  await removeSiteAsset("contact", prev.adminContactImagePath).catch((error) =>
    console.error("Failed to remove replaced contact image", error),
  );

  return { adminContactImagePath: publicPath };
}

// ── 打赏（donation）──

export async function getPublicDonation() {
  const s = await getSiteSettings();
  return {
    enabled: s.donationEnabled,
    imageUrl: s.donationImagePath ? s.donationImagePath : null,
    text: s.donationText,
  };
}

export async function setDonationEnabled(enabled: boolean) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({
      donationEnabled: enabled ? 1 : 0,
      updatedAt: new Date(),
    })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setInvitationEnabled(enabled: boolean) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({
      invitationEnabled: enabled ? 1 : 0,
      updatedAt: new Date(),
    })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setInvitationReward(value: unknown) {
  const reward = parseInvitationReward(value);
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ invitationReward: reward, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function updateInvitationSettings(patch: InvitationSettingsPatch) {
  await ensureRow();
  const values: Partial<typeof siteSettings.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.invitationEnabled !== undefined) {
    values.invitationEnabled = patch.invitationEnabled ? 1 : 0;
  }
  if (patch.invitationReward !== undefined) {
    values.invitationReward = patch.invitationReward;
  }
  if (patch.invitationInviteeReward !== undefined) {
    values.invitationInviteeReward = patch.invitationInviteeReward;
  }
  const [row] = await db
    .update(siteSettings)
    .set(values)
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setCheckinReward(value: unknown) {
  const reward = parseCheckinReward(value);
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ checkinReward: reward, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function updateRepeatRegistrationSettings(
  patch: RepeatRegistrationSettingsPatch,
) {
  await ensureRow();
  const values: Partial<typeof siteSettings.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.repeatRegistrationLimitEnabled !== undefined) {
    values.repeatRegistrationLimitEnabled = patch.repeatRegistrationLimitEnabled
      ? 1
      : 0;
  }
  if (patch.repeatRegistrationWindowDays !== undefined) {
    values.repeatRegistrationWindowDays = patch.repeatRegistrationWindowDays;
  }
  if (patch.repeatRegistrationSignupBonus !== undefined) {
    values.repeatRegistrationSignupBonus = patch.repeatRegistrationSignupBonus;
  }
  if (patch.repeatRegistrationCheckinReward !== undefined) {
    values.repeatRegistrationCheckinReward =
      patch.repeatRegistrationCheckinReward;
  }
  if (patch.repeatRegistrationInvitationReward !== undefined) {
    values.repeatRegistrationInvitationReward =
      patch.repeatRegistrationInvitationReward;
  }
  const [row] = await db
    .update(siteSettings)
    .set(values)
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function setSignupBonusCredits(value: unknown) {
  const signupBonusCredits = parseSignupBonusCredits(value);
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ signupBonusCredits, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function updateDonationText(text: string) {
  await ensureRow();
  const [row] = await db
    .update(siteSettings)
    .set({ donationText: text, updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  return mapSettings(row!);
}

export async function clearDonationImage() {
  const s = await getSiteSettings();
  const [row] = await db
    .update(siteSettings)
    .set({ donationImagePath: "", updatedAt: new Date() })
    .where(eq(siteSettings.id, 1))
    .returning();
  await removeSiteAsset("donation", s.donationImagePath).catch((error) =>
    console.error("Failed to remove replaced donation image", error),
  );
  return mapSettings(row!);
}

export async function saveDonationImage(
  data: Buffer,
  mime: string,
): Promise<{ donationImagePath: string }> {
  await ensureRow();
  const prev = await getSiteSettings();
  const publicPath = await saveSiteAsset("donation", data, mime);
  try {
    await db
      .update(siteSettings)
      .set({ donationImagePath: publicPath, updatedAt: new Date() })
      .where(eq(siteSettings.id, 1));
  } catch (error) {
    await removeSiteAsset("donation", publicPath).catch(() => undefined);
    throw error;
  }
  await removeSiteAsset("donation", prev.donationImagePath).catch((error) =>
    console.error("Failed to remove replaced donation image", error),
  );

  return { donationImagePath: publicPath };
}
