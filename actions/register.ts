"use server";

import { createServerSupabaseClient } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { getTransporter, FROM_EMAIL, buildRegistrationConfirmationEmail } from "@/lib/email";

async function assertAdmin() {
  const supabase = createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  return user;
}

async function deliverConfirmationEmail(
  admin: ReturnType<typeof createAdminClient>,
  memberId: string,
  data: { email: string; firstName: string; className: string; slot: string; facilitatorName?: string | null }
) {
  const html = buildRegistrationConfirmationEmail(data);
  await getTransporter().sendMail({
    from:    FROM_EMAIL,
    to:      data.email,
    subject: "You're Registered! — CLA Discipleship Class",
    html,
  });
  await admin
    .from("members")
    .update({ confirmation_email_sent: true, confirmation_email_sent_at: new Date().toISOString() })
    .eq("id", memberId);
}

export interface RegistrationResult {
  success: boolean;
  error?: string;
  member?: {
    first_name: string;
    last_name: string;
    class_name: string;
    slot: string;
    facilitator_name?: string;
  };
  alternativeSlots?: Array<{
    slot: string;
    remaining: number;
    total: number;
  }>;
}

export async function getRegistrationOpen(): Promise<boolean> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("app_settings")
    .select("value")
    .eq("key", "registration_open")
    .maybeSingle();
  return (data?.value ?? "true") !== "false";
}

export async function registerMember(formData: {
  first_name: string;
  last_name: string;
  phone: string;
  email?: string;
  preferred_slot: string;
  other_name?: string;
}): Promise<RegistrationResult> {
  // Check manual registration lock first
  const isOpen = await getRegistrationOpen();
  if (!isOpen) {
    return { success: false, error: "registration_closed" };
  }

  const admin = createAdminClient();
  const fn = formData.first_name.trim();
  const ln = formData.last_name.trim();
  const on = (formData.other_name ?? "").trim();

  // Prevent duplicate registrations by name before calling the RPC
  const { data: nameMatches } = await admin
    .from("members")
    .select("id, other_name")
    .ilike("first_name", fn)
    .ilike("last_name", ln);

  if (nameMatches && nameMatches.length > 0) {
    if (!on) {
      return { success: false, error: "name_taken" };
    }
    const exactDup = nameMatches.some(
      (m) => (m.other_name ?? "").toLowerCase() === on.toLowerCase()
    );
    if (exactDup) {
      return { success: false, error: "already_registered" };
    }
  }

  const supabase = createServerSupabaseClient();

  const { data, error } = await supabase.rpc("assign_member_to_class", {
    p_first_name:     fn,
    p_last_name:      ln,
    p_phone:          formData.phone.trim(),
    p_email:          formData.email?.trim() || null,
    p_preferred_slot: formData.preferred_slot,
  });

  if (error) return { success: false, error: error.message };
  if (!data)  return { success: false, error: "An unexpected error occurred." };

  const result = data as {
    status: string;
    member_id?: string;
    class_name?: string;
    slot?: string;
    facilitator_name?: string;
    alternative_slots?: Array<{ slot: string; remaining: number; total: number }>;
  };

  if (result.status === "assigned") {
    if (on && result.member_id) {
      await admin.from("members").update({ other_name: on }).eq("id", result.member_id);
    }

    const email = formData.email?.trim();
    if (result.member_id && email) {
      try {
        await deliverConfirmationEmail(admin, result.member_id, {
          email,
          firstName:        fn,
          className:        result.class_name!,
          slot:             result.slot!,
          facilitatorName:  result.facilitator_name ?? null,
        });
      } catch {
        // Registration still succeeds even if the email fails to send —
        // it shows up in the admin's Pending Confirmation list for manual retry.
      }
    }

    return {
      success: true,
      member: {
        first_name: fn,
        last_name:  ln,
        class_name: result.class_name!,
        slot:       result.slot!,
        facilitator_name: result.facilitator_name,
      },
    };
  }

  if (result.status === "slot_full") {
    return {
      success: false,
      error: "slot_full",
      alternativeSlots: result.alternative_slots?.filter((s) => s.remaining > 0),
    };
  }

  return { success: false, error: "Something went wrong. Please try again." };
}

export async function getSlotCapacities(): Promise<
  Array<{ slot: string; remaining: number; total: number }>
> {
  const supabase = createServerSupabaseClient();

  const { data: classData } = await supabase
    .from("classes")
    .select("slot, id, capacity_max")
    .eq("is_active", true);

  if (!classData || classData.length === 0) return [];

  const slotMap = new Map<string, { classIds: string[]; totalCapacity: number }>();
  for (const cls of classData) {
    if (!slotMap.has(cls.slot)) slotMap.set(cls.slot, { classIds: [], totalCapacity: 0 });
    const entry = slotMap.get(cls.slot)!;
    entry.classIds.push(cls.id);
    entry.totalCapacity += cls.capacity_max;
  }

  const results = await Promise.all(
    Array.from(slotMap.entries()).map(async ([slot, { classIds, totalCapacity }]) => {
      const { count } = await supabase
        .from("members")
        .select("*", { count: "exact", head: true })
        .in("class_id", classIds);
      const used = count ?? 0;
      return { slot, remaining: Math.max(0, totalCapacity - used), total: totalCapacity };
    })
  );

  return results.sort((a, b) => a.slot.localeCompare(b.slot));
}

// ─── Pending / Waitlist ──────────────────────────────────────

export interface PendingMember {
  id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  preferred_slot: string | null;
  registered_at: string;
  status: "waiting" | "promoted" | "dismissed";
  notes: string | null;
  promoted_class: string | null;
}

export async function addToPendingList(formData: {
  first_name: string;
  last_name: string;
  phone: string;
  email?: string;
}): Promise<{ success: boolean; error?: string }> {
  const admin = createAdminClient();
  const { error } = await admin.from("pending_members").insert({
    first_name: formData.first_name,
    last_name:  formData.last_name,
    phone:      formData.phone || null,
    email:      formData.email || null,
    preferred_slot: null,
  });
  if (error) return { success: false, error: error.message };
  return { success: true };
}

export async function getPendingMembers(): Promise<PendingMember[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("pending_members")
    .select("*")
    .order("registered_at", { ascending: true });
  if (error) return [];
  return (data ?? []) as PendingMember[];
}

export async function updatePendingStatus(
  id: string,
  status: "promoted" | "dismissed",
  promotedClass?: string
): Promise<{ success: boolean; error?: string }> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("pending_members")
    .update({ status, promoted_class: promotedClass ?? null })
    .eq("id", id);
  if (error) return { success: false, error: error.message };
  return { success: true };
}

// Admin picks the slot explicitly when promoting
export async function promotePendingMember(
  pendingId: string,
  member: { first_name: string; last_name: string; phone: string; email?: string },
  slot: string
): Promise<{ success: boolean; class_name?: string; slot?: string; error?: string }> {
  const admin = createAdminClient();

  const { data, error } = await admin.rpc("assign_member_to_class", {
    p_first_name:     member.first_name,
    p_last_name:      member.last_name,
    p_phone:          member.phone,
    p_email:          member.email ?? null,
    p_preferred_slot: slot,
  });

  if (error) return { success: false, error: error.message };

  const result = data as { status: string; class_name?: string; slot?: string };

  if (result.status === "assigned") {
    await updatePendingStatus(pendingId, "promoted", result.class_name);
    return { success: true, class_name: result.class_name, slot: result.slot };
  }

  if (result.status === "slot_full") {
    return { success: false, error: `The ${slot} slot is full. Choose a different slot.` };
  }

  if (result.status === "all_full") {
    return { success: false, error: "All classes are full. Free up a spot first." };
  }

  return { success: false, error: "Could not assign member to a class." };
}

export async function clearWaitlist(): Promise<{ success: boolean; error?: string }> {
  try {
    const admin = createAdminClient();
    const { error } = await admin.from("pending_members").delete().neq("id", "00000000-0000-0000-0000-000000000000");
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

// ─── Registration confirmation email ───────────────────────────────────────

export interface PendingConfirmationMember {
  id: string;
  first_name: string;
  last_name: string;
  other_name: string | null;
  phone: string | null;
  email: string | null;
  class_name: string | null;
  slot: string | null;
  registered_at: string;
}

export async function getMembersPendingConfirmation(): Promise<PendingConfirmationMember[]> {
  await assertAdmin();
  const admin = createAdminClient();
  const PAGE = 1000;
  const all: any[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await admin
      .from("members")
      .select("id, first_name, last_name, other_name, phone, email, registered_at, classes(name, slot)")
      .eq("confirmation_email_sent", false)
      .order("registered_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }

  return all.map((m: any) => ({
    id:            m.id,
    first_name:    m.first_name,
    last_name:     m.last_name,
    other_name:    m.other_name ?? null,
    phone:         m.phone ?? null,
    email:         m.email ?? null,
    class_name:    m.classes?.name ?? null,
    slot:          m.classes?.slot ?? null,
    registered_at: m.registered_at,
  }));
}

export async function sendConfirmationToMember(memberId: string): Promise<{ success: boolean; error?: string }> {
  await assertAdmin();
  const admin = createAdminClient();

  const { data: member, error } = await admin
    .from("members")
    .select("id, first_name, email, classes(name, slot, facilitators(full_name))")
    .eq("id", memberId)
    .maybeSingle();

  if (error || !member) return { success: false, error: "Member not found." };

  const email = member.email?.trim();
  if (!email) return { success: false, error: "No email on file for this member." };

  const cls = member.classes as any;
  if (!cls?.name || !cls?.slot) return { success: false, error: "This member isn't assigned to a class yet." };

  try {
    await deliverConfirmationEmail(admin, member.id, {
      email,
      firstName:       member.first_name,
      className:       cls.name,
      slot:            cls.slot,
      facilitatorName: cls.facilitators?.full_name ?? null,
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message ?? "Failed to send email." };
  }
}

export interface MemberConfirmationStatus {
  id: string;
  first_name: string;
  last_name: string;
  other_name: string | null;
  phone: string | null;
  email: string | null;
  class_name: string | null;
  slot: string | null;
  registered_at: string;
  confirmation_email_sent: boolean;
  confirmation_email_sent_at: string | null;
}

export async function getAllMembersConfirmationStatus(): Promise<MemberConfirmationStatus[]> {
  await assertAdmin();
  const admin = createAdminClient();
  const PAGE = 1000;
  const all: any[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await admin
      .from("members")
      .select("id, first_name, last_name, other_name, phone, email, registered_at, confirmation_email_sent, confirmation_email_sent_at, classes(name, slot)")
      .order("registered_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }

  return all.map((m: any) => ({
    id:                          m.id,
    first_name:                  m.first_name,
    last_name:                   m.last_name,
    other_name:                  m.other_name ?? null,
    phone:                       m.phone ?? null,
    email:                       m.email ?? null,
    class_name:                  m.classes?.name ?? null,
    slot:                        m.classes?.slot ?? null,
    registered_at:               m.registered_at,
    confirmation_email_sent:     m.confirmation_email_sent,
    confirmation_email_sent_at:  m.confirmation_email_sent_at ?? null,
  }));
}
