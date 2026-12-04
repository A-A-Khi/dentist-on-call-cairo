"use client";

import React, { useEffect, useState } from "react";
import { PageSection } from "../layout/PageSection";
import { ButtonLink } from "../ui/Button";
import { SkeletonCard, SkeletonMetricHero, SkeletonTable } from "../ui/Skeleton";
import { CountUp } from "../ui/CountUp";
import { StatCard } from "../ui/StatCard";
import { fetchDashboardOverview } from "../../lib/clinical-api";
import type { Appointment, DashboardOverview } from "../../lib/clinical-data";

interface DoctorLiveQueueProps {
  locale: string;
}

function statusTone(status: string): string {
  const s = status.toUpperCase();
  if (s === "COMPLETED") return "text-primary border-black/15 bg-black/[0.04]";
  if (s === "CONFIRMED" || s === "IN_PROGRESS") {
    return "text-[var(--gold-light)] border-[var(--border-gold)] bg-[#caa95a]/10";
  }
  return "text-[var(--gold-muted)] border-[var(--border-gold)] bg-[#caa95a]/08";
}

export function DoctorLiveQueue({ locale }: DoctorLiveQueueProps) {
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    async function load() {
      setIsLoading(true);
      try {
        setOverview(await fetchDashboardOverview());
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, []);

  const isAr = locale === "ar";
  const todayLabel = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date());

  const appointments: Appointment[] = overview?.todayQueue ?? [];
  const queueCount = overview?.counts.todayQueue ?? appointments.length;
  const patientsInCare = overview?.counts.patientsInCare ?? 0;

  if (isLoading) {
    return (
      <>
        <SkeletonMetricHero />
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <SkeletonCard />
          <SkeletonCard />
        </section>
        <SkeletonTable rows={4} />
      </>
    );
  }

  return (
    <>
      <section className="glass-card-gold rounded-2xl p-6 sm:p-8 animate-fade-in-up">
        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
          {isAr ? "طابور اليوم" : "Today's queue"}
          <span className="mx-2 text-black/20">·</span>
          <span className="normal-case tracking-normal">{todayLabel}</span>
        </p>
        <CountUp
          value={queueCount}
          locale={locale}
          suffix={
            <span className="ms-2 text-base sm:text-lg font-medium text-secondary">
              {isAr ? "مرضى" : "patients"}
            </span>
          }
          durationMs={900}
          className="mt-3 inline-block text-4xl sm:text-5xl font-semibold tracking-tight text-primary tabular-nums leading-none"
        />
        <p className="mt-2 text-xs text-secondary">
          {queueCount > 0
            ? isAr
              ? "بانتظار كرسي العلاج"
              : "Queued for the clinical chair"
            : isAr
              ? "لا توجد مواعيد بالانتظار"
              : "No appointments queued"}
        </p>
      </section>

      <div className="stat-grid !grid-cols-1 sm:!grid-cols-2 animate-fade-in-up">
        <StatCard
          label={isAr ? "مرضاي في نطاق الرعاية" : "Patients in care scope"}
          value={<CountUp value={patientsInCare} locale={locale} durationMs={900} />}
          hint={isAr ? "تعيين نشط أو جدول حالي" : "Active assignment or schedule"}
        />
        <StatCard
          label={isAr ? "الجاهزية" : "Availability"}
          value={isAr ? "تحت الطلب" : "On call"}
          hint={isAr ? "طوارئ القاهرة نشطة" : "Cairo emergency active"}
          tone="gold"
        />
      </div>

      <PageSection
        className="animate-fade-in-up stagger-3"
        title={isAr ? "طابور المرضى لليوم" : "Clinical patient queue"}
        description={
          isAr ? "تنبيهات سريرية وتسجيل زيارة فوري" : "Medical alerts and visit launcher"
        }
      >
        <div className="divide-y divide-black/[0.06] -mx-1">
          {appointments.length > 0 ? (
            appointments.map((apt) => (
              <div key={apt.id} className="px-5 py-4 transition-colors hover:bg-black/[0.02]">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--gold-primary)] tabular-nums">
                        {apt.time}
                      </span>
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-medium ${statusTone(apt.status)}`}
                      >
                        {apt.status}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-primary">
                      {apt.patientName}{" "}
                      <span className="font-mono text-[11px] font-normal text-muted">
                        ({apt.patientCode})
                      </span>
                    </p>
                    <p className="text-xs text-secondary">
                      {apt.procedure}
                      {apt.location ? ` · ${apt.location}` : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <ButtonLink
                      href={`/${locale}/patients/${apt.patientCode}`}
                      variant="secondary"
                      size="xs"
                    >
                      {isAr ? "الملف" : "Chart"}
                    </ButtonLink>
                    {apt.status.toUpperCase() !== "COMPLETED" &&
                    apt.status.toUpperCase() !== "CANCELLED" &&
                    apt.status.toUpperCase() !== "NO_SHOW" ? (
                      <ButtonLink
                        href={`/${locale}/patients/${apt.patientCode}/visit/new?appointmentId=${encodeURIComponent(apt.id)}&chiefComplaint=${encodeURIComponent(apt.chiefComplaint || apt.procedure || "")}&returnTo=calendar`}
                        variant="primary"
                        size="xs"
                      >
                        {isAr ? "بدء الزيارة" : "Start visit"}
                      </ButtonLink>
                    ) : null}
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="py-12 text-center text-xs text-muted">
              {isAr ? "لا يوجد مرضى معينون في طابورك لليوم." : "No patients assigned to your queue today."}
            </div>
          )}
        </div>
      </PageSection>
    </>
  );
}
