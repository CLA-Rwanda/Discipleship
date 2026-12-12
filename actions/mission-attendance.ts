"use server";

import { createAdminClient } from "@/lib/supabase-admin";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { isFormLocked } from "@/actions/time-lock";
import { snapToSunday } from "@/lib/dates";
import { findMemberByName } from "@/actions/attendance";
import { isConnectivityError } from "@/lib/connectivity";

async function assertAdmin() {
  const supabase = createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  return user;
}

export interface MissionAttendanceRow {
  id: string;
  member_id: string | null;
  member_name: string;
  attended_at: string;
  phone: string | null;
  class_name: string | null;
}

/** Admin-facing log of who has checked in through the separate missions
 * check-in flow — the roster for the end-of-cohort mission trip, distinct
 * from regular Sunday-class attendance. */
export async function getAllMissionAttendance(): Promise<MissionAttendanceRow[]> {
  await assertAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("mission_attendance")
    .select("id, member_id, member_name, attended_at, members(phone, classes(name))")
    .order("attended_at", { ascending: false });

  if (error || !data) return [];

  return data.map((r: any) => ({
    id:          r.id,
    member_id:   r.member_id ?? null,
    member_name: r.member_name,
    attended_at: r.attended_at,
    phone:       r.members?.phone ?? null,
    class_name:  r.members?.classes?.name ?? null,
  }));
}

// Mirrors AttendanceSubmitResult from actions/attendance.ts, minus the
// class/slot fields — mission attendance isn't tied to a Sunday-class slot.
export type MissionAttendanceSubmitResult =
  | { success: true }
  | { success: false; error: string; retryable?: boolean }
  | { needsSuggestion: true; suggestion: string; matchType: "reversed" }
  | { needsOtherName: true }
  | { alreadyMarked: true; attended_at: string };

async function recordMissionAttendance(
  admin: ReturnType<typeof createAdminClient>,
  member: { id: string; other_name?: string | null },
  fn: string,
  ln: string
): Promise<MissionAttendanceSubmitResult> {
  // Same backward-snap and same-week guard as regular attendance, applied
  // against the separate mission_attendance table.
  const attendedAt = snapToSunday(new Date().toISOString());
  const sundayKey = attendedAt.slice(0, 10);

  const { data: existing } = await admin
    .from("mission_attendance")
    .select("attended_at")
    .eq("member_id", member.id)
    .gte("attended_at", `${sundayKey}T00:00:00.000Z`)
    .lte("attended_at", `${sundayKey}T23:59:59.999Z`)
    .maybeSingle();

  if (existing) {
    return { alreadyMarked: true, attended_at: existing.attended_at };
  }

  const on = (member.other_name ?? "").trim();
  const { error } = await admin.from("mission_attendance").insert({
    member_name: on ? `${fn} ${on} ${ln}` : `${fn} ${ln}`,
    attended_at: attendedAt,
    member_id:   member.id,
  });
  if (error) return { success: false, error: error.message };
  return { success: true };
}

async function logMissionAttendanceInternal(formData: {
  first_name: string;
  last_name: string;
  other_name?: string;
}): Promise<MissionAttendanceSubmitResult> {
  const { locked } = await isFormLocked();
  if (locked) {
    return { success: false, error: "Thank you for attending. Registration  is only active during class time." };
  }

  const admin = createAdminClient();
  const fn = formData.first_name.trim();
  const ln = formData.last_name.trim();
  const on = (formData.other_name ?? "").trim();

  const match = await findMemberByName(admin, fn, ln, on);

  switch (match.status) {
    case "ambiguous":
      return on
        ? { success: false, error: "We couldn't match that middle name to anyone registered under this name. Please see your facilitator to record your attendance." }
        : { needsOtherName: true };
    case "reversed":
      return { needsSuggestion: true, suggestion: match.suggestion, matchType: "reversed" };
    case "not_found":
      return { success: false, error: "Your name was not found. Make sure you are registered and enter your name exactly as you registered." };
    case "found":
      return recordMissionAttendance(admin, match.member, fn, ln);
  }
}

/** Public missions check-in entry point — separate flow, separate table,
 * same name-matching rules and transient-failure handling as regular
 * attendance. */
export async function logMissionAttendance(formData: {
  first_name: string;
  last_name: string;
  other_name?: string;
}): Promise<MissionAttendanceSubmitResult> {
  try {
    return await logMissionAttendanceInternal(formData);
  } catch (error: any) {
    console.error("Mission attendance submission failed", error);
    return {
      success: false,
      error: "We couldn't reach the attendance service. Please check your connection and try again.",
      retryable: isConnectivityError(error),
    };
  }
}
