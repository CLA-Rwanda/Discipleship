"use client";

import { useState, useEffect, useMemo } from "react";
import { Users, BookOpen, ClipboardList, AlertTriangle, CheckCircle2, ChevronDown, Search, Download, Trash2, Trophy, TrendingDown, Link2, UserPlus, CalendarCheck, Plane, MailWarning, Send, Check } from "lucide-react";
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
  LabelList,
} from "recharts";
import { StatCard } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { SlotBadge } from "@/components/ui/Badge";
import { CopyLinkButton } from "@/components/ui/CopyLinkButton";
import { createClient } from "@/lib/supabase";
import { downloadXLSX } from "@/lib/xlsx-export";
import { bulkDeleteMembers } from "@/actions/admin";
import { getAllAttendanceMemberIds } from "@/actions/attendance";
import { getMembersPendingConfirmation, sendConfirmationToMember, type PendingConfirmationMember } from "@/actions/register";

const PUBLIC_LINKS = [
  { path: "/register",            label: "Registration Form", description: "New members sign up and get assigned a class",        icon: UserPlus },
  { path: "/attendance",          label: "Attendance Check-In", description: "Weekly Sunday service check-in",                     icon: CalendarCheck },
  { path: "/missions-attendance", label: "Missions Check-In",   description: "One-time check-in for the end-of-cohort mission trip", icon: Plane },
  { path: "/resources",           label: "Resources",           description: "Public library of class materials",                  icon: BookOpen },
] as const;

interface DashboardStats {
  totalMembers: number;
  attendanceThisWeek: number;
  classesAtCapacity: number;
  classesWithOpenSpots: number;
  totalClasses: number;
  slotDistribution: { name: string; value: number }[];
  classFillData: { name: string; count: number; max: number }[];
}

interface NeverAttendedMember {
  id: string;
  first_name: string;
  last_name: string;
  other_name?: string;
  phone: string;
  email?: string;
  preferred_slot: string;
  class_name?: string;
  registered_at: string;
}

interface AttendanceRecordForChart {
  attended_at: string;
  class_id: string | null;
}

interface AttendanceClass {
  id: string;
  name: string;
  slot: string;
  facilitator_name: string | null;
}

const AMBER       = "#E89A10";
const AMBER_LIGHT = "#F8BA18";
const YELLOW      = "#C8D400";
const PURPLE      = "#5B2D8E";
const PIE_COLORS  = [AMBER, YELLOW, PURPLE, "#4ade80", "#60a5fa"];
const WEEK_OPTIONS = [4, 6, 8, 12, 16];

async function getAllAttendanceForChart(supabase: ReturnType<typeof createClient>) {
  const PAGE_SIZE = 1000;
  const all: { attended_at: string; class_id: string | null }[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("attendance")
      .select("attended_at, class_id")
      .order("attended_at", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);

    if (error || !data || data.length === 0) break;
    all.push(...(data as { attended_at: string; class_id: string | null }[]));
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return all;
}

function dateKeyOf(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function formatDateShort(key: string): string {
  return new Date(key + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function exportNeverAttendedCSV(members: NeverAttendedMember[]) {
  downloadXLSX([
    ["First Name", "Middle Name", "Last Name", "Phone", "Email", "Slot", "Class", "Registered"],
    ...members.map((m) => [
      m.first_name, m.other_name ?? "", m.last_name, m.phone, m.email ?? "",
      m.preferred_slot, m.class_name ?? "",
      new Date(m.registered_at).toLocaleDateString("en-GB"),
    ]),
  ], "cla-never-attended.xlsx");
}

function CustomTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="px-3 py-2 rounded-lg text-sm" style={{ background: "#3e1212", border: "1px solid rgba(228,148,12,0.3)", color: "var(--cla-off-white)" }}>
      <p className="font-bold mb-1" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>{label}</p>
      {payload.map((p: any) => <p key={p.name} style={{ color: p.color }}>{p.name}: {p.value}</p>)}
    </div>
  );
}

function AttendanceBarLabel({ x, y, width, height, value }: any) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  const pillWidth = Math.max(22, text.length * 8 + 10);
  const pillHeight = 18;
  const pillX = Number(x) + Number(width) + 5;
  const pillY = Number(y) + (Number(height) - pillHeight) / 2;
  return (
    <g>
      <rect x={pillX} y={pillY} width={pillWidth} height={pillHeight} rx={4} fill="#080808" />
      <text x={pillX + pillWidth / 2} y={pillY + 12.5} textAnchor="middle" fill="#fff" fontSize={11} fontWeight={700}>{text}</text>
    </g>
  );
}

export default function DashboardPage() {
  const [stats, setStats]   = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [attendanceDates, setAttendanceDates] = useState<string[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecordForChart[]>([]);
  const [attendanceClasses, setAttendanceClasses] = useState<AttendanceClass[]>([]);
  const [weeksToShow, setWeeksToShow] = useState(4);
  const [attendancePeriod, setAttendancePeriod] = useState<"month" | "range" | "sunday" | "all">("month");
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [selectedSunday, setSelectedSunday] = useState("");
  const [neverAttendedMembers, setNeverAttendedMembers] = useState<NeverAttendedMember[]>([]);
  const [neverAttendedOpen, setNeverAttendedOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [neverAttendedSearch, setNeverAttendedSearch] = useState("");
  const [selectedIds, setSelectedIds]   = useState<Set<string>>(new Set());
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState("");

  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmationMember[]>([]);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [confirmationSearch, setConfirmationSearch] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
  const [sendingAll, setSendingAll] = useState(false);
  const [sendAllProgress, setSendAllProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    async function fetchStats() {
      const supabase = createClient();
      const weekAgo = new Date();
      weekAgo.setDate(weekAgo.getDate() - 7);

      const [
        { count: totalMembers },
        { count: attendanceThisWeek },
        { data: classes },
        { data: slotRaw },
        attendanceRaw,
        membersWithAttendance,
        { data: settingsRaw },
        { data: allMembersRaw },
        pendingConfirmationRaw,
      ] = await Promise.all([
        supabase.from("members").select("*", { count: "exact", head: true }),
        supabase.from("attendance").select("*", { count: "exact", head: true }).gte("attended_at", weekAgo.toISOString()),
        supabase.from("classes").select("id, name, slot, members(count), facilitators(full_name)").eq("is_active", true).order("name"),
        supabase.from("members").select("preferred_slot"),
        getAllAttendanceForChart(supabase),
        getAllAttendanceMemberIds(),
        supabase.from("app_settings").select("key,value"),
        supabase.from("members").select("id, first_name, last_name, other_name, phone, email, preferred_slot, registered_at, classes(name)"),
        getMembersPendingConfirmation(),
      ]);

      setPendingConfirmation(pendingConfirmationRaw);

      const settingsMap: Record<string, string> = {};
      for (const row of settingsRaw ?? []) settingsMap[(row as any).key] = (row as any).value;
      const maxPerClass = parseInt(settingsMap.max_members_per_class) || 15;

      const classFillData = (classes ?? []).map((c: any) => ({
        name: c.name, count: c.members?.[0]?.count ?? 0, max: maxPerClass,
      }));

      const classesAtCapacity   = classFillData.filter((c) => c.count >= c.max).length;
      const classesWithOpenSpots = classFillData.filter((c) => c.count < c.max).length;

      // Dynamic slot distribution — no hardcoded slots
      const slotCounts: Record<string, number> = {};
      (slotRaw ?? []).forEach((m: any) => {
        if (m.preferred_slot) slotCounts[m.preferred_slot] = (slotCounts[m.preferred_slot] ?? 0) + 1;
      });
      const slotDistribution = Object.entries(slotCounts)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([slot, value]) => ({ name: slot.toUpperCase(), value }));

      setAttendanceDates((attendanceRaw ?? []).map((r: any) => r.attended_at as string));
      setAttendanceRecords((attendanceRaw ?? []).map((r: any) => ({ attended_at: r.attended_at, class_id: r.class_id ?? null })));
      setAttendanceClasses((classes ?? []).map((c: any) => ({
        id: c.id, name: c.name, slot: c.slot, facilitator_name: c.facilitators?.full_name ?? null,
      })));

      const attendedIds = new Set(membersWithAttendance);
      setNeverAttendedMembers(
        (allMembersRaw ?? [])
          .filter((m: any) => !attendedIds.has(m.id))
          .map((m: any) => ({
            id: m.id,
            first_name: m.first_name,
            last_name: m.last_name,
            other_name: m.other_name ?? undefined,
            phone: m.phone,
            email: m.email ?? undefined,
            preferred_slot: m.preferred_slot,
            class_name: m.classes?.name,
            registered_at: m.registered_at,
          }))
      );

      setStats({
        totalMembers: totalMembers ?? 0,
        attendanceThisWeek: attendanceThisWeek ?? 0,
        classesAtCapacity,
        classesWithOpenSpots,
        totalClasses: (classes ?? []).length,
        slotDistribution,
        classFillData,
      });
      setLoading(false);
    }
    fetchStats();
  }, []);

  const availableSessionCount = useMemo(
    () => new Set(attendanceDates.map(dateKeyOf)).size,
    [attendanceDates]
  );

  const attendanceTrend = useMemo(() => {
    const byDate = new Map<string, number>();
    for (const iso of attendanceDates) {
      const key = dateKeyOf(iso);
      byDate.set(key, (byDate.get(key) ?? 0) + 1);
    }
    const sortedDesc = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));
    const selected = sortedDesc.slice(0, weeksToShow).reverse(); // oldest → newest, left to right
    return selected.map((date, idx) => ({
      week:  `Week ${idx + 1} · ${formatDateShort(date)}`,
      count: byDate.get(date) ?? 0,
    }));
  }, [attendanceDates, weeksToShow]);

  const recordedSundays = useMemo(
    () => Array.from(new Set(attendanceRecords.map((record) => dateKeyOf(record.attended_at)))).sort((a, b) => b.localeCompare(a)),
    [attendanceRecords]
  );

  useEffect(() => {
    if (!selectedSunday && recordedSundays.length > 0) setSelectedSunday(recordedSundays[0]);
  }, [recordedSundays, selectedSunday]);

  const classAttendance = useMemo(() => {
    const matchingRecords = attendanceRecords.filter((record) => {
      const date = dateKeyOf(record.attended_at);
      if (attendancePeriod === "month") return date.startsWith(selectedMonth);
      if (attendancePeriod === "sunday") return date === selectedSunday;
      if (attendancePeriod === "range") return (!rangeStart || date >= rangeStart) && (!rangeEnd || date <= rangeEnd);
      return true;
    });
    const countByClass = new Map<string, number>();
    for (const record of matchingRecords) {
      if (record.class_id) countByClass.set(record.class_id, (countByClass.get(record.class_id) ?? 0) + 1);
    }
    return attendanceClasses.map((cls) => ({
      ...cls,
      label: `${cls.name} (${cls.slot.toUpperCase()})`,
      count: countByClass.get(cls.id) ?? 0,
    })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [attendanceRecords, attendanceClasses, attendancePeriod, selectedMonth, selectedSunday, rangeStart, rangeEnd]);

  const classAttendanceSummary = useMemo(() => {
    if (classAttendance.length === 0 || classAttendance.every((cls) => cls.count === 0)) return null;
    const highest = classAttendance[0];
    const lowest = classAttendance[classAttendance.length - 1];
    return { highest, lowest };
  }, [classAttendance]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="spinner" style={{ width: 32, height: 32, borderTopColor: "var(--cla-amber)", borderColor: "rgba(228,148,12,0.2)" }} />
      </div>
    );
  }

  const s = stats!;

  const filteredNeverAttended = neverAttendedMembers.filter((m) => {
    const q = neverAttendedSearch.toLowerCase();
    if (q === "") return true;
    const full = `${m.first_name} ${m.other_name ?? ""} ${m.last_name}`.toLowerCase();
    return full.includes(q) || m.phone.includes(q) || (m.email ?? "").toLowerCase().includes(q);
  });

  function closeNeverAttendedModal() {
    setNeverAttendedOpen(false);
    setNeverAttendedSearch("");
    setSelectedIds(new Set());
    setBulkDeleteConfirm(false);
    setBulkDeleteError("");
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    const visibleIds = filteredNeverAttended.map((m) => m.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  }

  async function handleBulkDelete() {
    setBulkDeleting(true);
    setBulkDeleteError("");
    const ids = Array.from(selectedIds);
    const result = await bulkDeleteMembers(ids);
    setBulkDeleting(false);
    if (result.success) {
      setNeverAttendedMembers((prev) => prev.filter((m) => !selectedIds.has(m.id)));
      setSelectedIds(new Set());
      setBulkDeleteConfirm(false);
    } else {
      setBulkDeleteError(result.error ?? "Something went wrong.");
    }
  }

  const filteredPendingConfirmation = pendingConfirmation.filter((m) => {
    const q = confirmationSearch.toLowerCase();
    if (q === "") return true;
    const full = `${m.first_name} ${m.other_name ?? ""} ${m.last_name}`.toLowerCase();
    return full.includes(q) || (m.phone ?? "").includes(q) || (m.email ?? "").toLowerCase().includes(q);
  });

  function closeConfirmationModal() {
    setConfirmationOpen(false);
    setConfirmationSearch("");
    setSendErrors({});
  }

  async function handleSendConfirmation(memberId: string) {
    setSendingId(memberId);
    setSendErrors((prev) => ({ ...prev, [memberId]: "" }));
    const result = await sendConfirmationToMember(memberId);
    setSendingId(null);
    if (result.success) {
      setSentIds((prev) => new Set(prev).add(memberId));
      setPendingConfirmation((prev) => prev.filter((m) => m.id !== memberId));
    } else {
      setSendErrors((prev) => ({ ...prev, [memberId]: result.error ?? "Failed to send." }));
    }
  }

  async function handleSendAllConfirmations() {
    const targets = filteredPendingConfirmation.filter((m) => m.email);
    if (targets.length === 0) return;
    setSendingAll(true);
    setSendAllProgress({ done: 0, total: targets.length });
    for (let i = 0; i < targets.length; i++) {
      const member = targets[i];
      const result = await sendConfirmationToMember(member.id);
      if (result.success) {
        setSentIds((prev) => new Set(prev).add(member.id));
        setPendingConfirmation((prev) => prev.filter((m) => m.id !== member.id));
      } else {
        setSendErrors((prev) => ({ ...prev, [member.id]: result.error ?? "Failed to send." }));
      }
      setSendAllProgress({ done: i + 1, total: targets.length });
    }
    setSendingAll(false);
  }

  return (
    <div className="flex flex-col gap-6 animate-fade-in">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-extrabold" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>Dashboard</h1>
          <p className="text-sm mt-0.5" style={{ color: "rgba(248,240,230,0.5)" }}>Overview of all discipleship activity</p>
        </div>
        <button
          onClick={() => setLinksOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-bold text-sm transition-all shrink-0"
          style={{ fontFamily: "Barlow Condensed, sans-serif", background: "rgba(91,45,142,0.12)", color: "#b47fea", border: "1px solid rgba(91,45,142,0.3)" }}
        >
          <Link2 size={15} /> Links
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard label="Total Members" value={s.totalMembers} sub="registered" accent="amber" icon={<Users size={20} style={{ color: "var(--cla-amber)" }} />} />
        <StatCard label="Never Attended" value={neverAttendedMembers.length} sub="need follow-up — click to view" accent="red" icon={<ClipboardList size={20} style={{ color: "#ff6b6b" }} />} onClick={() => setNeverAttendedOpen(true)} />
        <StatCard label="No Confirmation Email" value={pendingConfirmation.length} sub="click to send manually" accent="red" icon={<MailWarning size={20} style={{ color: "#ff6b6b" }} />} onClick={() => setConfirmationOpen(true)} />
        <StatCard label="Classes Full" value={s.classesAtCapacity} sub={`of ${s.totalClasses} classes`} accent="amber" icon={<AlertTriangle size={20} style={{ color: "var(--cla-amber)" }} />} />
        <StatCard label="Open Classes" value={s.classesWithOpenSpots} sub="accepting members" accent="purple" icon={<CheckCircle2 size={20} style={{ color: "#b47fea" }} />} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="cla-card p-5">
          <div className="flex items-center justify-between gap-3 mb-1 flex-wrap">
            <h2 className="text-lg font-bold" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>Attendance Trend</h2>
            <div className="relative">
              <select
                value={weeksToShow}
                onChange={(e) => setWeeksToShow(Number(e.target.value))}
                className="cla-input appearance-none pr-7 text-sm"
                style={{ width: "auto", minHeight: 34, padding: "6px 28px 6px 10px" }}
              >
                {WEEK_OPTIONS.map((n) => <option key={n} value={n}>Last {n} Sundays</option>)}
              </select>
              <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "rgba(248,240,230,0.4)" }} />
            </div>
          </div>
          {availableSessionCount > 0 && availableSessionCount < weeksToShow && (
            <p className="text-xs mb-3" style={{ color: "rgba(248,240,230,0.4)" }}>
              Only {availableSessionCount} Sunday{availableSessionCount !== 1 ? "s" : ""} recorded so far — showing all of them.
            </p>
          )}
          {attendanceTrend.length === 0 ? (
            <p className="text-center py-16 text-sm" style={{ color: "rgba(248,240,230,0.4)" }}>No attendance recorded yet.</p>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={attendanceTrend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="week" stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.5)", fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={50} />
                <YAxis stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.5)", fontSize: 12 }} allowDecimals={false} />
                <Tooltip content={<CustomTooltip />} />
                <Line type="monotone" dataKey="count" name="Attendance" stroke={AMBER_LIGHT} strokeWidth={2.5} dot={{ fill: AMBER, r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="cla-card p-5">
          <h2 className="text-lg font-bold mb-4" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>Members by Service Slot</h2>
          {s.slotDistribution.length === 0 ? (
            <p className="text-center py-12 text-sm" style={{ color: "rgba(248,240,230,0.4)" }}>No slot data yet.</p>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={s.slotDistribution} cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={4} dataKey="value">
                  {s.slotDistribution.map((_, idx) => <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />)}
                </Pie>
                <Tooltip content={<CustomTooltip />} />
                <Legend formatter={(value) => <span style={{ color: "rgba(248,240,230,0.7)", fontSize: 12 }}>{value}</span>} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      <div className="cla-card p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
          <div>
            <h2 className="text-lg font-bold" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>Class Attendance Follow-up</h2>
            <p className="text-sm mt-0.5" style={{ color: "rgba(248,240,230,0.45)" }}>
              Compare class attendance to identify facilitators who may need follow-up.
            </p>
          </div>
          <div className="flex gap-2 flex-wrap">
            <div className="relative">
              <select value={attendancePeriod} onChange={(e) => setAttendancePeriod(e.target.value as typeof attendancePeriod)} className="cla-input appearance-none pr-7 text-sm" style={{ width: "auto", minHeight: 34, padding: "6px 28px 6px 10px" }}>
                <option value="month">Particular month</option>
                <option value="range">Date range</option>
                <option value="sunday">One Sunday</option>
                <option value="all">All time</option>
              </select>
              <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "rgba(248,240,230,0.4)" }} />
            </div>
            {attendancePeriod === "month" && <input type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} className="cla-input text-sm" style={{ width: "auto", minHeight: 34, padding: "6px 10px", colorScheme: "dark" }} />}
            {attendancePeriod === "sunday" && (
              <div className="relative">
                <select value={selectedSunday} onChange={(e) => setSelectedSunday(e.target.value)} className="cla-input appearance-none pr-7 text-sm" style={{ width: "auto", minHeight: 34, padding: "6px 28px 6px 10px" }}>
                  {recordedSundays.map((date) => <option key={date} value={date}>{formatDateShort(date)}</option>)}
                </select>
                <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "rgba(248,240,230,0.4)" }} />
              </div>
            )}
            {attendancePeriod === "range" && <><input type="date" value={rangeStart} onChange={(e) => setRangeStart(e.target.value)} aria-label="Attendance range start" className="cla-input text-sm" style={{ width: 142, minHeight: 34, padding: "6px 8px", colorScheme: "dark" }} /><input type="date" value={rangeEnd} onChange={(e) => setRangeEnd(e.target.value)} aria-label="Attendance range end" className="cla-input text-sm" style={{ width: 142, minHeight: 34, padding: "6px 8px", colorScheme: "dark" }} /></>}
          </div>
        </div>

        {classAttendanceSummary && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
            <div className="p-3 rounded-lg" style={{ background: "rgba(74,222,128,0.08)", border: "1px solid rgba(74,222,128,0.25)" }}>
              <p className="text-xs uppercase tracking-widest flex items-center gap-1.5" style={{ color: "#4ade80", fontFamily: "Barlow Condensed, sans-serif" }}><Trophy size={14} /> Highest attendance</p>
              <p className="font-bold mt-1">{classAttendanceSummary.highest.label}</p>
              <p className="text-sm" style={{ color: "rgba(248,240,230,0.55)" }}>{classAttendanceSummary.highest.count} attendance record{classAttendanceSummary.highest.count !== 1 ? "s" : ""} · {classAttendanceSummary.highest.facilitator_name ?? "No facilitator assigned"}</p>
            </div>
            <div className="p-3 rounded-lg" style={{ background: "rgba(255,107,107,0.08)", border: "1px solid rgba(255,107,107,0.25)" }}>
              <p className="text-xs uppercase tracking-widest flex items-center gap-1.5" style={{ color: "#ff6b6b", fontFamily: "Barlow Condensed, sans-serif" }}><TrendingDown size={14} /> Lowest attendance</p>
              <p className="font-bold mt-1">{classAttendanceSummary.lowest.label}</p>
              <p className="text-sm" style={{ color: "rgba(248,240,230,0.55)" }}>{classAttendanceSummary.lowest.count} attendance record{classAttendanceSummary.lowest.count !== 1 ? "s" : ""} · {classAttendanceSummary.lowest.facilitator_name ?? "No facilitator assigned"}</p>
            </div>
          </div>
        )}

        {classAttendance.length === 0 ? (
          <p className="text-center py-12 text-sm" style={{ color: "rgba(248,240,230,0.4)" }}>No active classes to compare.</p>
        ) : !classAttendanceSummary ? (
          <p className="text-center py-12 text-sm" style={{ color: "rgba(248,240,230,0.4)" }}>No attendance records in this period.</p>
        ) : (
          <ResponsiveContainer width="100%" height={Math.max(260, classAttendance.length * 34)}>
            <BarChart data={classAttendance} layout="vertical" margin={{ top: 0, right: 48, left: 10, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" horizontal={false} />
              <XAxis type="number" allowDecimals={false} stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.5)", fontSize: 12 }} />
              <YAxis type="category" dataKey="label" width={115} stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.55)", fontSize: 10 }} />
              <Tooltip content={<CustomTooltip />} />
              <Bar dataKey="count" name="Attendance" radius={[0, 3, 3, 0]}>
                {classAttendance.map((cls) => <Cell key={cls.id} fill={cls.id === classAttendanceSummary.highest.id ? "#4ade80" : cls.id === classAttendanceSummary.lowest.id ? "#ff6b6b" : AMBER} />)}
                <LabelList dataKey="count" content={<AttendanceBarLabel />} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="cla-card p-5">
        <h2 className="text-lg font-bold mb-4" style={{ fontFamily: "Barlow Condensed, sans-serif" }}>
          Class Fill Levels — {s.totalClasses} Classes
        </h2>
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={s.classFillData} margin={{ top: 0, right: 0, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
            <XAxis dataKey="name" stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.4)", fontSize: 10 }} interval={0} angle={-45} textAnchor="end" height={50} />
            <YAxis stroke="rgba(248,240,230,0.3)" tick={{ fill: "rgba(248,240,230,0.5)", fontSize: 12 }} />
            <Tooltip content={<CustomTooltip />} />
            <Bar dataKey="count" name="Members" fill={AMBER} radius={[3, 3, 0, 0]} />
            <Bar dataKey="max"   name="Capacity" fill="rgba(228,148,12,0.15)" radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Links Modal */}
      <Modal open={linksOpen} onClose={() => setLinksOpen(false)} title="Public Links" maxWidth="520px">
        <div className="flex flex-col gap-3">
          <p className="text-sm" style={{ color: "rgba(248,240,230,0.55)" }}>
            Share these with members — each copies the full URL for whatever domain you're on.
          </p>
          {PUBLIC_LINKS.map(({ path, label, description, icon: Icon }) => (
            <div key={path} className="flex items-center gap-3 p-3 rounded-xl" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
              <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ background: "rgba(91,45,142,0.15)", color: "#b47fea" }}>
                <Icon size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold">{label}</p>
                <p className="text-xs mt-0.5" style={{ color: "rgba(248,240,230,0.45)" }}>{description}</p>
              </div>
              <CopyLinkButton path={path} label="Copy" />
            </div>
          ))}
        </div>
      </Modal>

      {/* Pending Confirmation Email Modal */}
      <Modal open={confirmationOpen} onClose={closeConfirmationModal} title={`No Confirmation Email — ${pendingConfirmation.length}`} maxWidth="760px">
        <div className="flex flex-col gap-4">
          <p className="text-sm" style={{ color: "rgba(248,240,230,0.55)" }}>
            These members registered but never received (or haven't yet received) their confirmation email — either it failed to send, or they registered before this feature existed. Send individually, or send to everyone below who has an email on file.
          </p>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "rgba(248,240,230,0.4)" }} />
              <input
                type="search"
                value={confirmationSearch}
                onChange={(e) => setConfirmationSearch(e.target.value)}
                placeholder="Search name, phone, or email…"
                className="cla-input w-full pl-9 text-sm"
              />
            </div>
            <button
              onClick={handleSendAllConfirmations}
              disabled={sendingAll || filteredPendingConfirmation.filter((m) => m.email).length === 0}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold shrink-0 transition-all"
              style={{ fontFamily: "Barlow Condensed, sans-serif", background: "rgba(200,212,0,0.12)", color: "#C8D400", border: "1px solid rgba(200,212,0,0.3)", opacity: sendingAll ? 0.7 : 1 }}
            >
              <Send size={13} />
              {sendingAll && sendAllProgress ? `Sending ${sendAllProgress.done}/${sendAllProgress.total}…` : "Send All (with email)"}
            </button>
          </div>

          {filteredPendingConfirmation.length === 0 ? (
            <p className="text-sm text-center py-8" style={{ color: "rgba(248,240,230,0.3)" }}>
              {confirmationSearch ? "No results match this search." : "Everyone has received their confirmation email. 🎉"}
            </p>
          ) : (
            <div className="flex flex-col gap-2 max-h-96 overflow-y-auto pr-1">
              {filteredPendingConfirmation.map((m) => {
                const fullName = m.other_name ? `${m.first_name} ${m.other_name} ${m.last_name}` : `${m.first_name} ${m.last_name}`;
                const isSending = sendingId === m.id;
                const justSent = sentIds.has(m.id);
                return (
                  <div key={m.id} className="flex items-center gap-3 px-3 py-2.5 rounded-lg" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{fullName}</p>
                      <p className="text-xs mt-0.5 truncate" style={{ color: "rgba(248,240,230,0.45)" }}>
                        {m.class_name ? `${m.class_name} · ` : ""}{m.email ?? "No email on file"}
                      </p>
                      {sendErrors[m.id] && <p className="text-xs mt-0.5" style={{ color: "#ff6b6b" }}>{sendErrors[m.id]}</p>}
                    </div>
                    <button
                      onClick={() => handleSendConfirmation(m.id)}
                      disabled={!m.email || isSending || sendingAll}
                      className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-bold shrink-0 transition-all"
                      style={{
                        background: justSent ? "rgba(200,212,0,0.12)" : "rgba(228,148,12,0.12)",
                        color: justSent ? "#C8D400" : !m.email ? "rgba(248,240,230,0.3)" : "var(--cla-amber)",
                        border: `1px solid ${justSent ? "rgba(200,212,0,0.3)" : "rgba(228,148,12,0.3)"}`,
                        cursor: !m.email ? "not-allowed" : "pointer",
                      }}
                      title={!m.email ? "No email on file" : undefined}
                    >
                      {isSending ? <span className="spinner" style={{ width: 11, height: 11, borderWidth: 1.5, borderTopColor: "currentColor", borderColor: "rgba(0,0,0,0.15)" }} />
                        : justSent ? <Check size={12} /> : <Send size={12} />}
                      {isSending ? "Sending…" : justSent ? "Sent" : "Send"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      {/* Never Attended Modal */}
      <Modal open={neverAttendedOpen} onClose={closeNeverAttendedModal} title={`Never Attended — ${neverAttendedMembers.length}`} maxWidth="760px">
        <div className="flex flex-col gap-4">
          <p className="text-sm" style={{ color: "rgba(248,240,230,0.55)" }}>
            Registered members with zero attendance records. Reach out before removing anyone.
          </p>
          <div className="flex gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "rgba(248,240,230,0.35)" }} />
              <input type="text" placeholder="Search by name, phone, or email…" value={neverAttendedSearch}
                onChange={(e) => setNeverAttendedSearch(e.target.value)} className="cla-input pl-9 text-sm" />
            </div>
            <button onClick={() => exportNeverAttendedCSV(filteredNeverAttended)} disabled={filteredNeverAttended.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition-all shrink-0"
              style={{ fontFamily: "Barlow Condensed, sans-serif", background: "rgba(228,148,12,0.1)", color: "var(--cla-amber)", border: "1px solid rgba(228,148,12,0.2)", opacity: filteredNeverAttended.length === 0 ? 0.5 : 1 }}>
              <Download size={14} /> Export CSV
            </button>
          </div>

          {/* Bulk selection bar */}
          {selectedIds.size > 0 && (
            <div className="flex items-center gap-3 px-4 py-3 rounded-xl flex-wrap" style={{ background: "rgba(192,40,40,0.12)", border: "1px solid rgba(192,40,40,0.3)" }}>
              <span className="text-sm font-bold" style={{ color: "#ff6b6b" }}>
                {selectedIds.size} selected
              </span>
              <div className="ml-auto flex items-center gap-2 flex-wrap">
                <button onClick={() => { setSelectedIds(new Set()); setBulkDeleteConfirm(false); }} className="text-xs px-3 py-1.5 rounded-lg"
                  style={{ color: "rgba(248,240,230,0.5)", border: "1px solid rgba(255,255,255,0.1)" }}>
                  Cancel
                </button>
                {!bulkDeleteConfirm && (
                  <button onClick={() => setBulkDeleteConfirm(true)} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-bold"
                    style={{ background: "rgba(192,40,40,0.25)", color: "#ff6b6b", border: "1px solid rgba(192,40,40,0.4)" }}>
                    <Trash2 size={12} /> Delete Selected
                  </button>
                )}
              </div>
            </div>
          )}

          {bulkDeleteConfirm && (
            <div className="flex flex-col gap-3 p-4 rounded-xl" style={{ background: "rgba(192,40,40,0.15)", border: "2px solid rgba(192,40,40,0.5)" }}>
              <div className="flex items-start gap-2">
                <AlertTriangle size={18} style={{ color: "#ff4444", flexShrink: 0, marginTop: 1 }} />
                <p className="text-sm font-bold" style={{ color: "#ff4444" }}>
                  This deletes {selectedIds.size} member{selectedIds.size !== 1 ? "s" : ""}. They'll be moved to the Recycle Bin (Settings → Danger Zone) and recoverable for 15 days — after that, gone for good.
                </p>
              </div>
              {bulkDeleteError && <p className="text-xs" style={{ color: "#ff6b6b" }}>{bulkDeleteError}</p>}
              <div className="flex gap-2">
                <button onClick={() => setBulkDeleteConfirm(false)} className="flex-1 py-2 rounded-lg text-sm font-bold" style={{ border: "1px solid rgba(255,255,255,0.15)", color: "rgba(248,240,230,0.6)" }}>Cancel</button>
                <button onClick={handleBulkDelete} disabled={bulkDeleting} className="flex-1 py-2 rounded-lg text-sm font-bold"
                  style={{ background: "#8b1a1a", color: "#fff", border: "1px solid rgba(192,40,40,0.5)" }}>
                  {bulkDeleting ? "Deleting…" : `Yes, delete ${selectedIds.size}`}
                </button>
              </div>
            </div>
          )}

          {filteredNeverAttended.length === 0 ? (
            <p className="text-center py-12 text-sm" style={{ color: "rgba(248,240,230,0.4)" }}>
              {neverAttendedMembers.length === 0 ? "Everyone has attended at least once. 🎉" : "No matches for that search."}
            </p>
          ) : (
            <div className="rounded-xl overflow-hidden" style={{ background: "var(--cla-bg-card)", border: "1px solid rgba(228,148,12,0.15)" }}>
              <div className="overflow-x-auto" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table className="cla-table" style={{ minWidth: "600px" }}>
                  <thead>
                    <tr>
                      <th style={{ width: 36 }}>
                        <input type="checkbox"
                          checked={filteredNeverAttended.length > 0 && filteredNeverAttended.every((m) => selectedIds.has(m.id))}
                          onChange={toggleSelectAll}
                          style={{ accentColor: "var(--cla-amber)", cursor: "pointer" }}
                        />
                      </th>
                      <th>Name</th><th>Phone</th><th>Email</th><th>Slot</th><th>Class</th><th>Registered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredNeverAttended.map((m) => {
                      const isChecked = selectedIds.has(m.id);
                      return (
                        <tr key={m.id} style={isChecked ? { background: "rgba(192,40,40,0.06)" } : undefined}>
                          <td>
                            <input type="checkbox" checked={isChecked} onChange={() => toggleSelect(m.id)}
                              style={{ accentColor: "var(--cla-amber)", cursor: "pointer" }} />
                          </td>
                          <td className="font-semibold">
                            {m.first_name} {m.last_name}
                            {m.other_name && <span className="ml-1.5 font-normal text-xs" style={{ color: "rgba(248,240,230,0.45)" }}>({m.other_name})</span>}
                          </td>
                          <td style={{ color: "rgba(248,240,230,0.7)" }}>{m.phone}</td>
                          <td style={{ color: "rgba(248,240,230,0.55)" }}>{m.email ?? <span style={{ color: "rgba(248,240,230,0.25)" }}>—</span>}</td>
                          <td><SlotBadge slot={m.preferred_slot} /></td>
                          <td style={{ color: "rgba(248,240,230,0.7)" }}>{m.class_name ?? <span style={{ color: "rgba(248,240,230,0.3)" }}>Unassigned</span>}</td>
                          <td className="text-sm" style={{ color: "rgba(248,240,230,0.5)" }}>{new Date(m.registered_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-3 text-xs" style={{ borderTop: "1px solid rgba(255,255,255,0.05)", color: "rgba(248,240,230,0.4)" }}>
                Showing {filteredNeverAttended.length} of {neverAttendedMembers.length}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
