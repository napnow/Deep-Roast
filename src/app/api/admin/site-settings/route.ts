import { requireActiveAdmin } from "@/server/auth";
import { handleRoute, jsonOk, readJson } from "@/server/http";
import {
  clearAdminContactImage,
  clearDonationImage,
  getSiteSettings,
  updateInvitationSettings,
  setDonationEnabled,
  setImageGenerationEnabled,
  setRegistrationIpLimitEnabled,
  setRegistrationEnabled,
  setCheckinReward,
  setGalleryRetentionDays,
  setSignupBonusCredits,
  updateRepeatRegistrationSettings,
  updateAdminContactText,
  updateDonationText,
} from "@/server/services/site-settings";
import { parseInvitationSettingsPatch } from "@/server/services/invitation-settings-input";
import { parseCheckinSettingsPatch } from "@/server/services/checkin-settings-input";
import { parseSignupBonusSettingsPatch } from "@/server/services/signup-bonus-settings-input";
import { parseRepeatRegistrationSettingsPatch } from "@/server/services/repeat-registration-settings-input";
import { parseGalleryRetentionPatch } from "@/server/services/gallery-retention-input";

export const GET = handleRoute(async (req) => {
  await requireActiveAdmin(req);
  return jsonOk(await getSiteSettings());
});

export const PUT = handleRoute(async (req) => {
  await requireActiveAdmin(req);
  const body = await readJson<{
    adminContactText?: string;
    clearImage?: boolean;
    registrationEnabled?: boolean;
    registrationIpLimitEnabled?: boolean;
    imageGenerationEnabled?: boolean;
    donationEnabled?: boolean;
    donationText?: string;
    clearDonationImage?: boolean;
    invitationEnabled?: boolean;
    invitationReward?: number | string;
    invitationInviteeReward?: number | string;
    checkinReward?: number | string;
    signupBonusCredits?: number | string;
    repeatRegistrationLimitEnabled?: boolean;
    repeatRegistrationWindowDays?: number | string;
    repeatRegistrationSignupBonus?: number | string;
    repeatRegistrationCheckinReward?: number | string;
    repeatRegistrationInvitationReward?: number | string;
    galleryRetentionDays?: number | string;
  }>(req);

  const invitationPatch = parseInvitationSettingsPatch(body);
  const checkinPatch = parseCheckinSettingsPatch(body);
  const signupBonusPatch = parseSignupBonusSettingsPatch(body);
  const repeatRegistrationPatch = parseRepeatRegistrationSettingsPatch(body);
  const galleryRetentionPatch = parseGalleryRetentionPatch(body) as {
    galleryRetentionDays?: number;
  };

  if (body.clearImage === true) {
    await clearAdminContactImage();
  }
  if (body.clearDonationImage === true) {
    await clearDonationImage();
  }
  if (typeof body.registrationEnabled === "boolean") {
    await setRegistrationEnabled(body.registrationEnabled);
  }
  if (typeof body.registrationIpLimitEnabled === "boolean") {
    await setRegistrationIpLimitEnabled(body.registrationIpLimitEnabled);
  }
  if (typeof body.imageGenerationEnabled === "boolean") {
    await setImageGenerationEnabled(body.imageGenerationEnabled);
  }
  if (typeof body.donationEnabled === "boolean") {
    await setDonationEnabled(body.donationEnabled);
  }
  if (Object.keys(invitationPatch).length > 0) {
    await updateInvitationSettings(invitationPatch);
  }
  if (checkinPatch.checkinReward !== undefined) {
    await setCheckinReward(checkinPatch.checkinReward);
  }
  if (signupBonusPatch.signupBonusCredits !== undefined) {
    await setSignupBonusCredits(signupBonusPatch.signupBonusCredits);
  }
  if (Object.keys(repeatRegistrationPatch).length > 0) {
    await updateRepeatRegistrationSettings(repeatRegistrationPatch);
  }
  if (galleryRetentionPatch.galleryRetentionDays !== undefined) {
    await setGalleryRetentionDays(galleryRetentionPatch.galleryRetentionDays);
  }
  if (typeof body.donationText === "string") {
    await updateDonationText(body.donationText);
  }
  if (typeof body.adminContactText === "string") {
    return jsonOk(await updateAdminContactText(body.adminContactText));
  }
  return jsonOk(await getSiteSettings());
});
