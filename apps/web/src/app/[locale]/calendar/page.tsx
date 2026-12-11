"use client";

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { AppShell } from "../../../components/layout/AppShell";
import { PageHeader } from "../../../components/layout/PageHeader";
import { Badge } from "../../../components/ui/Badge";
import { Modal } from "../../../components/ui/Modal";
import { Button, ButtonLink } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { StatCard } from "../../../components/ui/StatCard";
import { INITIAL_DOCTORS } from "../../../lib/clinical-data";
import { fetchAppointments, fetchPatients, scheduleAppointment, deleteAppointment, deletePatientRecord } from "../../../lib/clinical-api";
import { getDictionarySync } from "../../../i18n/get-dictionary";
import type { Appointment, Patient } from "../../../lib/clinical-data";
import { getStoredSessionUser } from "../../../lib/session";

type CalendarView = "Day" | "Week" | "Month" | "Agenda";

/** Local (Cairo) calendar date as YYYY-MM-DD. Do not use toISOString: it shifts to UTC and can be a day early. */
function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Calendar: three months back through three months ahead. */
function calendarWindow(): { from: string; to: string } {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  const to = new Date(now.getFullYear(), now.getMonth() + 4, 0);
  return { from: toIsoDate(from), to: toIsoDate(to) };
}

function statusBadgeVariant(status: string): "gold" | "amber" | "rose" | "neutral" {
  switch (status) {
    case "COMPLETED":
      return "neutral";
    case "CONFIRMED":
      return "gold";
    case "CANCELLED":
    case "NO_SHOW":
      return "rose";
    case "PENDING":
      return "amber";
    default:
      return "neutral";
  }
}

function statusAccent(status: string): string {
  switch (status) {
    case "COMPLETED":
      return "bg-black";
    case "CONFIRMED":
      return "bg-[#caa95a]";
    case "CANCELLED":
    case "NO_SHOW":
      return "bg-[#9f1239]/70";
    case "PENDING":
      return "bg-[#caa95a]/45";
    default:
      return "bg-black/20";
  }
}

function statusDot(status: string): string {
  switch (status) {
    case "COMPLETED":
      return "bg-black";
    case "CONFIRMED":
      return "bg-[#caa95a]";
    case "CANCELLED":
    case "NO_SHOW":
      return "bg-[#9f1239]";
    case "PENDING":
      return "bg-[#caa95a]/50";
    default:
      return "bg-black/25";
  }
}

const fieldClass =
  "rounded-xl border border-black/10 bg-white px-3 py-1.5 text-xs text-primary focus:border-[#caa95a] focus:outline-none";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/** Parse display times like "10:30 AM", "9:00AM", or "21:15" into hour 0–23. */
function parseAppointmentHour(time: string): number | null {
  const raw = (time || "").trim();
  if (!raw) return null;
  const meridiem = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (meridiem) {
    let hours = Number(meridiem[1]);
    const meridian = meridiem[3].toUpperCase();
    if (meridian === "PM" && hours < 12) hours += 12;
    if (meridian === "AM" && hours === 12) hours = 0;
    return Number.isFinite(hours) ? hours : null;
  }
  const twentyFour = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (twentyFour) {
    const hours = Number(twentyFour[1]);
    return hours >= 0 && hours <= 23 ? hours : null;
  }
  return null;
}

function hourToSlotLabel(hour: number): string {
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const meridian = hour < 12 ? "AM" : "PM";
  return `${String(hour12).padStart(2, "0")}:00 ${meridian}`;
}

function toDateKey(date: Date): string {
  return toIsoDate(date);
}

function parseDateKey(dateKey: string): Date {
  return new Date(`${dateKey}T12:00:00`);
}

function startOfWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay(); // 0 Sun
  d.setDate(d.getDate() - day);
  d.setHours(12, 0, 0, 0);
  return d;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1, 12);
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function canStartVisit(status: Appointment["status"]): boolean {
  return status === "PENDING" || status === "CONFIRMED";
}

function CalendarPageContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const locale = (params?.locale as string) || "en";
  const isAr = locale === "ar";
  const dict = getDictionarySync(locale);
  const dayScrollRef = useRef<HTMLDivElement>(null);

  const [currentView, setCurrentView] = useState<CalendarView>("Day");
  const [selectedDoctor, setSelectedDoctor] = useState("ALL");
  const [selectedDate, setSelectedDate] = useState(() => toDateKey(new Date()));
  const [isBookingOpen, setIsBookingOpen] = useState(false);
  const [prefillTime, setPrefillTime] = useState("10:00 AM");
  const [prefillPatientCode, setPrefillPatientCode] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [showQuietHours, setShowQuietHours] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<
    | { type: "reservation"; appointment: Appointment }
    | { type: "patient"; appointment: Appointment }
    | null
  >(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  useEffect(() => {
    setIsAdmin((getStoredSessionUser()?.role ?? "DOCTOR") === "ADMIN");
  }, []);

  useEffect(() => {
    async function loadData() {
      const [apts, pts] = await Promise.all([
        fetchAppointments(undefined, calendarWindow()),
        fetchPatients(),
      ]);
      setAppointments(apts);
      setPatients(pts);
    }
    loadData();
  }, []);

  useEffect(() => {
    const bookPatient = searchParams?.get("bookPatient") || "";
    if (!bookPatient) return;
    setPrefillPatientCode(bookPatient);
    setIsBookingOpen(true);
  }, [searchParams]);

  const selected = useMemo(() => parseDateKey(selectedDate), [selectedDate]);
  const todayKey = useMemo(() => toDateKey(new Date()), []);

  const doctorFiltered = useMemo(() => {
    return appointments.filter(
      (a) =>
        a.status !== "CANCELLED" &&
        (selectedDoctor === "ALL" || a.doctorName.includes(selectedDoctor)),
    );
  }, [appointments, selectedDoctor]);

  const dayAppointments = useMemo(() => {
    return doctorFiltered
      .filter((a) => !a.date || a.date === selectedDate)
      .sort((a, b) => (parseAppointmentHour(a.time) ?? 99) - (parseAppointmentHour(b.time) ?? 99));
  }, [doctorFiltered, selectedDate]);

  const weekDays = useMemo(() => {
    const start = startOfWeek(selected);
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }, [selected]);

  const weekAppointmentsByDate = useMemo(() => {
    const keys = new Set(weekDays.map(toDateKey));
    const map = new Map<string, Appointment[]>();
    for (const key of keys) map.set(key, []);
    for (const appt of doctorFiltered) {
      if (!appt.date || !keys.has(appt.date)) continue;
      map.get(appt.date)!.push(appt);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (parseAppointmentHour(a.time) ?? 99) - (parseAppointmentHour(b.time) ?? 99));
    }
    return map;
  }, [doctorFiltered, weekDays]);

  const monthGrid = useMemo(() => {
    const monthStart = startOfMonth(selected);
    const gridStart = startOfWeek(monthStart);
    return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  }, [selected]);

  const monthAppointmentsByDate = useMemo(() => {
    const y = selected.getFullYear();
    const m = selected.getMonth();
    const map = new Map<string, Appointment[]>();
    for (const appt of doctorFiltered) {
      if (!appt.date) continue;
      const d = parseDateKey(appt.date);
      if (d.getFullYear() !== y || d.getMonth() !== m) continue;
      const list = map.get(appt.date) ?? [];
      list.push(appt);
      map.set(appt.date, list);
    }
    return map;
  }, [doctorFiltered, selected]);

  const timeSlots = useMemo(() => Array.from({ length: 24 }, (_, hour) => hourToSlotLabel(hour)), []);

  const appointmentsByHour = useMemo(() => {
    const map = new Map<number, Appointment[]>();
    for (const appt of dayAppointments) {
      const hour = parseAppointmentHour(appt.time);
      if (hour === null) continue;
      const list = map.get(hour) ?? [];
      list.push(appt);
      map.set(hour, list);
    }
    return map;
  }, [dayAppointments]);

  const visibleHours = useMemo(() => {
    const booked = Array.from(appointmentsByHour.keys());
    if (showQuietHours || booked.length === 0) {
      return Array.from({ length: 24 }, (_, h) => h);
    }
    const min = Math.max(0, Math.min(...booked) - 1);
    const max = Math.min(23, Math.max(...booked) + 1);
    // Prefer clinic daytime band when bookings are sparse
    const start = Math.min(min, 8);
    const end = Math.max(max, 20);
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  }, [appointmentsByHour, showQuietHours]);

  const bookedCount = dayAppointments.length;
  const confirmedCount = dayAppointments.filter((a) => a.status === "CONFIRMED").length;
  const weekBookedCount = useMemo(
    () => Array.from(weekAppointmentsByDate.values()).reduce((n, list) => n + list.length, 0),
    [weekAppointmentsByDate],
  );
  const monthBookedCount = useMemo(
    () => Array.from(monthAppointmentsByDate.values()).reduce((n, list) => n + list.length, 0),
    [monthAppointmentsByDate],
  );

  const formattedDate = useMemo(() => {
    try {
      if (currentView === "Week") {
        const start = weekDays[0];
        const end = weekDays[6];
        const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
        return `${start.toLocaleDateString(isAr ? "ar-EG" : "en-GB", opts)} – ${end.toLocaleDateString(
          isAr ? "ar-EG" : "en-GB",
          { ...opts, year: "numeric" },
        )}`;
      }
      if (currentView === "Month") {
        return selected.toLocaleDateString(isAr ? "ar-EG" : "en-GB", {
          month: "long",
          year: "numeric",
        });
      }
      return selected.toLocaleDateString(isAr ? "ar-EG" : "en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return selectedDate;
    }
  }, [selectedDate, isAr, currentView, weekDays, selected]);

  useEffect(() => {
    if (currentView !== "Day" || !dayScrollRef.current) return;
    const firstBooked = Math.min(...Array.from(appointmentsByHour.keys()), 9);
    const el = dayScrollRef.current.querySelector(`[data-hour="${firstBooked}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [currentView, selectedDate, appointmentsByHour]);

  function shiftRange(delta: number) {
    const next = parseDateKey(selectedDate);
    if (currentView === "Week") next.setDate(next.getDate() + delta * 7);
    else if (currentView === "Month") next.setMonth(next.getMonth() + delta);
    else next.setDate(next.getDate() + delta);
    setSelectedDate(toDateKey(next));
  }

  function openBooking(time?: string, date?: string) {
    if (time) setPrefillTime(time);
    if (date) setSelectedDate(date);
    setIsBookingOpen(true);
  }

  function closeBooking() {
    setIsBookingOpen(false);
    setPrefillPatientCode("");
  }

  function visitStartHref(appt: Appointment) {
    const complaint = encodeURIComponent(appt.chiefComplaint || appt.procedure || "");
    return `/${locale}/patients/${appt.patientCode}/visit/new?appointmentId=${encodeURIComponent(appt.id)}&chiefComplaint=${complaint}&returnTo=calendar`;
  }

  function selectDayAndShow(dateKey: string) {
    setSelectedDate(dateKey);
    setCurrentView("Day");
  }

  function closeDeleteConfirm() {
    if (isDeleting) return;
    setPendingDelete(null);
    setDeleteError("");
  }

  async function confirmPendingDelete() {
    if (!pendingDelete || !isAdmin) return;
    setIsDeleting(true);
    setDeleteError("");
    try {
      if (pendingDelete.type === "reservation") {
        await deleteAppointment(pendingDelete.appointment.id);
      } else {
        await deletePatientRecord(pendingDelete.appointment.patientCode);
      }
      const [apts, pts] = await Promise.all([
        fetchAppointments(undefined, calendarWindow()),
        fetchPatients(),
      ]);
      setAppointments(apts);
      setPatients(pts);
      setPendingDelete(null);
    } catch {
      setDeleteError(
        isAr ? "تعذر إتمام الحذف. حاول مرة أخرى." : "Could not complete delete. Please try again.",
      );
    } finally {
      setIsDeleting(false);
    }
  }

  function renderAppointmentActions(appt: Appointment) {
    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {appt.status === "COMPLETED" ? (
          <span className="inline-flex items-center text-[11px] font-semibold text-secondary">
            {dict.calendar.visitCompleted}
          </span>
        ) : null}
        {canStartVisit(appt.status) ? (
          <ButtonLink href={visitStartHref(appt)} variant="primary" size="xs">
            {dict.calendar.startVisit}
          </ButtonLink>
        ) : (
          <ButtonLink href={`/${locale}/patients/${appt.patientCode}`} variant="secondary" size="xs">
            {dict.patients.table.viewChart}
          </ButtonLink>
        )}
        {isAdmin ? (
          <details className="relative">
            <summary
              aria-label={isAr ? "المزيد" : "More actions"}
              className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg border border-black/10 bg-white text-secondary hover:border-[#caa95a]/60 hover:text-primary [&::-webkit-details-marker]:hidden"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <circle cx="5" cy="12" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="19" cy="12" r="1.6" />
              </svg>
            </summary>
            <div className="absolute end-0 z-20 mt-1 flex min-w-[11rem] flex-col gap-0.5 rounded-xl border border-black/10 bg-white p-1 shadow-lg">
              {canStartVisit(appt.status) ? (
                <Link
                  href={`/${locale}/patients/${appt.patientCode}`}
                  className="rounded-lg px-3 py-2 text-start text-xs font-medium text-primary hover:bg-black/[0.04]"
                >
                  {dict.patients.table.viewChart}
                </Link>
              ) : null}
              <button
                type="button"
                className="rounded-lg px-3 py-2 text-start text-xs font-medium text-[#9f1239] hover:bg-[#9f1239]/[0.06]"
                onClick={(e) => {
                  e.currentTarget.closest("details")?.removeAttribute("open");
                  setDeleteError("");
                  setPendingDelete({ type: "reservation", appointment: appt });
                }}
              >
                {dict.calendar.deleteReservation}
              </button>
              <button
                type="button"
                className="rounded-lg px-3 py-2 text-start text-xs font-medium text-[#9f1239] hover:bg-[#9f1239]/[0.06]"
                onClick={(e) => {
                  e.currentTarget.closest("details")?.removeAttribute("open");
                  setDeleteError("");
                  setPendingDelete({ type: "patient", appointment: appt });
                }}
              >
                {dict.calendar.deletePatient}
              </button>
            </div>
          </details>
        ) : canStartVisit(appt.status) ? (
          <ButtonLink href={`/${locale}/patients/${appt.patientCode}`} variant="ghost" size="xs">
            {dict.patients.table.viewChart}
          </ButtonLink>
        ) : null}
      </div>
    );
  }

  function renderDayAppointmentCard(appt: Appointment) {
    return (
      <div
        key={appt.id}
        className="relative rounded-xl border border-black/10 bg-white px-3 py-2.5 transition-colors hover:border-[#caa95a]/50"
      >
        <div className={`absolute inset-y-2 start-0 w-0.5 rounded-full ${statusAccent(appt.status)}`} />
        <div className="ps-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black text-[10px] font-bold text-[#dfbf70]">
              {initials(appt.patientName)}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-sm text-primary truncate">{appt.patientName}</span>
                <span className="font-mono text-[10px] text-secondary">{appt.patientCode}</span>
                <Badge variant={statusBadgeVariant(appt.status)} size="sm">
                  {appt.status}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-primary truncate">{appt.procedure}</p>
              <p className="text-[11px] text-secondary truncate">
                <span className="font-mono font-bold text-gold">{appt.time}</span>
                <span className="mx-1 text-muted">·</span>
                {appt.doctorName}
              </p>
            </div>
          </div>
          {renderAppointmentActions(appt)}
        </div>
      </div>
    );
  }

  const weekdayLabels = useMemo(() => {
    const base = startOfWeek(new Date());
    return Array.from({ length: 7 }, (_, i) =>
      addDays(base, i).toLocaleDateString(isAr ? "ar-EG" : "en-GB", { weekday: "short" }),
    );
  }, [isAr]);

  const metricBooked =
    currentView === "Week" ? weekBookedCount : currentView === "Month" ? monthBookedCount : bookedCount;
  const metricLabel =
    currentView === "Week"
      ? isAr
        ? "مواعيد الأسبوع"
        : "This week"
      : currentView === "Month"
        ? isAr
          ? "مواعيد الشهر"
          : "This month"
        : isAr
          ? "مواعيد اليوم"
          : "Today";

  return (
    <AppShell locale={locale}>
      <div className="space-y-4">
        <PageHeader
          title={dict.calendar.title}
          subtitle={dict.calendar.subtitle}
          actions={
            <>
              <ButtonLink href={`/${locale}/reservations`} variant="secondary" size="sm">
                {dict.nav.reservations}
              </ButtonLink>
              <Button type="button" variant="primary" size="sm" onClick={() => openBooking()}>
                {dict.calendar.bookAppointment}
              </Button>
            </>
          }
        />

        <div className="stat-grid !grid-cols-3">
          <StatCard label={metricLabel} value={metricBooked} />
          <StatCard
            label={isAr ? "مؤكدة اليوم" : "Confirmed today"}
            value={confirmedCount}
            tone="gold"
          />
          <StatCard
            label={isAr ? "ساعات محجوزة" : "Busy hours"}
            value={appointmentsByHour.size}
          />
        </div>

        {/* Controls */}
        <div className="rounded-2xl border border-black/10 bg-white p-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => shiftRange(-1)}
                className="!px-2 shrink-0"
                aria-label={isAr ? "السابق" : "Previous"}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d={isAr ? "M9 5l7 7-7 7" : "M15 19l-7-7 7-7"}
                  />
                </svg>
              </Button>
              <p className="min-w-0 flex-1 truncate px-2 text-center text-sm font-bold text-primary sm:text-start">
                {formattedDate}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => shiftRange(1)}
                className="!px-2 shrink-0"
                aria-label={isAr ? "التالي" : "Next"}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d={isAr ? "M15 19l-7-7 7-7" : "M9 5l7 7-7 7"}
                  />
                </svg>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setSelectedDate(todayKey)}
                className="hidden sm:inline-flex shrink-0"
              >
                {isAr ? "اليوم" : "Today"}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className={fieldClass}
              />
              {isAdmin ? (
                <select
                  value={selectedDoctor}
                  onChange={(e) => setSelectedDoctor(e.target.value)}
                  className={fieldClass}
                >
                  <option value="ALL">
                    {dict.calendar.filterDoctor}: {isAr ? "الكل" : "All"}
                  </option>
                  {INITIAL_DOCTORS.map((d) => (
                    <option key={d.id} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>
              ) : null}

              <div className="flex items-center gap-0.5 rounded-xl border border-black/10 bg-white p-0.5">
                {(["Day", "Week", "Month", "Agenda"] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    onClick={() => setCurrentView(view)}
                    aria-pressed={currentView === view}
                    className={`h-8 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors ${
                      currentView === view
                        ? "bg-black text-white"
                        : "text-secondary hover:bg-black/[0.04] hover:text-primary"
                    }`}
                  >
                    {view === "Day"
                      ? dict.calendar.views.day
                      : view === "Week"
                        ? dict.calendar.views.week
                        : view === "Month"
                          ? dict.calendar.views.month
                          : dict.calendar.views.agenda}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Main calendar body */}
        <div className="rounded-2xl border border-black/10 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.08] px-4 py-3">
            <div>
              <h2 className="text-sm font-bold text-primary">
                {currentView === "Day"
                  ? isAr
                    ? "جدول اليوم"
                    : "Day schedule"
                  : currentView === "Week"
                    ? isAr
                      ? "نظرة أسبوعية"
                      : "Week overview"
                    : currentView === "Month"
                      ? isAr
                        ? "نظرة شهرية"
                        : "Month overview"
                      : isAr
                        ? "قائمة المواعيد"
                        : "Appointment agenda"}
              </h2>
            </div>
            {currentView === "Day" ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowQuietHours((v) => !v)}
              >
                {showQuietHours
                  ? isAr
                    ? "إخفاء الساعات الهادئة"
                    : "Hide quiet hours"
                  : isAr
                    ? "إظهار كل الساعات"
                    : "Show all 24 hours"}
              </Button>
            ) : null}
          </div>

          {currentView === "Day" ? (
            <div ref={dayScrollRef} className="max-h-[min(62vh,36rem)] overflow-y-auto overscroll-contain">
              {dayAppointments.length === 0 && !showQuietHours ? (
                <div className="p-8 text-center space-y-3">
                  <p className="text-sm font-semibold text-primary">{dict.calendar.emptyTitle}</p>
                  <p className="text-xs text-secondary max-w-sm mx-auto">{dict.calendar.emptyDescription}</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="primary" size="sm" onClick={() => openBooking("10:00 AM")}>
                      {dict.calendar.bookAppointment}
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setShowQuietHours(true)}>
                      {isAr ? "تصفح الساعات" : "Browse hours"}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-black/[0.06]">
                  {visibleHours.map((hour) => {
                    const slot = hourToSlotLabel(hour);
                    const slotAppointments = appointmentsByHour.get(hour) ?? [];
                    const hasBookings = slotAppointments.length > 0;

                    return (
                      <div key={slot} data-hour={hour} className="px-3 sm:px-4 py-1.5">
                        <div className="flex gap-3 items-start">
                          <div className="w-16 shrink-0 pt-1 text-end">
                            <span
                              className={`font-mono text-[11px] font-bold ${
                                hasBookings ? "text-gold" : "text-secondary"
                              }`}
                            >
                              {slot}
                            </span>
                          </div>
                          <div className="flex-1 min-w-0 space-y-1.5">
                            {hasBookings ? (
                              <>
                                {slotAppointments.map(renderDayAppointmentCard)}
                                <button
                                  type="button"
                                  onClick={() => openBooking(slot)}
                                  className="text-[11px] font-medium text-secondary hover:text-gold px-1 py-0.5"
                                >
                                  {isAr ? "+ إضافة في هذه الساعة" : "+ Add this hour"}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openBooking(slot)}
                                className="w-full rounded-lg border border-dashed border-black/15 px-3 py-1.5 text-start text-[11px] text-secondary hover:border-[#caa95a]/60 hover:text-gold"
                              >
                                {dict.calendar.chairAvailable}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {currentView === "Week" ? (
            <div className="overflow-x-auto">
              <div className="grid grid-cols-7 min-w-[52rem] divide-x divide-black/[0.06]">
                {weekDays.map((day) => {
                  const key = toDateKey(day);
                  const list = weekAppointmentsByDate.get(key) ?? [];
                  const isToday = key === todayKey;
                  const isSelected = key === selectedDate;
                  return (
                    <div key={key} className="min-h-[22rem] flex flex-col bg-transparent">
                      <button
                        type="button"
                        onClick={() => selectDayAndShow(key)}
                        className={`sticky top-0 z-10 border-b border-black/[0.08] px-2 py-2 text-center transition-colors ${
                          isSelected
                            ? "bg-[#caa95a]/12"
                            : isToday
                              ? "bg-[#caa95a]/[0.06]"
                              : "bg-[#fafafa]"
                        }`}
                      >
                        <p className="text-[10px] font-semibold uppercase text-secondary">
                          {day.toLocaleDateString(isAr ? "ar-EG" : "en-GB", { weekday: "short" })}
                        </p>
                        <p
                          className={`mx-auto mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-sm font-bold ${
                            isToday ? "bg-black text-white" : "text-primary"
                          }`}
                        >
                          {day.getDate()}
                        </p>
                        <p className="mt-0.5 text-[10px] text-gold font-medium">
                          {list.length} {isAr ? "موعد" : "apt"}
                        </p>
                      </button>
                      <div className="flex-1 space-y-1 p-1.5 overflow-y-auto max-h-[28rem]">
                        {list.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => openBooking("10:00 AM", key)}
                            className="w-full rounded-lg border border-dashed border-black/15 px-1.5 py-3 text-[10px] text-secondary hover:border-[#caa95a]/60 hover:text-gold"
                          >
                            {isAr ? "+ حجز" : "+ Book"}
                          </button>
                        ) : (
                          list.map((appt) => (
                            <button
                              key={appt.id}
                              type="button"
                              onClick={() => selectDayAndShow(key)}
                              className="w-full rounded-lg border border-black/10 bg-white px-1.5 py-1.5 text-start hover:border-[#caa95a]/60"
                            >
                              <div className="flex items-center gap-1">
                                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusDot(appt.status)}`} />
                                <span className="font-mono text-[10px] font-bold text-gold truncate">
                                  {appt.time}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] font-semibold text-primary truncate">
                                {appt.patientName}
                              </p>
                              <p className="text-[10px] text-secondary truncate">{appt.procedure}</p>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {currentView === "Month" ? (
            <div className="p-3 sm:p-4">
              <div className="grid grid-cols-7 gap-1 mb-1">
                {weekdayLabels.map((label) => (
                  <div key={label} className="text-center text-[10px] font-semibold uppercase text-secondary py-1">
                    {label}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {monthGrid.map((day) => {
                  const key = toDateKey(day);
                  const inMonth = day.getMonth() === selected.getMonth();
                  const list = monthAppointmentsByDate.get(key) ?? [];
                  const isToday = key === todayKey;
                  const isSelected = key === selectedDate;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => selectDayAndShow(key)}
                      className={`min-h-[4.5rem] sm:min-h-[5.5rem] rounded-xl p-1.5 text-start transition-colors border ${
                        isSelected
                          ? "border-[#caa95a] bg-[#caa95a]/10"
                          : inMonth
                            ? "border-black/10 bg-white hover:border-[#caa95a]/50"
                            : "border-transparent bg-[#fafafa] opacity-50 hover:opacity-80"
                      }`}
                    >
                      <span
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                          isToday
                            ? "bg-black text-white"
                            : "text-primary"
                        }`}
                      >
                        {day.getDate()}
                      </span>
                      <div className="mt-1 space-y-0.5">
                        {list.slice(0, 3).map((appt) => (
                          <div
                            key={appt.id}
                            className="flex items-center gap-1 rounded px-1 py-0.5 bg-[#fafafa]"
                          >
                            <span className={`h-1 w-1 rounded-full shrink-0 ${statusDot(appt.status)}`} />
                            <span className="truncate text-[9px] sm:text-[10px] font-medium text-primary">
                              {appt.patientName}
                            </span>
                          </div>
                        ))}
                        {list.length > 3 ? (
                          <p className="text-[9px] text-gold font-semibold px-1">
                            +{list.length - 3} {isAr ? "أخرى" : "more"}
                          </p>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {currentView === "Agenda" ? (
            <div className="p-4 space-y-2 max-h-[min(62vh,36rem)] overflow-y-auto">
              {dayAppointments.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-black/15 bg-white p-8 text-center space-y-3">
                  <p className="text-sm font-semibold text-primary">{dict.calendar.emptyTitle}</p>
                  <p className="text-xs text-secondary max-w-sm mx-auto">{dict.calendar.emptyDescription}</p>
                  <Button type="button" variant="primary" size="sm" onClick={() => openBooking()} className="inline-flex">
                    {dict.calendar.bookAppointment}
                  </Button>
                </div>
              ) : (
                dayAppointments.map(renderDayAppointmentCard)
              )}
            </div>
          ) : null}
        </div>
      </div>

      <Modal
        isOpen={isBookingOpen}
        onClose={closeBooking}
        title={dict.calendar.bookAppointment}
        description={
          isAr
            ? "تحديد وقت الكرسي والأخصائي والإجراء المطلوب"
            : "Assign specialist chair time and procedure"
        }
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const formData = new FormData(e.currentTarget);
            const patientCode = (formData.get("patientCode") as string) || "";
            const doctorName = (formData.get("doctorName") as string) || "Dr. Sayed El-Bahy";
            const date = (formData.get("date") as string) || selectedDate;
            const time = (formData.get("time") as string) || prefillTime;
            const room = (formData.get("room") as string) || "Room 1";
            const procedure = (formData.get("procedure") as string) || "Consultation & Exam";
            const chiefComplaint = (formData.get("chiefComplaint") as string) || procedure;

            if (patientCode) {
              await scheduleAppointment({
                patientIdOrCode: patientCode,
                doctorName,
                date,
                time,
                procedure,
                chiefComplaint,
                location: room,
              });
              const updated = await fetchAppointments(undefined, calendarWindow());
              setAppointments(updated);
            }
            closeBooking();
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">
              {isAr ? "اختيار المريض" : "Select Patient"}
            </label>
            <select
              name="patientCode"
              required
              defaultValue={prefillPatientCode}
              key={`patient-${prefillPatientCode}-${isBookingOpen}`}
              className={`w-full ${fieldClass}`}
            >
              {patients.length > 0 ? (
                patients.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.fullName} ({p.code})
                  </option>
                ))
              ) : (
                <option value="">
                  {isAr ? "لا يوجد مرضى مسجلون" : "No patients registered yet"}
                </option>
              )}
            </select>
          </div>

          {isAdmin ? (
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">
                {dict.calendar.filterDoctor}
              </label>
              <select
                name="doctorName"
                className={`w-full ${fieldClass}`}
              >
                {INITIAL_DOCTORS.map((d) => (
                  <option key={d.id} value={d.name}>
                    {d.name} ({d.specialization})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3">
            <Input
              name="date"
              label={isAr ? "تاريخ الموعد" : "Appointment Date"}
              type="date"
              required
              defaultValue={selectedDate}
              key={`date-${selectedDate}-${isBookingOpen}`}
            />
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">
                {isAr ? "الوقت" : "Start Time"}
              </label>
              <select
                name="time"
                required
                defaultValue={prefillTime}
                key={`time-${prefillTime}-${isBookingOpen}`}
                className={`w-full ${fieldClass}`}
              >
                {timeSlots.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">
                {isAr ? "المدة المتوقعة" : "Duration"}
              </label>
              <select
                name="duration"
                className={`w-full ${fieldClass}`}
              >
                <option value="30">30 {isAr ? "دقيقة" : "Minutes"}</option>
                <option value="45">45 {isAr ? "دقيقة" : "Minutes"}</option>
                <option value="60">60 {isAr ? "دقيقة" : "Minutes"}</option>
                <option value="90">90 {isAr ? "دقيقة" : "Minutes"}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">
                {isAr ? "الغرفة / الكرسي" : "Clinic Room"}
              </label>
              <select
                name="room"
                className={`w-full ${fieldClass}`}
              >
                <option>{isAr ? "عيادة ١ — الكرسي الرئيسي" : "Room 1 — Main Operatory"}</option>
                <option>{isAr ? "عيادة ٢ — جناح علاج الجذور" : "Room 2 — Periodontal Suite"}</option>
                <option>{isAr ? "عيادة ٣ — جراحة الفم والأسنان" : "Room 3 — Surgical Suite"}</option>
              </select>
            </div>
          </div>

          <Input
            name="chiefComplaint"
            label={isAr ? "الشكوى الرئيسية للمريض عند الحجز" : "Patient Chief Complaint at Booking"}
            placeholder={
              isAr
                ? "ألم حاد في الضرس السفلي، كسر في الحشوة..."
                : "e.g. Severe throbbing pain lower molar, chipped veneer..."
            }
            required
          />

          <Input
            name="procedure"
            label={isAr ? "الإجراء الطبي المتوقع" : "Expected Clinical Procedure"}
            placeholder={
              isAr
                ? "مثل: كشف، حشو تجميلي، سحب عصب..."
                : "e.g. Consultation, Composite filling, Root Canal..."
            }
          />

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-black/[0.08]">
            <Button variant="outline" size="sm" type="button" onClick={closeBooking}>
              {dict.patientNew.cancelButton}
            </Button>
            <Button variant="primary" size="sm" type="submit">
              {isAr ? "تأكيد الحجز" : "Confirm Booking"}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={pendingDelete !== null}
        onClose={closeDeleteConfirm}
        title={
          pendingDelete?.type === "patient"
            ? dict.calendar.confirmDeletePatientTitle
            : dict.calendar.confirmDeleteReservationTitle
        }
        description={
          pendingDelete?.type === "patient"
            ? dict.calendar.confirmDeletePatientBody
            : dict.calendar.confirmDeleteReservationBody
        }
        size="sm"
      >
        {pendingDelete ? (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-black/10 bg-[#fafafa] px-3 py-2.5">
              <p className="font-semibold text-sm text-primary">{pendingDelete.appointment.patientName}</p>
              <p className="mt-0.5 font-mono text-[11px] text-gold">{pendingDelete.appointment.patientCode}</p>
              {pendingDelete.type === "reservation" ? (
                <p className="mt-1 text-secondary">
                  <span className="font-mono font-bold text-gold">{pendingDelete.appointment.time}</span>
                  <span className="mx-1 text-muted">·</span>
                  {pendingDelete.appointment.date}
                  <span className="mx-1 text-muted">·</span>
                  {pendingDelete.appointment.procedure}
                </p>
              ) : null}
            </div>
            {deleteError ? <p className="text-[#9f1239]">{deleteError}</p> : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={closeDeleteConfirm}
                disabled={isDeleting}
              >
                {dict.patientNew.cancelButton}
              </Button>
              <Button
                variant="danger"
                size="sm"
                type="button"
                onClick={() => void confirmPendingDelete()}
                disabled={isDeleting}
              >
                {isDeleting ? dict.calendar.deleting : dict.calendar.confirmDelete}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </AppShell>
  );
}

export default function CalendarPage() {
  return (
    <Suspense fallback={null}>
      <CalendarPageContent />
    </Suspense>
  );
}
