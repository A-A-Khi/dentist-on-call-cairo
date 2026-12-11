"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { AppShell } from "../../../components/layout/AppShell";
import { PageHeader } from "../../../components/layout/PageHeader";
import { Badge } from "../../../components/ui/Badge";
import { Button, ButtonLink } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { SkeletonCard } from "../../../components/ui/Skeleton";
import {
  createAssistant,
  createDoctor,
  fetchAssistants,
  fetchDoctors,
  type Assistant,
} from "../../../lib/clinical-api";
import { getDictionarySync } from "../../../i18n/get-dictionary";
import type { Doctor } from "../../../lib/clinical-data";
import { getStoredSessionUser } from "../../../lib/session";
import { getDashboardHref } from "../../../components/layout/nav-config";

export default function DoctorsPage() {
  const params = useParams();
  const router = useRouter();
  const locale = (params?.locale as string) || "en";
  const dict = getDictionarySync(locale);

  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [newDocName, setNewDocName] = useState("");
  const [newDocSpec, setNewDocSpec] = useState("");
  const [newDocPhone, setNewDocPhone] = useState("");
  const [addingDoc, setAddingDoc] = useState(false);

  const [newAssistName, setNewAssistName] = useState("");
  const [newAssistPhone, setNewAssistPhone] = useState("");
  const [addingAssist, setAddingAssist] = useState(false);

  useEffect(() => {
    const role = getStoredSessionUser()?.role ?? "DOCTOR";
    if (role !== "ADMIN") {
      router.replace(getDashboardHref(locale, "DOCTOR"));
    }
  }, [locale, router]);

  useEffect(() => {
    async function load() {
      setIsLoading(true);
      try {
        const [docData, assistData] = await Promise.all([fetchDoctors(), fetchAssistants()]);
        setDoctors(docData);
        setAssistants(assistData);
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, []);

  async function handleAddDoctor(e: React.FormEvent) {
    e.preventDefault();
    if (!newDocName.trim()) return;
    setAddingDoc(true);
    try {
      const created = await createDoctor({
        displayName: newDocName.trim(),
        specialization: newDocSpec.trim() || undefined,
        phone: newDocPhone.trim() || undefined,
      });
      setDoctors((prev) => [...prev, created]);
      setNewDocName("");
      setNewDocSpec("");
      setNewDocPhone("");
    } finally {
      setAddingDoc(false);
    }
  }

  async function handleAddAssistant(e: React.FormEvent) {
    e.preventDefault();
    if (!newAssistName.trim()) return;
    setAddingAssist(true);
    try {
      const created = await createAssistant({
        displayName: newAssistName.trim(),
        phone: newAssistPhone.trim() || undefined,
      });
      setAssistants((prev) => [...prev, created]);
      setNewAssistName("");
      setNewAssistPhone("");
    } finally {
      setAddingAssist(false);
    }
  }

  return (
    <AppShell locale={locale}>
      <div className="space-y-8">
        <PageHeader title={dict.doctors.title} subtitle={dict.doctors.subtitle} />

        {/* Add Doctor Form */}
        <form onSubmit={handleAddDoctor} className="glass-card rounded-2xl p-4 space-y-3">
          <h3 className="text-xs font-bold text-primary">
            {locale === "ar" ? "إضافة طبيب جديد للقائمة" : "Add Doctor to Roster"}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <input
              type="text"
              value={newDocName}
              onChange={(e) => setNewDocName(e.target.value)}
              placeholder={locale === "ar" ? "اسم الطبيب (مثال: د. محمد عمر)" : "Doctor name (e.g. Dr. Mohamed Omar)"}
              className="glass-input rounded-lg px-3 py-2 text-xs text-primary sm:col-span-2"
              required
            />
            <input
              type="text"
              value={newDocSpec}
              onChange={(e) => setNewDocSpec(e.target.value)}
              placeholder={locale === "ar" ? "التخصص (اختياري)" : "Specialization (optional)"}
              className="glass-input rounded-lg px-3 py-2 text-xs text-primary"
            />
            <Button type="submit" variant="primary" size="sm" disabled={addingDoc || !newDocName.trim()}>
              {addingDoc
                ? locale === "ar"
                  ? "جارٍ الحفظ..."
                  : "Saving..."
                : locale === "ar"
                  ? "+ إضافة طبيب"
                  : "+ Add Doctor"}
            </Button>
          </div>
        </form>

        {/* Doctors Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {isLoading ? (
            <>
              <SkeletonCard />
              <SkeletonCard />
            </>
          ) : doctors.length > 0 ? (
            doctors.map((doc) => (
              <div
                key={doc.id}
                className="glass-card rounded-2xl p-5 space-y-4 animate-fade-in-up"
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#caa95a] text-sm font-bold text-on-gold">
                      {doc.name
                        .replace("Dr. ", "")
                        .split(" ")
                        .filter(Boolean)
                        .map((n: string) => n[0])
                        .join("")}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-sm text-primary">{doc.name}</h3>
                        <span className="font-mono text-[10px] text-gold bg-[#caa95a]/10 px-1.5 py-0.5 rounded">
                          {doc.code}
                        </span>
                      </div>
                      <p className="text-xs text-gold font-medium mt-0.5">{doc.specialization}</p>
                      <p className="font-mono text-xs text-secondary mt-0.5">{doc.phone}</p>
                    </div>
                  </div>

                  <Badge variant="green" size="sm">
                    {doc.status}
                  </Badge>
                </div>

                {/* Productivity KPIs */}
                <div className="grid grid-cols-2 gap-3 pt-2 border-t glass-divider/60">
                  <div className="glass rounded-xl p-3 text-center">
                    <span className="text-[11px] text-secondary block">{dict.doctors.activePatients}</span>
                    <span className="text-base font-bold text-primary mt-0.5 block">{doc.activePatients}</span>
                  </div>
                  <div className="glass rounded-xl p-3 text-center">
                    <span className="text-[11px] text-secondary block">{dict.doctors.monthlyVisits}</span>
                    <span className="text-base font-bold text-gold mt-0.5 block">{doc.completedVisitsThisMonth}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1 text-xs">
                  <ButtonLink href={`/${locale}/calendar`} variant="accent" size="xs">
                    {locale === "ar" ? "عرض الجدول الميداني" : "View Schedule"} →
                  </ButtonLink>
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-2">
              <EmptyState
                title={locale === "ar" ? "لا يوجد أطباء مسجلون" : "No specialists registered yet"}
                description={
                  locale === "ar"
                    ? "سيظهر فريق الأطباء هنا بعد إضافة السجلات."
                    : "Doctor roster entries will appear here once staff records are added."
                }
              />
            </div>
          )}
        </div>

        {/* Assistants Section */}
        <div className="space-y-4 pt-2 border-t glass-divider/60">
          <h2 className="text-base font-bold text-primary">
            {locale === "ar" ? "المساعدون" : "Assistants"}
          </h2>

          <form onSubmit={handleAddAssistant} className="glass-card rounded-2xl p-4 space-y-3">
            <h3 className="text-xs font-bold text-primary">
              {locale === "ar" ? "إضافة مساعد جديد" : "Add Assistant to Roster"}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
              <input
                type="text"
                value={newAssistName}
                onChange={(e) => setNewAssistName(e.target.value)}
                placeholder={locale === "ar" ? "اسم المساعد (مثال: د. براء)" : "Assistant name (e.g. Dr. Baraa)"}
                className="glass-input rounded-lg px-3 py-2 text-xs text-primary sm:col-span-2"
                required
              />
              <input
                type="text"
                value={newAssistPhone}
                onChange={(e) => setNewAssistPhone(e.target.value)}
                placeholder={locale === "ar" ? "الهاتف (اختياري)" : "Phone (optional)"}
                className="glass-input rounded-lg px-3 py-2 text-xs text-primary"
              />
              <Button type="submit" variant="primary" size="sm" disabled={addingAssist || !newAssistName.trim()}>
                {addingAssist
                  ? locale === "ar"
                    ? "جارٍ الحفظ..."
                    : "Saving..."
                  : locale === "ar"
                    ? "+ إضافة مساعد"
                    : "+ Add Assistant"}
              </Button>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {assistants.map((a) => (
              <div key={a.id} className="glass-card rounded-2xl p-4 flex items-center justify-between">
                <div>
                  <h4 className="font-bold text-sm text-primary">{a.name}</h4>
                  <p className="font-mono text-xs text-secondary mt-0.5">{a.phone}</p>
                </div>
                <Badge variant="green" size="sm">
                  {locale === "ar" ? "نشط" : "Active"}
                </Badge>
              </div>
            ))}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
