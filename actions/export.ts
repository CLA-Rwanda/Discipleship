"use server";

import { createAdminClient } from "@/lib/supabase-admin";
import { assertFullAdmin } from "@/lib/assert-admin";
import { getAppSettings, calcThreshold } from "@/lib/settings";
import { getAllAttendanceForAdmin, type AdminAttendanceRow } from "@/actions/attendance";
import { getAllMissionAttendance } from "@/actions/mission-attendance";
import { getMissionsData } from "@/actions/missions";
import { getPendingMembers } from "@/actions/register";
import { getAuditLog } from "@/actions/admin";
import { getTimeLocks } from "@/actions/time-lock";
import { DAY_NAMES } from "@/lib/time-lock";

type AdminClient = ReturnType<typeof createAdminClient>;
type Row = (string | number | null)[];

export interface ExportSheet {
  name: string;
  rows: Row[];
}

function normName(s: string) {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

function dateKeyOf(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function formatDateShort(key: string): string {
  return new Date(key + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function compareClassNames(a: string, b: string): number {
  const classNumber = (name: string) => {
    const match = name.match(/\bclass\s*(\d+)\b/i);
    return match ? Number(match[1]) : null;
  };
  const aNumber = classNumber(a);
  const bNumber = classNumber(b);
  if (aNumber !== null && bNumber !== null && aNumber !== bNumber) return aNumber - bNumber;
  if (aNumber !== null && bNumber === null) return -1;
  if (aNumber === null && bNumber !== null) return 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

async function fetchAllRows(admin: AdminClient, table: string, select: string, orderCol = "id") {
  const PAGE = 1000;
  const all: any[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await admin.from(table).select(select).order(orderCol).range(from, from + PAGE - 1);
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

function studentsSheet(members: any[]): ExportSheet {
  return {
    name: "Students",
    rows: [
      ["First Name", "Middle Name", "Last Name", "Phone", "Email", "Preferred Slot", "Class", "Class Slot", "Facilitator", "Confirmation Email Sent", "Registered At"],
      ...members.map((m) => [
        m.first_name, m.other_name ?? "", m.last_name, m.phone ?? "", m.email ?? "",
        m.preferred_slot ?? "", m.classes?.name ?? "", m.classes?.slot ?? "", m.classes?.facilitators?.full_name ?? "",
        m.confirmation_email_sent ? "Yes" : "No",
        new Date(m.registered_at).toLocaleString("en-GB"),
      ]),
    ],
  };
}

function facilitatorsSheet(facilitators: any[]): ExportSheet {
  return {
    name: "Facilitators",
    rows: [
      ["Full Name", "Email", "Phone", "Classes", "Created At"],
      ...facilitators.map((f) => [
        f.full_name, f.email ?? "", f.phone ?? "",
        (f.classes ?? []).map((c: any) => `${c.name} (${c.slot})`).join(", "),
        new Date(f.created_at).toLocaleString("en-GB"),
      ]),
    ],
  };
}

function classesSheet(classes: any[]): ExportSheet {
  return {
    name: "Classes",
    rows: [
      ["Name", "Slot", "Facilitator", "Members", "Capacity Min", "Capacity Max", "Active"],
      ...[...classes].sort((a, b) => compareClassNames(a.name, b.name)).map((c) => [
        c.name, c.slot, c.facilitators?.full_name ?? "", c.members?.[0]?.count ?? 0,
        c.capacity_min, c.capacity_max, c.is_active ? "Yes" : "No",
      ]),
    ],
  };
}

function attendanceLogSheet(rows: AdminAttendanceRow[]): ExportSheet {
  return {
    name: "Attendance Log",
    rows: [
      ["Name", "Class", "Facilitator", "Slot", "Date", "Time", "Linked"],
      ...rows.map((r) => [
        r.member_name, r.class_name ?? "", r.facilitator_name ?? "", r.service_slot,
        new Date(r.attended_at).toLocaleDateString("en-GB"),
        new Date(r.attended_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
        r.is_linked ? "Yes" : "No",
      ]),
    ],
  };
}

function attendanceSnapshotSheet(rows: AdminAttendanceRow[], classRoster: any[]): ExportSheet {
  const availableDates = Array.from(new Set(rows.map((r) => dateKeyOf(r.attended_at)))).sort((a, b) => b.localeCompare(a));
  const header = ["Class", "Facilitator", "Slot", "Student", ...availableDates.map(formatDateShort), "Sessions Attended", "Total Sessions"];
  const dataRows: Row[] = [];

  const sortedClasses = [...classRoster].sort((a, b) => compareClassNames(a.name, b.name));
  for (const c of sortedClasses) {
    for (const m of c.members ?? []) {
      const displayName = m.other_name ? `${m.first_name} ${m.other_name} ${m.last_name}` : `${m.first_name} ${m.last_name}`;
      const memberRows = rows.filter((r) => r.class_id === c.id && r.member_id === m.id);
      const count = memberRows.length;
      const perDate = availableDates.map((d) => (memberRows.some((r) => dateKeyOf(r.attended_at) === d) ? "Yes" : "No"));
      dataRows.push([c.name, c.facilitators?.full_name ?? "", c.slot, displayName, ...perDate, count, availableDates.length]);
    }
  }

  // Stray/unlinked check-ins that don't map to a known active class
  const knownIds = new Set(classRoster.map((c) => c.id));
  const strayRows = rows.filter((r) => !r.class_id || !knownIds.has(r.class_id));
  const byKey = new Map<string, AdminAttendanceRow[]>();
  for (const r of strayRows) {
    const key = `${r.class_name ?? "Unassigned"}|${r.member_name}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(r);
  }
  for (const [key, memberRows] of Array.from(byKey.entries())) {
    const [className] = key.split("|");
    const count = memberRows.length;
    const perDate = availableDates.map((d) => (memberRows.some((r) => dateKeyOf(r.attended_at) === d) ? "Yes" : "No"));
    dataRows.push([className, memberRows[0].facilitator_name ?? "", memberRows[0].service_slot, memberRows[0].member_name, ...perDate, count, availableDates.length]);
  }

  return { name: "Sunday Snapshot (All-Time)", rows: [header, ...dataRows] };
}

function graduationProgressSheet(rows: AdminAttendanceRow[], threshold: number): ExportSheet {
  const map = new Map<string, { displayName: string; count: number }>();
  for (const r of rows) {
    const key = normName(r.member_name);
    if (!map.has(key)) map.set(key, { displayName: r.member_name.trim(), count: 0 });
    map.get(key)!.count++;
  }
  const progress = Array.from(map.values()).sort((a, b) => b.count - a.count);

  return {
    name: "Graduation Progress",
    rows: [
      ["Name", "Sessions Attended", "Sessions Required", "Status"],
      ...progress.map((p) => [p.displayName, p.count, threshold, p.count >= threshold ? "Ready" : `${threshold - p.count} more needed`]),
    ],
  };
}

export async function getFullDataExport(): Promise<ExportSheet[]> {
  await assertFullAdmin();
  const admin = createAdminClient();

  const [
    members,
    facilitators,
    classes,
    classRoster,
    attendanceRows,
    missionAttendance,
    missionsData,
    waitlist,
    timeLocks,
    appSettingsRows,
    auditLog,
    { count: totalMembers },
    { count: attendanceThisWeek },
  ] = await Promise.all([
    fetchAllRows(admin, "members", "id, first_name, last_name, other_name, phone, email, preferred_slot, registered_at, class_id, confirmation_email_sent, classes(name, slot, facilitators(full_name))", "registered_at"),
    fetchAllRows(admin, "facilitators", "id, full_name, email, phone, created_at, classes(name, slot)", "full_name"),
    admin.from("classes").select("id, name, slot, capacity_min, capacity_max, is_active, facilitators(full_name), members(count)").then((r) => r.data ?? []),
    admin.from("classes").select("id, name, slot, facilitators(full_name), members(id, first_name, last_name, other_name)").eq("is_active", true).then((r) => r.data ?? []),
    getAllAttendanceForAdmin(),
    getAllMissionAttendance(),
    getMissionsData(),
    getPendingMembers(),
    getTimeLocks(),
    admin.from("app_settings").select("key, value, updated_at").then((r) => r.data ?? []),
    getAuditLog(5000),
    admin.from("members").select("*", { count: "exact", head: true }),
    admin.from("attendance").select("*", { count: "exact", head: true }).gte("attended_at", new Date(Date.now() - 7 * 86400000).toISOString()),
  ]);

  const settings = await getAppSettings();
  const threshold = calcThreshold(settings);

  const attendedIds = new Set(attendanceRows.filter((r) => r.member_id).map((r) => r.member_id));
  const neverAttended = (members as any[]).filter((m) => !attendedIds.has(m.id));

  const classFill = (classes as any[])
    .filter((c) => c.is_active)
    .map((c) => ({ name: c.name, slot: c.slot, facilitator: c.facilitators?.full_name ?? "", count: c.members?.[0]?.count ?? 0, max: settings.max_members_per_class }))
    .sort((a, b) => compareClassNames(a.name, b.name));

  const slotCounts: Record<string, number> = {};
  for (const m of members as any[]) {
    if (m.preferred_slot) slotCounts[m.preferred_slot] = (slotCounts[m.preferred_slot] ?? 0) + 1;
  }

  const byDate = new Map<string, number>();
  for (const r of attendanceRows) {
    const key = dateKeyOf(r.attended_at);
    byDate.set(key, (byDate.get(key) ?? 0) + 1);
  }
  const weeklyTrend = Array.from(byDate.entries()).sort(([a], [b]) => b.localeCompare(a));

  const dashboardSummaryRows: Row[] = [
    ["Metric", "Value"],
    ["Total Members", totalMembers ?? 0],
    ["Total Classes (active)", classFill.length],
    ["Classes at Capacity", classFill.filter((c) => c.count >= c.max).length],
    ["Classes with Open Spots", classFill.filter((c) => c.count < c.max).length],
    ["Check-ins This Week", attendanceThisWeek ?? 0],
    ["Total Check-ins (all time)", attendanceRows.length],
    ["Unique Sundays Recorded", byDate.size],
    ["Never Attended", neverAttended.length],
    [],
    ["Slot Distribution", ""],
    ["Slot", "Members"],
    ...Object.entries(slotCounts).sort(([a], [b]) => a.localeCompare(b)).map(([slot, count]) => [slot.toUpperCase(), count] as Row),
    [],
    ["Class Fill", ""],
    ["Class", "Slot", "Facilitator", "Members", "Capacity"],
    ...classFill.map((c) => [c.name, c.slot, c.facilitator, c.count, c.max] as Row),
    [],
    ["Weekly Attendance Trend", ""],
    ["Sunday", "Check-ins"],
    ...weeklyTrend.map(([date, count]) => [formatDateShort(date), count] as Row),
  ];

  const neverAttendedSheet: ExportSheet = {
    name: "Never Attended Members",
    rows: [
      ["First Name", "Middle Name", "Last Name", "Phone", "Email", "Slot", "Class", "Registered"],
      ...neverAttended.map((m: any) => [
        m.first_name, m.other_name ?? "", m.last_name, m.phone ?? "", m.email ?? "",
        m.preferred_slot ?? "", m.classes?.name ?? "", new Date(m.registered_at).toLocaleDateString("en-GB"),
      ]),
    ],
  };

  const missionsReadySheet: ExportSheet = {
    name: "Missions Ready",
    rows: [
      ["First Name", "Last Name", "Phone", "Email", "Class", "Slot", "Sessions Attended", "Sessions Required"],
      ...missionsData.ready.map((m) => [m.first_name, m.last_name, m.phone, m.email ?? "", m.class_name ?? "", m.slot ?? "", m.sessions_attended, m.sessions_required]),
    ],
  };

  const missionsNotReadySheet: ExportSheet = {
    name: "Missions Not Ready",
    rows: [
      ["First Name", "Last Name", "Sessions Attended", "Sessions Required", "Still Needs"],
      ...missionsData.notReady.map((m) => [m.first_name, m.last_name, m.sessions_attended, m.sessions_required, m.needs]),
    ],
  };

  const missionCheckInsSheet: ExportSheet = {
    name: "Mission Check-Ins",
    rows: [
      ["Name", "Phone", "Class", "Checked In At"],
      ...missionAttendance.map((r) => [r.member_name, r.phone ?? "", r.class_name ?? "", new Date(r.attended_at).toLocaleString("en-GB")]),
    ],
  };

  const waitlistSheet: ExportSheet = {
    name: "Waitlist",
    rows: [
      ["First Name", "Last Name", "Phone", "Email", "Preferred Slot", "Status", "Promoted Class", "Notes", "Registered At"],
      ...waitlist.map((w) => [w.first_name, w.last_name, w.phone ?? "", w.email ?? "", w.preferred_slot ?? "", w.status, w.promoted_class ?? "", w.notes ?? "", new Date(w.registered_at).toLocaleString("en-GB")]),
    ],
  };

  const timeLocksSheet: ExportSheet = {
    name: "Time Locks",
    rows: [
      ["Label", "Day", "Opens", "Closes", "Timezone", "Active"],
      ...timeLocks.map((t) => [t.label, DAY_NAMES[t.day_of_week], t.start_time, t.end_time, t.timezone, t.is_active ? "Yes" : "No"]),
    ],
  };

  const appSettingsSheet: ExportSheet = {
    name: "App Settings",
    rows: [
      ["Key", "Value", "Updated At"],
      ...(appSettingsRows as any[]).map((s) => [s.key, s.value, s.updated_at ? new Date(s.updated_at).toLocaleString("en-GB") : ""]),
    ],
  };

  const adminActivityLogSheet: ExportSheet = {
    name: "Admin Activity Log",
    rows: [
      ["Date", "Admin", "Action", "Details"],
      ...auditLog.map((e) => [new Date(e.created_at).toLocaleString("en-GB"), e.actor_email ?? "Unknown", e.action, JSON.stringify(e.details ?? {})]),
    ],
  };

  return [
    studentsSheet(members),
    facilitatorsSheet(facilitators),
    classesSheet(classes),
    attendanceLogSheet(attendanceRows),
    attendanceSnapshotSheet(attendanceRows, classRoster),
    graduationProgressSheet(attendanceRows, threshold),
    missionsReadySheet,
    missionsNotReadySheet,
    missionCheckInsSheet,
    waitlistSheet,
    { name: "Dashboard Summary", rows: dashboardSummaryRows },
    neverAttendedSheet,
    timeLocksSheet,
    appSettingsSheet,
    adminActivityLogSheet,
  ];
}
