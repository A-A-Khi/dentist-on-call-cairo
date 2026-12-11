"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { AppShell } from "../../../../../../../components/layout/AppShell";
import { PageHeader } from "../../../../../../../components/layout/PageHeader";
import { PageSection } from "../../../../../../../components/layout/PageSection";
import { Breadcrumb } from "../../../../../../../components/layout/Breadcrumb";
import { Textarea } from "../../../../../../../components/ui/Textarea";
import { Button, ButtonLink } from "../../../../../../../components/ui/Button";
import { getDictionarySync } from "../../../../../../../i18n/get-dictionary";
import {
  clinicDateInputValue,
  deleteClinicalVisit,
  fetchVisitPayments,
  updateVisitPaymentDate,
  type VisitPaymentRecord,
  fetchAssistants,
  fetchCaseStreams,
  fetchDoctors,
  fetchPatientById,
  fetchVisitById,
  updateClinicalVisit,
  type Assistant,
} from "../../../../../../../lib/clinical-api";
import { PROCEDURE_PRICE_LIST, type PriceListItem } from "../../../../../../../lib/price-list";
import { getStoredSessionUser } from "../../../../../../../lib/session";
import type { CaseStream, Doctor, Patient } from "../../../../../../../lib/clinical-data";

interface ProcedureRow {
  id: string;
  name: string;
  tooth: string;
  cost: number;
}

function cleanText(value?: string | null) {
  if (!value || value === "—") return "";
  return value;
}

export default function EditVisitPage() {
  const params = useParams();
  const router = useRouter();
  const locale = (params?.locale as string) || "en";
  const dict = getDictionarySync(locale);
  const isAr = locale === "ar";
  const patientId = (params?.patientId as string) || "";
  const visitId = (params?.visitId as string) || "";

  const [patient, setPatient] = useState<Patient | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(
    () => (getStoredSessionUser()?.role ?? "ADMIN") === "ADMIN"
  );
  const [paidAmountEGP, setPaidAmountEGP] = useState(0);
  // Date the money was received; applies only to money added in this save.
  const [paidOn, setPaidOn] = useState(() => clinicDateInputValue());
  const [caseCost, setCaseCost] = useState(0);
  const [caseCostNote, setCaseCostNote] = useState("");
  const [streams, setStreams] = useState<CaseStream[]>([]);
  const [sourceStreamId, setSourceStreamId] = useState("");
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorId, setDoctorId] = useState("");
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [assistantId, setAssistantId] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [payments, setPayments] = useState<VisitPaymentRecord[]>([]);
  const [paymentDates, setPaymentDates] = useState<Record<string, string>>({});
  const [savingPaymentId, setSavingPaymentId] = useState<string | null>(null);

  const [chiefComplaint, setChiefComplaint] = useState("");
  const [clinicalFindings, setClinicalFindings] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [doctorNotes, setDoctorNotes] = useState("");
  const [prescriptions, setPrescriptions] = useState("");
  const [procedures, setProcedures] = useState<ProcedureRow[]>([]);

  useEffect(() => {
    const session = getStoredSessionUser();
    setIsAdmin((session?.role ?? "ADMIN") === "ADMIN");
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setIsLoading(true);
      try {
        const [p, visit, streamData, doctorData, assistantData] = await Promise.all([
          fetchPatientById(patientId),
          fetchVisitById(visitId),
          fetchCaseStreams(),
          fetchDoctors(),
          fetchAssistants(),
        ]);
        if (cancelled) return;
        setPatient(p);
        setStreams(streamData);
        setDoctors(doctorData);
        setAssistants(assistantData);
        if (visit) {
          const visitMeta = visit as { doctorId?: string; assistantId?: string | null };
          setDoctorId(visitMeta.doctorId || doctorData[0]?.id || "");
          setAssistantId(visitMeta.assistantId || "");
          setChiefComplaint(cleanText(visit.chiefComplaint));
          setClinicalFindings(cleanText(visit.clinicalFindings));
          setDiagnosis(cleanText(visit.diagnosis));
          setDoctorNotes(cleanText(visit.doctorNotes));
          setPrescriptions(visit.prescriptions?.join("\n") || "");
          setPaidAmountEGP(visit.paidAmountEGP ?? 0);
          setCaseCost(visit.caseCostEGP ?? 0);
          setCaseCostNote(visit.caseCostNote || "");
          setSourceStreamId(visit.sourceStreamId || "");
          setProcedures(
            visit.procedures.map((proc) => ({
              id: proc.id,
              name: proc.name,
              tooth: proc.toothNumber || "",
              cost: proc.costEGP || 0,
            }))
          );
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    if (patientId && visitId) void load();
    return () => {
      cancelled = true;
    };
  }, [patientId, visitId]);

  const totalCost = procedures.reduce((sum, p) => sum + p.cost, 0);
  const paidToSave = Math.min(Math.max(0, paidAmountEGP), totalCost);
  const remaining = Math.max(totalCost - paidToSave, 0);
  const selectedStream = streams.find((s) => s.id === sourceStreamId);
  const streamLabel = (stream: CaseStream) =>
    isAr && stream.nameAr ? stream.nameAr : stream.nameEn;

  const clampPaid = (nextTotal: number) => {
    setPaidAmountEGP((paid) => Math.min(Math.max(0, paid), nextTotal));
  };

  const addProcedure = (item?: PriceListItem) => {
    setProcedures((prev) => [
      ...prev,
      {
        id: `proc-${Date.now()}`,
        name: item ? (isAr ? item.nameAr : item.nameEn) : isAr ? "إجراء سريري" : "Clinical Procedure",
        tooth: "",
        cost: item?.defaultCostEGP ?? 0,
      },
    ]);
  };

  const updateProcedure = (id: string, updates: Partial<ProcedureRow>) => {
    setProcedures((prev) => {
      const next = prev.map((p) => (p.id === id ? { ...p, ...updates } : p));
      if (updates.cost !== undefined) {
        clampPaid(next.reduce((sum, p) => sum + p.cost, 0));
      }
      return next;
    });
  };

  const removeProcedure = (id: string) => {
    setProcedures((prev) => {
      const next = prev.filter((p) => p.id !== id);
      clampPaid(next.reduce((sum, p) => sum + p.cost, 0));
      return next;
    });
  };

  const handleSave = async () => {
    if (!patient || !isAdmin) return;
    if (procedures.some((p) => p.name.trim().length < 2)) {
      setError(isAr ? "اسم كل إجراء لازم يكون حرفين على الأقل." : "Each procedure name needs at least 2 characters.");
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await updateClinicalVisit(visitId, {
        chiefComplaint: chiefComplaint.trim(),
        clinicalFindings: clinicalFindings.trim(),
        diagnosis: diagnosis.trim(),
        doctorNotes,
        prescriptions,
        procedures: procedures.map((p) => ({
          name: p.name,
          toothNumber: p.tooth || undefined,
          costEGP: p.cost,
        })),
        caseCostEGP: Math.max(0, caseCost),
        caseCostNote: caseCostNote.trim() || null,
        paidEGP: paidToSave,
        paidOn,
        sourceStreamId: sourceStreamId || null,
        doctorId: doctorId || undefined,
        assistantId: assistantId || null,
        status: "Completed",
      });
      router.push(`/${locale}/patients/${patient.code}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : isAr
            ? "تعذر حفظ تعديلات الزيارة."
            : "Could not save visit changes."
      );
      setIsSaving(false);
    }
  };

  useEffect(() => {
    if (!visitId) return;
    let cancelled = false;
    void fetchVisitPayments(visitId).then((rows) => {
      if (!cancelled) setPayments(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [visitId]);

  const handleSavePaymentDate = async (paymentId: string) => {
    const next = paymentDates[paymentId];
    if (!next) return;
    setSavingPaymentId(paymentId);
    setError(null);
    try {
      const rows = await updateVisitPaymentDate(visitId, paymentId, next);
      setPayments(rows);
      setPaymentDates((prev) => {
        const copy = { ...prev };
        delete copy[paymentId];
        return copy;
      });
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : isAr
            ? "تعذر تحديث تاريخ الدفعة."
            : "Could not update the payment date."
      );
    } finally {
      setSavingPaymentId(null);
    }
  };

  const handleDelete = async () => {
    if (!patient || !isAdmin || isDeleting) return;
    if (!window.confirm(dict.visitEdit.deleteConfirm)) return;
    setIsDeleting(true);
    setError(null);
    try {
      await deleteClinicalVisit(visitId);
      router.push(`/${locale}/patients/${patient.code}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message ? err.message : dict.visitEdit.deleteFailed
      );
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <AppShell locale={locale}>
        <div className="py-16 text-center text-xs text-secondary">
          {isAr ? "جاري تحميل الزيارة..." : "Loading visit..."}
        </div>
      </AppShell>
    );
  }

  if (!patient) {
    return (
      <AppShell locale={locale}>
        <div className="glass-card rounded-2xl border-dashed p-12 text-center space-y-3">
          <p className="text-sm font-semibold text-primary">{dict.patientProfile.notFound}</p>
          <ButtonLink href={`/${locale}/patients`} variant="primary" size="sm" className="mt-2">
            {dict.nav.patients}
          </ButtonLink>
        </div>
      </AppShell>
    );
  }

  if (!isAdmin) {
    return (
      <AppShell locale={locale}>
        <div className="glass-card rounded-2xl border-dashed p-12 text-center space-y-3">
          <p className="text-sm font-semibold text-primary">
            {isAr ? "تعديل الزيارات متاح للإدارة فقط" : "Only administrators can edit visits"}
          </p>
          <ButtonLink href={`/${locale}/patients/${patient.code}`} variant="primary" size="sm" className="mt-2">
            {isAr ? "العودة للملف" : "Back to chart"}
          </ButtonLink>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell locale={locale}>
      <div className="max-w-4xl mx-auto space-y-4 pb-24">
        <PageHeader
          breadcrumb={
            <Breadcrumb
              items={[
                { label: dict.nav.patients, href: `/${locale}/patients` },
                { label: patient.code, href: `/${locale}/patients/${patient.code}` },
                { label: dict.visitEdit.title },
              ]}
            />
          }
          title={dict.visitEdit.title}
          subtitle={patient.fullName}
        />

        <nav className="form-step-tabs" aria-label="Edit visit steps">
          {[
            { id: "source", label: isAr ? "المصدر" : "Source" },
            { id: "clinical", label: isAr ? "سريري" : "Clinical" },
            { id: "procedures", label: isAr ? "إجراءات" : "Procedures" },
            { id: "notes", label: isAr ? "ملاحظات" : "Notes" },
          ].map((step, index) => (
            <button
              key={step.id}
              type="button"
              className="form-step-tab"
              onClick={() =>
                document
                  .getElementById(`edit-step-${step.id}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "start" })
              }
            >
              <span className="form-step-index">{index + 1}</span>
              {step.label}
            </button>
          ))}
        </nav>

        <div id="edit-step-source">
        <PageSection title={dict.visitNew.referrerTitle} description={dict.visitNew.referrerHelp}>
          <select
            value={sourceStreamId}
            onChange={(e) => setSourceStreamId(e.target.value)}
            className="w-full glass-input rounded-lg px-3 py-2 text-xs text-primary"
          >
            <option value="">{dict.visitNew.oursSource}</option>
            {streams.map((stream) => (
              <option key={stream.id} value={stream.id}>
                {streamLabel(stream)}
                {typeof stream.referralPercent === "number" ? ` — ${stream.referralPercent}%` : ""}
              </option>
            ))}
          </select>
          {selectedStream ? (
            <p className="text-[11px] text-muted mt-2">
              {dict.visitNew.referrerPercent}: {selectedStream.referralPercent ?? 0}%
            </p>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4 pt-4 border-t glass-divider/60">
            <div>
              <label className="block text-[11px] font-semibold text-secondary mb-1">
                {isAr ? "الطبيب المعالج" : "Attending Doctor"}
              </label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full glass-input rounded-lg px-3 py-2 text-xs text-primary"
              >
                {doctors.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-secondary mb-1">
                {isAr ? "المساعد" : "Assistant"}
              </label>
              <select
                value={assistantId}
                onChange={(e) => setAssistantId(e.target.value)}
                className="w-full glass-input rounded-lg px-3 py-2 text-xs text-primary"
              >
                <option value="">{isAr ? "— بدون مساعد —" : "— None —"}</option>
                {assistants.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </PageSection>
        </div>

        <div id="edit-step-clinical" className="space-y-4">
        <PageSection title={dict.visitNew.chiefComplaint}>
          <Textarea value={chiefComplaint} onChange={(e) => setChiefComplaint(e.target.value)} rows={2} />
        </PageSection>

        <PageSection title={isAr ? "الفحص والتشخيص" : "Examination & Diagnosis"}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Textarea
              label={dict.visitNew.clinicalFindings}
              value={clinicalFindings}
              onChange={(e) => setClinicalFindings(e.target.value)}
              rows={3}
            />
            <Textarea
              label={dict.visitNew.diagnosis}
              value={diagnosis}
              onChange={(e) => setDiagnosis(e.target.value)}
              rows={3}
            />
          </div>
        </PageSection>
        </div>

        <div id="edit-step-procedures">
        <PageSection
          title={dict.visitNew.proceduresTitle}
          actions={
            <Button type="button" variant="secondary" size="xs" onClick={() => addProcedure()}>
              {dict.visitNew.addProcedure}
            </Button>
          }
        >
          <select
            defaultValue=""
            onChange={(e) => {
              const item = PROCEDURE_PRICE_LIST.find((p) => p.id === e.target.value);
              if (item) {
                addProcedure(item);
                e.target.value = "";
              }
            }}
            className="w-full glass rounded-xl px-3 py-2 text-xs text-primary focus:border-[#caa95a] focus:outline-none"
          >
            <option value="" disabled>
              {isAr ? "إضافة إجراء من لائحة الأسعار" : "Add a procedure from the price list"}
            </option>
            {PROCEDURE_PRICE_LIST.map((item) => (
              <option key={item.id} value={item.id}>
                {(isAr ? item.nameAr : item.nameEn)} — {item.defaultCostEGP.toLocaleString()}
              </option>
            ))}
          </select>

          {procedures.length === 0 ? (
            <p className="text-xs text-muted">{dict.visitEdit.noProcedures}</p>
          ) : (
            <div className="space-y-3">
              {procedures.map((p) => (
                <div key={p.id} className="glass rounded-xl p-3.5 space-y-3">
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="danger-soft"
                      size="xs"
                      onClick={() => removeProcedure(p.id)}
                    >
                      {isAr ? "حذف" : "Remove"}
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-6">
                      <label className="block text-[10px] text-muted mb-1">{dict.visitNew.procedureName}</label>
                      <input
                        value={p.name}
                        onChange={(e) => updateProcedure(p.id, { name: e.target.value })}
                        className="w-full rounded-lg glass px-3 py-1.5 text-xs text-primary focus:border-[#caa95a] focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] text-muted mb-1">{dict.visitNew.toothNumber}</label>
                      <input
                        value={p.tooth}
                        onChange={(e) => updateProcedure(p.id, { tooth: e.target.value })}
                        className="w-full rounded-lg glass px-3 py-1.5 text-xs font-mono text-primary focus:border-[#caa95a] focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] text-muted mb-1">{dict.visitNew.costEGP}</label>
                      <input
                        type="number"
                        min={0}
                        value={p.cost}
                        onChange={(e) => updateProcedure(p.id, { cost: Number(e.target.value) || 0 })}
                        className="w-full rounded-lg glass px-3 py-1.5 text-xs font-mono font-bold text-primary focus:border-[#caa95a] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] pt-2 border-t glass-divider/60">
            <div>
              <span className="text-muted block">{dict.patientProfile.totalCost}</span>
              <span className="font-mono font-bold text-primary">
                {totalCost.toLocaleString()} {dict.patientProfile.currency}
              </span>
            </div>
            <div>
              <label className="text-muted block" htmlFor="paid-amount">
                {dict.patientProfile.amountPaid}
              </label>
              <input
                id="paid-amount"
                type="number"
                min={0}
                max={totalCost}
                step={1}
                value={paidToSave}
                onChange={(e) =>
                  setPaidAmountEGP(Math.min(totalCost, Math.max(0, Number(e.target.value) || 0)))
                }
                className="mt-1 w-full rounded-lg glass px-2 py-1 text-xs font-mono font-bold text-primary focus:border-[#caa95a] focus:outline-none"
              />
              <label className="block text-muted mt-2" htmlFor="paid-on">
                {isAr ? "تاريخ استلام المبلغ" : "Date received"}
              </label>
              <input
                id="paid-on"
                type="date"
                value={paidOn}
                max={clinicDateInputValue()}
                onChange={(e) => setPaidOn(e.target.value)}
                className="mt-1 w-full rounded-lg glass px-2 py-1 text-xs font-mono text-primary focus:border-[#caa95a] focus:outline-none"
              />
            </div>
            <div>
              <span className="text-muted block">{dict.patientProfile.remainingBalance}</span>
              <span className={`font-mono font-bold ${remaining > 0 ? "text-rose-700" : "text-primary"}`}>
                {remaining.toLocaleString()} {dict.patientProfile.currency}
              </span>
            </div>
            <div>
              <span className="text-muted block">{dict.visitNew.caseCosts}</span>
              <span className="font-mono font-bold text-primary">
                {Math.max(0, caseCost).toLocaleString()} {dict.patientProfile.currency}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-secondary mb-1">
                {dict.visitNew.caseCosts}
              </label>
              <input
                type="number"
                min={0}
                step={50}
                value={caseCost}
                onChange={(e) => setCaseCost(Number(e.target.value) || 0)}
                className="w-full rounded-lg glass px-3 py-2 text-sm text-primary font-mono font-bold focus:border-[#caa95a] focus:outline-none"
              />
              <p className="mt-1 text-[10px] text-muted">{dict.visitNew.caseCostsHint}</p>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-secondary mb-1">
                {dict.visitNew.caseCostsNote}
              </label>
              <input
                type="text"
                value={caseCostNote}
                onChange={(e) => setCaseCostNote(e.target.value)}
                placeholder={dict.visitNew.caseCostsNotePlaceholder}
                className="w-full rounded-lg glass px-3 py-2 text-sm text-primary focus:border-[#caa95a] focus:outline-none"
              />
            </div>
          </div>
          <p className="text-[11px] text-muted">{dict.visitEdit.paymentNote}</p>
        </PageSection>
        </div>

        {payments.length > 0 ? (
          <PageSection
            title={isAr ? "الدفعات وتاريخ الاستلام" : "Payments & date received"}
            description={
              isAr
                ? "غيّر تاريخ استلام كل دفعة. الدفعة تنتقل إلى الشهر الإكلينيكي المطابق ويُعاد حساب نسبة الطبيب."
                : "Change the day each payment was received. It moves to the matching clinic month and the doctor share is recalculated."
            }
          >
            <div className="space-y-2">
              {payments.map((p) => {
                const currentValue = paymentDates[p.id] ?? p.collectedOn;
                const changed = currentValue !== p.collectedOn;
                return (
                  <div key={p.id} className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="font-mono font-bold text-primary">
                      {p.amountEGP.toLocaleString()} {dict.patientProfile.currency}
                    </span>
                    <input
                      type="date"
                      value={currentValue}
                      max={clinicDateInputValue()}
                      onChange={(e) => setPaymentDates((prev) => ({ ...prev, [p.id]: e.target.value }))}
                      className="glass rounded-lg px-2 py-1 font-mono text-primary focus:border-[#caa95a] focus:outline-none"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!changed || savingPaymentId === p.id}
                      onClick={() => void handleSavePaymentDate(p.id)}
                    >
                      {isAr ? "حفظ التاريخ" : "Save date"}
                    </Button>
                  </div>
                );
              })}
            </div>
          </PageSection>
        ) : null}

        <div id="edit-step-notes">
        <PageSection title={isAr ? "ملاحظات" : "Notes"}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Textarea
              label={dict.visitNew.prescriptions}
              value={prescriptions}
              onChange={(e) => setPrescriptions(e.target.value)}
              rows={3}
            />
            <Textarea
              label={dict.visitNew.doctorNotes}
              value={doctorNotes}
              onChange={(e) => setDoctorNotes(e.target.value)}
              rows={3}
            />
          </div>
        </PageSection>
        </div>

        {error && <p className="text-xs text-rose-700">{error}</p>}

        <div className="flex items-center justify-between gap-3">
          <Button
            type="button"
            variant="danger-soft"
            size="sm"
            onClick={() => void handleDelete()}
            isLoading={isDeleting}
          >
            {dict.visitEdit.deleteVisit}
          </Button>
          <div className="flex items-center gap-3">
            <ButtonLink href={`/${locale}/patients/${patient.code}`} variant="secondary" size="sm">
              {dict.visitEdit.cancelButton}
            </ButtonLink>
            <Button variant="primary" size="sm" onClick={() => void handleSave()} isLoading={isSaving}>
              {dict.visitEdit.saveButton}
            </Button>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
