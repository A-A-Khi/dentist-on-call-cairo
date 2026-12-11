"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AppShell } from "../../../components/layout/AppShell";
import { PageHeader } from "../../../components/layout/PageHeader";
import { PageSection } from "../../../components/layout/PageSection";
import { OPEN_POST_TRANSACTION_EVENT } from "../../../components/layout/MobileNav";
import { Badge } from "../../../components/ui/Badge";
import { CountUp } from "../../../components/ui/CountUp";
import {
  DataTable,
  TableActions,
  TableAmount,
  TableText,
  dash,
  useTableDensity,
  type DataColumn,
  type SortState,
} from "../../../components/ui/DataTable";
import { Modal } from "../../../components/ui/Modal";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { SkeletonCard } from "../../../components/ui/Skeleton";
import {
  fetchFinancialCategories,
  fetchFinancialSummary,
  fetchFinancialTransactions,
  fetchOutstandingVisits,
  postFinancialTransaction,
  postInvestorEvent,
  recordVisitPayment,
  updateFinancialTransaction,
} from "../../../lib/clinical-api";
import { getDictionarySync } from "../../../i18n/get-dictionary";
import type {
  FinancialCategory,
  FinancialSummary,
  FinancialTransaction,
  InvestorProfitRow,
  Visit,
} from "../../../lib/clinical-data";
import { getStoredSessionUser } from "../../../lib/session";
import { getDashboardHref } from "../../../components/layout/nav-config";

function visitMoney(v: Visit) {
  const total =
    v.totalCostEGP ?? v.procedures.reduce((sum, p) => sum + (p.costEGP || 0), 0);
  const paid = v.paidAmountEGP ?? total;
  const remaining = v.remainingEGP ?? Math.max(total - paid, 0);
  return { total, paid, remaining };
}

type PeriodPreset =
  | "this_clinic_month"
  | "last_clinic_month"
  | "this_calendar_month"
  | "last_3_months"
  | "month_pick"
  | "custom"
  | "all";

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getClinicMonthRange(offsetMonths = 0): { dateFrom: string; dateTo: string } {
  const now = new Date();
  let startYear = now.getFullYear();
  let startMonth = now.getDate() >= 11 ? now.getMonth() : now.getMonth() - 1;
  startMonth += offsetMonths;
  const start = new Date(startYear, startMonth, 11);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 10);
  return { dateFrom: formatLocalDate(start), dateTo: formatLocalDate(end) };
}

function getCalendarMonthRange(year: number, monthIndex: number): { dateFrom: string; dateTo: string } {
  const start = new Date(year, monthIndex, 1);
  const end = new Date(year, monthIndex + 1, 0);
  return { dateFrom: formatLocalDate(start), dateTo: formatLocalDate(end) };
}

export default function FinancialsPage() {
  const params = useParams();
  const router = useRouter();
  const locale = (params?.locale as string) || "en";
  const dict = getDictionarySync(locale);
  const isAr = locale === "ar";
  const currency = isAr ? "ج.م" : "EGP";

  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [categories, setCategories] = useState<FinancialCategory[]>([]);
  const [outstanding, setOutstanding] = useState<Visit[]>([]);
  const [summary, setSummary] = useState<FinancialSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isPostOpen, setIsPostOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<FinancialTransaction | null>(null);
  const [txType, setTxType] = useState<"REVENUE" | "EXPENSE">("EXPENSE");
  const [categoryId, setCategoryId] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editDate, setEditDate] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [payingVisitId, setPayingVisitId] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [isPaying, setIsPaying] = useState(false);
  const [payoutInvestor, setPayoutInvestor] = useState<InvestorProfitRow | null>(null);
  const [payoutAmount, setPayoutAmount] = useState("");
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [isPayingOut, setIsPayingOut] = useState(false);
  const [density, setDensity] = useTableDensity("compact");
  const [sort, setSort] = useState<SortState>({ id: "date", dir: "desc" });
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>("all");
  const [pickedMonth, setPickedMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [customFrom, setCustomFrom] = useState(() => getClinicMonthRange(0).dateFrom);
  const [customTo, setCustomTo] = useState(() => getClinicMonthRange(0).dateTo);
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<"ALL" | "EXPENSE" | "REVENUE">("ALL");
  const [ledgerCategoryFilter, setLedgerCategoryFilter] = useState<string>("ALL");
  const [ledgerSearch, setLedgerSearch] = useState("");

  const activeRange = useMemo<{ dateFrom?: string; dateTo?: string }>(() => {
    const now = new Date();
    if (periodPreset === "this_clinic_month") return getClinicMonthRange(0);
    if (periodPreset === "last_clinic_month") return getClinicMonthRange(-1);
    if (periodPreset === "this_calendar_month") {
      return getCalendarMonthRange(now.getFullYear(), now.getMonth());
    }
    if (periodPreset === "last_3_months") {
      const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      return { dateFrom: formatLocalDate(start), dateTo: formatLocalDate(now) };
    }
    if (periodPreset === "month_pick" && pickedMonth) {
      const [y, m] = pickedMonth.split("-").map(Number);
      if (y && m) return getCalendarMonthRange(y, m - 1);
    }
    if (periodPreset === "custom") {
      return {
        dateFrom: customFrom || undefined,
        dateTo: customTo || undefined,
      };
    }
    return {};
  }, [periodPreset, pickedMonth, customFrom, customTo]);

  const openPostTransaction = () => {
    setPostError(null);
    setEditingTx(null);
    setTxType("EXPENSE");
    setEditAmount("");
    setEditDescription("");
    setEditDate(formatLocalDate(new Date()));
    setIsPostOpen(true);
  };

  useEffect(() => {
    const role = getStoredSessionUser()?.role ?? "DOCTOR";
    if (role !== "ADMIN") {
      router.replace(getDashboardHref(locale, "DOCTOR"));
    }
  }, [locale, router]);

  useEffect(() => {
    const onOpen = () => openPostTransaction();
    window.addEventListener(OPEN_POST_TRANSACTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_POST_TRANSACTION_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const post = new URLSearchParams(window.location.search).get("post");
    if (post !== "1") return;
    openPostTransaction();
    router.replace(`/${locale}/financials`, { scroll: false });
  }, [locale, router]);

  const filteredCategories = useMemo(
    () => categories.filter((c) => c.transactionType === txType && c.isActive),
    [categories, txType]
  );

  const isEditModalOpen = editingTx !== null;
  const isTxFormOpen = isPostOpen || isEditModalOpen;

  const canEditTx = (tx: FinancialTransaction) => tx.status === "POSTED";

  const openEditTx = (tx: FinancialTransaction) => {
    if (!canEditTx(tx)) return;
    setPostError(null);
    setEditingTx(tx);
    setTxType(tx.type);
    setCategoryId(tx.categoryId || "");
    setEditAmount(String(tx.amountEGP));
    setEditDescription(tx.description || "");
    setEditDate(tx.date);
    setIsPostOpen(false);
  };

  const closeTxForm = () => {
    setIsPostOpen(false);
    setEditingTx(null);
    setPostError(null);
    setIsSaving(false);
  };

  const filteredTransactions = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (ledgerTypeFilter !== "ALL" && tx.type !== ledgerTypeFilter) return false;
      if (ledgerCategoryFilter !== "ALL" && tx.categoryId !== ledgerCategoryFilter) return false;
      if (q) {
        const hay = `${tx.description || ""} ${tx.category || ""} ${tx.patientName || ""} ${tx.doctorName || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [transactions, ledgerTypeFilter, ledgerCategoryFilter, ledgerSearch]);

  const sortedTransactions = useMemo(() => {
    if (!sort) return filteredTransactions;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...filteredTransactions].sort((a, b) => {
      if (sort.id === "amount") return (a.amountEGP - b.amountEGP) * dir;
      if (sort.id === "date") return String(a.date).localeCompare(String(b.date)) * dir;
      if (sort.id === "ref") return a.id.localeCompare(b.id) * dir;
      if (sort.id === "category") return String(a.category).localeCompare(String(b.category)) * dir;
      return 0;
    });
  }, [filteredTransactions, sort]);

  const ledgerColumns: DataColumn<FinancialTransaction>[] = [
    {
      id: "ref",
      header: isAr ? "رقم القيد" : "Ref",
      sortable: true,
      minWidth: 96,
      cardRole: "id",
      cardLabel: isAr ? "رقم القيد" : "Entry ID",
      truncate: false,
      cell: (tx) => (
        <span className="font-mono font-medium text-[var(--gold-primary)]">
          {dash(tx.id.slice(0, 8).toUpperCase())}
        </span>
      ),
    },
    {
      id: "date",
      header: dict.financials.table.date,
      sortable: true,
      numeric: true,
      cardRole: "meta",
      cardLabel: isAr ? "بتاريخ" : "Posted",
      cell: (tx) => dash(tx.date),
    },
    {
      id: "category",
      header: dict.financials.table.category,
      sortable: true,
      truncate: false,
      cardRole: "detail",
      cardLabel: isAr ? "الفئة" : "Category",
      cell: (tx) =>
        tx.category ? (
          <Badge variant={tx.type === "REVENUE" ? "emerald" : "rose"} size="sm">
            {tx.category}
          </Badge>
        ) : (
          "–"
        ),
    },
    {
      id: "description",
      header: dict.financials.table.description,
      minWidth: 180,
      cardRole: "detail",
      cardLabel: isAr ? "البيان" : "Notes",
      cell: (tx) => <TableText className="text-secondary">{dash(tx.description)}</TableText>,
      truncate: false,
    },
    {
      id: "party",
      header: dict.financials.table.patientDoctor,
      pin: true,
      cardRole: "identity",
      truncate: false,
      cardCell: (tx) =>
        dash(tx.patientName) !== "–"
          ? tx.patientName
          : isAr
            ? "مصروفات عامة"
            : "General clinic",
      cell: (tx) =>
        tx.patientName ? (
          <div className="min-w-0 max-w-[12rem]">
            <TableText className="font-semibold text-primary">{tx.patientName}</TableText>
            <TableText className="text-[10px] text-muted">{dash(tx.doctorName)}</TableText>
          </div>
        ) : (
          <span className="text-muted">{isAr ? "مصروفات عامة" : "General clinic"}</span>
        ),
    },
    {
      id: "amount",
      header: dict.financials.table.amount,
      sortable: true,
      numeric: true,
      cardRole: "value",
      cell: (tx) => (
        <TableAmount
          value={tx.type === "EXPENSE" ? -Math.abs(tx.amountEGP) : tx.amountEGP}
          currency={currency}
          signed="auto"
          className="font-semibold"
        />
      ),
    },
    {
      id: "status",
      header: dict.financials.table.status,
      align: "end",
      cardRole: "state",
      cell: (tx) =>
        tx.status ? (
          <Badge variant="neutral" size="sm">
            {tx.status}
          </Badge>
        ) : (
          "–"
        ),
      truncate: false,
    },
    {
      id: "actions",
      header: dict.common.actions,
      actions: true,
      cardRole: "actions",
      truncate: false,
      cell: (tx) =>
        canEditTx(tx) ? (
          <TableActions
            items={[
              {
                id: "edit",
                label: dict.financials.table.edit,
                tone: "accent",
                onClick: () => openEditTx(tx),
              },
            ]}
          />
        ) : (
          <span className="text-[10px] text-muted" title={dict.financials.editLockedHint}>
            –
          </span>
        ),
    },
  ];

  const loadData = async (range = activeRange) => {
    setIsLoading(true);
    try {
      const [txData, catData, outstandingData, summaryData] = await Promise.all([
        fetchFinancialTransactions(range),
        fetchFinancialCategories(),
        fetchOutstandingVisits(),
        fetchFinancialSummary(range),
      ]);
      setTransactions(txData);
      setCategories(catData);
      setOutstanding(outstandingData);
      setSummary(summaryData);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadData(activeRange);
  }, [activeRange]);

  useEffect(() => {
    if (!isTxFormOpen) return;
    const stillValid = filteredCategories.some((c) => c.id === categoryId);
    if (stillValid) return;
    const preferred =
      (editingTx?.categoryId &&
        filteredCategories.find((c) => c.id === editingTx.categoryId)?.id) ||
      filteredCategories[0]?.id ||
      "";
    setCategoryId(preferred);
  }, [isTxFormOpen, filteredCategories, categoryId, editingTx]);

  const totalRevenue = summary?.grossCollectedEGP ?? transactions
    .filter((t) => t.type === "REVENUE")
    .reduce((sum, t) => sum + t.amountEGP, 0);

  const totalExpense = summary?.totalExpensesEGP ?? transactions
    .filter((t) => t.type === "EXPENSE")
    .reduce((sum, t) => sum + t.amountEGP, 0);

  const doctorShare = summary?.doctorShareEGP ?? 0;
  const assistantShare = summary?.assistantShareEGP ?? 0;
  const referralShare = summary?.referralShareEGP ?? 0;
  const caseCosts = summary?.caseCostsEGP ?? 0;
  const clinicShare = summary?.clinicShareEGP ?? totalRevenue;
  const avgCase = summary?.avgCaseEGP ?? 0;
  const netProfit = summary?.netClinicProfitEGP ?? clinicShare - totalExpense;
  const totalOutstanding = outstanding.reduce((sum, v) => sum + visitMoney(v).remaining, 0);

  const categoryLabel = (cat: FinancialCategory) =>
    isAr && cat.nameAr ? cat.nameAr : cat.nameEn;

  const handleRecordPayment = async (visit: Visit) => {
    const { remaining } = visitMoney(visit);
    const amount = parseInt(paymentAmount, 10);
    if (!amount || amount <= 0 || amount > remaining) {
      setPaymentError(dict.financials.paymentError);
      return;
    }
    setIsPaying(true);
    setPaymentError(null);
    try {
      await recordVisitPayment(visit.id, amount);
      setPayingVisitId(null);
      setPaymentAmount("");
      await loadData();
    } catch {
      setPaymentError(dict.financials.paymentError);
    } finally {
      setIsPaying(false);
    }
  };

  return (
    <AppShell locale={locale}>
      <div className="space-y-5">
        <PageHeader
          title={dict.financials.title}
          subtitle={dict.financials.subtitle}
          actions={
            <div className="hidden md:block">
              <Button
                type="button"
                variant="primary"
                size="sm"
                aria-label={dict.financials.postTransaction}
                title={dict.financials.postTransaction}
                className="!h-9 !w-9 !rounded-lg !px-0"
                onClick={openPostTransaction}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.25" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14m7-7H5" />
                </svg>
              </Button>
            </div>
          }
        />

        {/* Period / Month selector */}
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "this_clinic_month", ar: "شهر العيادة الحالي (11–10)", en: "This clinic month (11–10)" },
                  { id: "last_clinic_month", ar: "شهر العيادة السابق", en: "Last clinic month" },
                  { id: "this_calendar_month", ar: "الشهر الميلادي الحالي", en: "This calendar month" },
                  { id: "last_3_months", ar: "آخر 3 شهور", en: "Last 3 months" },
                  { id: "month_pick", ar: "اختيار شهر", en: "Pick month" },
                  { id: "custom", ar: "فترة مخصصة", en: "Custom range" },
                  { id: "all", ar: "الكل", en: "All time" },
                ] as const
              ).map((preset) => {
                const active = periodPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setPeriodPreset(preset.id)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      active
                        ? "bg-[var(--gold-primary)] text-white shadow-sm"
                        : "border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-secondary hover:border-[var(--gold-primary)]/50 hover:text-primary"
                    }`}
                  >
                    {isAr ? preset.ar : preset.en}
                  </button>
                );
              })}
            </div>
            <span className="font-mono text-[11px] text-muted">
              {activeRange.dateFrom || activeRange.dateTo
                ? `${activeRange.dateFrom ?? "…"} → ${activeRange.dateTo ?? "…"}`
                : isAr
                  ? "كل الفترات"
                  : "All time"}
            </span>
          </div>

          {periodPreset === "month_pick" && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label className="text-xs text-secondary">
                {isAr ? "اختر الشهر:" : "Select month:"}
              </label>
              <input
                type="month"
                value={pickedMonth}
                onChange={(e) => setPickedMonth(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-primary"
              />
            </div>
          )}

          {periodPreset === "custom" && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label className="text-xs text-secondary">{isAr ? "من:" : "From:"}</label>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-primary"
              />
              <label className="text-xs text-secondary">{isAr ? "إلى:" : "To:"}</label>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-primary"
              />
            </div>
          )}
        </section>

        {/* Primary KPIs — profit hero + supporting breakdown */}
        {isLoading ? (
          <div className="space-y-4">
            <SkeletonCard />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <SkeletonCard />
              <SkeletonCard />
              <SkeletonCard />
            </div>
          </div>
        ) : (
          <section className="space-y-5">
            <div className="relative ps-3.5">
              <span
                aria-hidden
                className={`absolute inset-y-1 start-0 w-[3px] rounded-full ${
                  netProfit >= 0 ? "bg-emerald-600/70" : "bg-rose-600/70"
                }`}
              />
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <p className="text-sm font-medium text-secondary">
                  {dict.financials.stats.profit}
                </p>
                {clinicShare > 0 && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      netProfit >= 0 ? "text-emerald-700/80" : "text-rose-700/80"
                    }`}
                  >
                    {netProfit >= 0 ? "+" : "−"}
                    {Math.abs((netProfit / clinicShare) * 100).toLocaleString(locale === "ar" ? "ar-EG" : "en-EG", {
                      maximumFractionDigits: 1,
                    })}
                    % {isAr ? "هامش" : "margin"}
                  </span>
                )}
              </div>
              <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <CountUp
                  value={Math.abs(netProfit)}
                  locale={locale}
                  prefix={netProfit >= 0 ? "+" : "−"}
                  durationMs={1200}
                  className={`min-w-0 font-mono text-[clamp(1.75rem,8vw,3rem)] font-semibold tracking-tight tabular-nums sm:text-5xl ${
                    netProfit >= 0 ? "text-emerald-700" : "text-rose-700"
                  }`}
                />
                <span className="text-sm font-medium text-secondary sm:text-lg">{currency}</span>
              </div>
              <p className="mt-2 text-xs text-muted">
                {isAr ? "حصة العيادة − المصروفات" : "Clinic share − expenses"}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-[var(--border-subtle)] pt-4 sm:grid-cols-3 sm:gap-0">
              <div className="min-w-0 sm:pe-5">
                <p className="text-xs text-muted">{dict.financials.stats.revenue}</p>
                <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1">
                  <CountUp
                    value={totalRevenue}
                    locale={locale}
                    prefix="+"
                    durationMs={1000}
                    className="min-w-0 font-mono text-lg font-semibold tabular-nums text-emerald-700 sm:text-xl"
                  />
                  <span className="text-xs font-medium text-muted">{currency}</span>
                </div>
              </div>
              <div className="min-w-0 sm:border-s sm:border-[var(--border-subtle)] sm:px-5">
                <p className="text-xs text-muted">{dict.financials.stats.clinicShare}</p>
                <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1">
                  <CountUp
                    value={clinicShare}
                    locale={locale}
                    durationMs={1050}
                    className="min-w-0 font-mono text-lg font-semibold tabular-nums text-primary sm:text-xl"
                  />
                  <span className="text-xs font-medium text-muted">{currency}</span>
                </div>
              </div>
              <div className="min-w-0 sm:border-s sm:border-[var(--border-subtle)] sm:ps-5">
                <p className="text-xs text-muted">{dict.financials.stats.expenses}</p>
                <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1">
                  <CountUp
                    value={totalExpense}
                    locale={locale}
                    prefix="−"
                    durationMs={1100}
                    className="min-w-0 font-mono text-lg font-semibold tabular-nums text-rose-700 sm:text-xl"
                  />
                  <span className="text-xs font-medium text-muted">{currency}</span>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Expense breakdown by category */}
        {!isLoading && (
          <PageSection
            title={isAr ? "تفاصيل المصروفات حسب الفئة" : "Expenses by category"}
            description={
              isAr
                ? "اضغط على أي فئة لتصفية سجل الحركات المالية أدناه"
                : "Click any category to filter the ledger below"
            }
            actions={
              ledgerCategoryFilter !== "ALL" ? (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setLedgerCategoryFilter("ALL");
                    setLedgerTypeFilter("ALL");
                  }}
                >
                  {isAr ? "إظهار الكل" : "Clear filter"}
                </Button>
              ) : undefined
            }
          >
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <p className="text-[11px] text-muted">{isAr ? "إجمالي المصروفات" : "Total expenses"}</p>
                <p className="mt-1 font-mono text-base font-semibold text-rose-700 tabular-nums">
                  {totalExpense.toLocaleString()} {currency}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <p className="text-[11px] text-muted">{isAr ? "عدد المصروفات" : "Expense entries"}</p>
                <p className="mt-1 font-mono text-base font-semibold text-primary tabular-nums">
                  {(summary?.expenseCount ?? 0).toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <p className="text-[11px] text-muted">{isAr ? "متوسط المصروف" : "Average expense"}</p>
                <p className="mt-1 font-mono text-base font-semibold text-primary tabular-nums">
                  {(summary?.avgExpenseEGP ?? 0).toLocaleString()} {currency}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <p className="text-[11px] text-muted">{isAr ? "أعلى فئة صرف" : "Top category"}</p>
                <p className="mt-1 truncate text-sm font-semibold text-primary">
                  {summary?.expensesByCategory && summary.expensesByCategory.length > 0
                    ? isAr && summary.expensesByCategory[0].nameAr
                      ? summary.expensesByCategory[0].nameAr
                      : summary.expensesByCategory[0].nameEn
                    : "–"}
                </p>
              </div>
            </div>

            {!summary?.expensesByCategory || summary.expensesByCategory.length === 0 ? (
              <p className="text-xs text-muted">
                {isAr
                  ? "لا توجد مصروفات مسجلة في هذه الفترة."
                  : "No expenses recorded in this period."}
              </p>
            ) : (
              <div className="space-y-2.5">
                {summary.expensesByCategory.map((row) => {
                  const isSelected = ledgerCategoryFilter === row.categoryId;
                  const label = isAr && row.nameAr ? row.nameAr : row.nameEn;
                  return (
                    <button
                      key={row.categoryId}
                      type="button"
                      onClick={() => {
                        if (isSelected) {
                          setLedgerCategoryFilter("ALL");
                        } else {
                          setLedgerTypeFilter("EXPENSE");
                          setLedgerCategoryFilter(row.categoryId);
                        }
                      }}
                      className={`w-full rounded-lg border p-3 text-start transition ${
                        isSelected
                          ? "border-rose-500 bg-rose-500/5"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-rose-500/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-primary truncate">{label}</span>
                          <span className="text-[11px] text-muted">
                            ({row.count} {isAr ? "حركة" : row.count === 1 ? "entry" : "entries"})
                          </span>
                        </div>
                        <div className="flex items-center gap-3 font-mono tabular-nums">
                          <span className="text-[11px] text-muted">{row.sharePercent}%</span>
                          <span className="font-semibold text-rose-700">
                            {row.amountEGP.toLocaleString()} {currency}
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
                        <div
                          className="h-full rounded-full bg-rose-600/80 transition-all"
                          style={{ width: `${Math.min(100, Math.max(2, row.sharePercent))}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </PageSection>
        )}

        {/* Outstanding balances (compact, only the actionable list) */}
        <PageSection
          title={dict.financials.outstandingTitle}
          actions={
            totalOutstanding > 0 ? (
              <span className="font-mono text-xs font-bold text-rose-700">
                {totalOutstanding.toLocaleString()} {currency}
              </span>
            ) : undefined
          }
        >
          {isLoading ? (
            <div className="grid grid-cols-1 gap-3">
              <SkeletonCard />
            </div>
          ) : outstanding.length === 0 ? (
            <p className="text-xs text-secondary">{dict.financials.outstandingEmpty}</p>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {outstanding.map((visit) => {
                const money = visitMoney(visit);
                return (
                  <div key={visit.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                      <div>
                        <Link
                          href={`/${locale}/patients/${visit.patientId}`}
                          className="text-sm font-semibold text-primary hover:text-gold"
                        >
                          {visit.patientName || visit.patientId}
                        </Link>
                        <p className="text-[11px] text-secondary">
                          {visit.date}
                          {visit.doctorName ? ` • ${visit.doctorName}` : ""}
                        </p>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-[11px] text-end sm:gap-4 sm:text-start">
                        <div className="min-w-0">
                          <span className="block truncate text-muted">{dict.patientProfile.totalCost}</span>
                          <span className="block truncate font-mono font-semibold tabular-nums text-secondary">
                            {money.total.toLocaleString()}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <span className="block truncate text-muted">{dict.patientProfile.amountPaid}</span>
                          <span className="block truncate font-mono font-semibold tabular-nums text-emerald-700">
                            {money.paid.toLocaleString()}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <span className="block truncate text-muted">
                            {dict.patientProfile.remainingBalance}
                          </span>
                          <span className="block truncate font-mono font-bold tabular-nums text-rose-700">
                            {money.remaining.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    </div>

                    {payingVisitId === visit.id ? (
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          type="number"
                          min={1}
                          max={money.remaining}
                          value={paymentAmount}
                          onChange={(e) => setPaymentAmount(e.target.value)}
                          placeholder={dict.financials.paymentAmount}
                          className="w-full rounded-lg border border-[var(--border-subtle)] bg-white px-3 py-2 font-mono text-xs focus:border-[var(--gold-primary)] focus:outline-none sm:w-40"
                        />
                        <Button
                          type="button"
                          variant="primary"
                          size="xs"
                          disabled={isPaying}
                          onClick={() => void handleRecordPayment(visit)}
                        >
                          {dict.financials.confirmPayment}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setPayingVisitId(null);
                            setPaymentAmount("");
                            setPaymentError(null);
                          }}
                        >
                          {dict.patientProfile.cancel}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setPayingVisitId(visit.id);
                          setPaymentAmount(String(money.remaining));
                          setPaymentError(null);
                        }}
                      >
                        {dict.financials.recordPayment}
                      </Button>
                    )}
                    {payingVisitId === visit.id && paymentError && (
                      <p className="text-[11px] text-rose-600">{paymentError}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </PageSection>

        {/* Ledger — primary work area */}
        <DataTable
          columns={ledgerColumns}
          rows={sortedTransactions}
          getRowId={(tx) => tx.id}
          density={density}
          onDensityChange={setDensity}
          densityLabels={{
            compact: dict.common.densityCompact,
            default: dict.common.densityDefault,
            comfortable: dict.common.densityComfortable,
          }}
          sort={sort}
          onSortChange={setSort}
          sortControlLabel={dict.common.sort}
          loading={isLoading}
          loadingMessage={dict.common.loading}
          emptyMessage={
            isAr ? "لا توجد معاملات مالية مسجلة حتى الآن." : "No financial ledger transactions posted yet."
          }
          sheetTitle={(tx) =>
            tx.patientName || (isAr ? "مصروفات عامة" : "General clinic")
          }
          sheetDescription={(tx) => tx.id.slice(0, 8).toUpperCase()}
          toolbar={
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div className="flex min-w-0 items-center gap-3">
                <h3 className="truncate text-sm font-semibold text-primary">
                  {dict.financials.transactionRegister}
                </h3>
                <span className="shrink-0 text-[11px] tabular-nums text-muted">
                  {filteredTransactions.length} / {transactions.length} {isAr ? "حركات" : "entries"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "ALL", ar: "الكل", en: "All" },
                    { id: "EXPENSE", ar: "مصروفات", en: "Expenses" },
                    { id: "REVENUE", ar: "إيرادات", en: "Revenue" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setLedgerTypeFilter(t.id);
                      if (t.id !== "EXPENSE" && ledgerCategoryFilter !== "ALL") {
                        setLedgerCategoryFilter("ALL");
                      }
                    }}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                      ledgerTypeFilter === t.id
                        ? "bg-[var(--gold-primary)] text-white"
                        : "border border-[var(--border-subtle)] text-secondary hover:text-primary"
                    }`}
                  >
                    {isAr ? t.ar : t.en}
                  </button>
                ))}
                <select
                  value={ledgerCategoryFilter}
                  onChange={(e) => setLedgerCategoryFilter(e.target.value)}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-primary"
                >
                  <option value="ALL">{isAr ? "كل الفئات" : "All categories"}</option>
                  {categories
                    .filter((c) => ledgerTypeFilter === "ALL" || c.transactionType === ledgerTypeFilter)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {categoryLabel(c)}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  placeholder={isAr ? "بحث في البيان..." : "Search notes..."}
                  className="w-36 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-primary placeholder:text-muted"
                />
              </div>
            </div>
          }
        />

        {!isLoading && (
          <>
            {/* Secondary: share breakdown — one tight row, no nested cards */}
            <PageSection
              title={isAr ? "توزيع الحصص" : "Share breakdown"}
              description={
                isAr
                  ? "بعد خصم تكاليف الحالة · حصة الطبيب متدرجة حسب صافي الشهر"
                  : "After case costs · doctor share is tiered by monthly net"
              }
            >
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
                {[
                  { label: dict.financials.stats.caseCosts, value: caseCosts },
                  { label: dict.financials.stats.doctorShare, value: doctorShare },
                  { label: dict.financials.stats.assistantShare, value: assistantShare },
                  { label: dict.financials.stats.referralShare, value: referralShare },
                  { label: dict.financials.stats.avgCase, value: avgCase },
                ].map((item, i) => (
                  <div key={i} className="min-w-0 border-s border-[var(--border-subtle)] ps-3">
                    <dt className="truncate text-[11px] text-muted">{item.label}</dt>
                    <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-primary">
                      {item.value.toLocaleString()}{" "}
                      <span className="text-[10px] font-medium text-muted">{currency}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <details className="mt-3 text-[11px] text-muted">
                <summary className="cursor-pointer text-secondary hover:text-primary">
                  {isAr ? "تفاصيل قاعدة التوزيع" : "How the split works"}
                </summary>
                <p className="mt-1.5 leading-relaxed">{dict.financials.splitHelp}</p>
              </details>
            </PageSection>

            <PageSection
              title={dict.financials.investorsTitle}
              description={dict.financials.investorsHelp}
              actions={
                summary?.investorProfit ? (
                  <span className="font-mono text-xs font-bold text-[var(--gold-primary)]">
                    {dict.financials.investorsPool}:{" "}
                    {(summary.investorProfit.poolEGP ?? 0).toLocaleString()} {currency}
                  </span>
                ) : undefined
              }
            >
              {!summary?.investorProfit?.investors?.length ? (
                <p className="text-xs text-secondary">{dict.financials.investorsEmpty}</p>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-muted">
                    {dict.financials.investorsAsOf}: {summary.investorProfit.asOf}
                  </p>
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {summary.investorProfit.investors.map((inv) => {
                      const displayName = isAr ? inv.nameAr || inv.nameEn : inv.nameEn;
                      return (
                        <div
                          key={inv.id}
                          className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 lg:flex-row lg:items-center lg:justify-between"
                        >
                          <div className="flex items-center gap-2 lg:w-56">
                            <p className="text-sm font-semibold text-primary">{displayName}</p>
                            <Badge variant="gold">
                              {inv.weightPercent.toLocaleString(undefined, {
                                maximumFractionDigits: 2,
                              })}
                              %
                            </Badge>
                          </div>
                          <div className="grid flex-1 grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-4">
                            <div>
                              <p className="text-muted">{dict.financials.investorsCapital}</p>
                              <p className="font-mono text-secondary">
                                {inv.capitalEGP.toLocaleString()} {currency}
                              </p>
                            </div>
                            <div>
                              <p className="text-muted">{dict.financials.investorsWeight}</p>
                              <p className="font-mono text-secondary">
                                {inv.capitalDays.toLocaleString()} {isAr ? "رأس×يوم" : "cap·days"}
                              </p>
                            </div>
                            <div>
                              <p className="text-muted">{dict.financials.investorsEarned}</p>
                              <p className="font-mono text-secondary">
                                {inv.earnedEGP.toLocaleString()} {currency}
                              </p>
                            </div>
                            <div>
                              <p className="text-muted">{dict.financials.investorsPaid}</p>
                              <p className="font-mono text-secondary">
                                {inv.paidEGP.toLocaleString()} {currency}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-3 lg:justify-end">
                            <div>
                              <p className="text-[11px] text-muted">{dict.financials.investorsOwed}</p>
                              <p className="font-mono text-sm font-bold text-[var(--gold-primary)]">
                                {inv.owedEGP.toLocaleString()} {currency}
                              </p>
                            </div>
                            <Button
                              variant="accent"
                              size="xs"
                              onClick={() => {
                                setPayoutError(null);
                                setPayoutAmount(String(inv.owedEGP || ""));
                                setPayoutInvestor(inv);
                              }}
                            >
                              {dict.financials.investorsRecordPayout}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </PageSection>

            {/* Monthly net profit chart (clinic months: 11th -> 10th) */}
            <PageSection
              title={
                isAr
                  ? "صافي الربح الشهري (من 11 إلى 10)"
                  : "Monthly net profit (11th – 10th)"
              }
              description={
                isAr
                  ? "حصة العيادة − المصروفات لكل شهر عيادة من يوم 11 حتى يوم 10 من الشهر التالي"
                  : "Clinic share − expenses for each clinic month from the 11th through the 10th of the next month"
              }
            >
              {!summary?.monthlyProfit || summary.monthlyProfit.length === 0 ? (
                <p className="text-xs text-muted">
                  {isAr ? "لا توجد بيانات شهرية بعد." : "No monthly profit data yet."}
                </p>
              ) : (
                (() => {
                  const rows = summary.monthlyProfit;
                  const maxAbs = Math.max(
                    1,
                    ...rows.map((r) => Math.abs(r.netProfitEGP))
                  );
                  const formatRangeLabel = (startDate: string, endDate: string) => {
                    const [, sm, sd] = startDate.split("-");
                    const [, em, ed] = endDate.split("-");
                    return `${Number(sd)}/${Number(sm)} – ${Number(ed)}/${Number(em)}`;
                  };
                  return (
                    <div className="space-y-4">
                      <div className="overflow-x-auto pb-2">
                        <div className="flex min-w-[320px] items-end gap-3 sm:gap-5 pt-6 pb-2 border-b border-[var(--border-subtle)]">
                          {rows.map((row) => {
                            const isPositive = row.netProfitEGP >= 0;
                            const heightPct = Math.max(
                              6,
                              Math.round((Math.abs(row.netProfitEGP) / maxAbs) * 100)
                            );
                            return (
                              <div
                                key={row.monthKey}
                                className="flex min-w-[84px] flex-1 flex-col items-center gap-2"
                                title={`${row.startDate} → ${row.endDate}\n${
                                  isAr ? "حصة العيادة" : "Clinic share"
                                }: ${row.clinicShareEGP.toLocaleString()} ${currency}\n${
                                  isAr ? "المصروفات" : "Expenses"
                                }: ${row.expensesEGP.toLocaleString()} ${currency}\n${
                                  isAr ? "صافي الربح" : "Net profit"
                                }: ${row.netProfitEGP.toLocaleString()} ${currency}`}
                              >
                                <span
                                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                                    isPositive ? "text-emerald-700" : "text-rose-700"
                                  }`}
                                >
                                  {isPositive ? "+" : "−"}
                                  {Math.abs(row.netProfitEGP).toLocaleString()}
                                </span>
                                <div className="flex h-40 w-full max-w-[52px] items-end justify-center rounded-t-md bg-[var(--bg-canvas)]/60 p-1">
                                  <div
                                    className={`w-full rounded-t-md transition-all ${
                                      isPositive
                                        ? "bg-emerald-600/85 hover:bg-emerald-600"
                                        : "bg-rose-600/85 hover:bg-rose-600"
                                    }`}
                                    style={{ height: `${heightPct}%` }}
                                  />
                                </div>
                                <div className="text-center">
                                  <p className="font-mono text-[11px] font-medium text-primary whitespace-nowrap">
                                    {formatRangeLabel(row.startDate, row.endDate)}
                                  </p>
                                  <p className="font-mono text-[10px] text-muted">
                                    {row.startDate.slice(0, 4)}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {rows.map((row) => (
                          <div
                            key={`${row.monthKey}-detail`}
                            className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
                          >
                            <div>
                              <p className="font-mono font-semibold text-primary">
                                {formatRangeLabel(row.startDate, row.endDate)}
                              </p>
                              <p className="text-[10px] text-muted">
                                {isAr ? "حصة" : "Share"}: {row.clinicShareEGP.toLocaleString()} ·{" "}
                                {isAr ? "مصروفات" : "Exp"}: {row.expensesEGP.toLocaleString()}
                              </p>
                            </div>
                            <span
                              className={`font-mono font-semibold tabular-nums ${
                                row.netProfitEGP >= 0 ? "text-emerald-700" : "text-rose-700"
                              }`}
                            >
                              {row.netProfitEGP >= 0 ? "+" : "−"}
                              {Math.abs(row.netProfitEGP).toLocaleString()} {currency}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()
              )}
            </PageSection>
          </>
        )}
      </div>

      <Modal
        isOpen={isTxFormOpen}
        onClose={closeTxForm}
        title={editingTx ? dict.financials.editTransaction : dict.financials.postTransaction}
        description={
          editingTx
            ? isAr
              ? "تعديل مبلغ أو فئة أو بيان القيد المالي"
              : "Update amount, category, or description for this ledger entry"
            : isAr
              ? "تسجيل مقبوضات علاجية أو دفع مصروف حسب الفئة"
              : "Record collection or categorized clinic expense"
        }
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setPostError(null);
            const formData = new FormData(e.currentTarget);
            const amountEGP = parseInt(
              editingTx
                ? editAmount
                : ((formData.get("amount") as string) || "0"),
              10
            );
            const description = editingTx
              ? editDescription
              : ((formData.get("description") as string) || "");
            const selected = filteredCategories.find((c) => c.id === categoryId);

            if (!selected) {
              setPostError(isAr ? "اختر فئة أو أضف فئة جديدة من الإعدادات." : "Choose a category, or add one in Settings.");
              return;
            }

            if (!(amountEGP > 0)) {
              setPostError(isAr ? "أدخل مبلغاً صالحاً أكبر من صفر." : "Enter a valid amount greater than zero.");
              return;
            }

            setIsSaving(true);
            try {
              if (editingTx) {
                await updateFinancialTransaction(editingTx.id, {
                  type: txType,
                  amountEGP,
                  description,
                  categoryId: selected.id,
                  categoryName: selected.nameEn,
                  effectiveOn: editDate || editingTx.date,
                });
              } else {
                await postFinancialTransaction({
                  type: txType,
                  amountEGP,
                  description,
                  categoryId: selected.id,
                  categoryName: selected.nameEn,
                  effectiveOn: editDate || undefined,
                });
              }
              await loadData();
              closeTxForm();
            } catch (err) {
              const fallback = editingTx
                ? isAr
                  ? "تعذر حفظ التعديلات. تحقق من الفئة وحاول مجددًا."
                  : "Could not save changes. Check the category and try again."
                : isAr
                  ? "تعذر ترحيل الحركة. تحقق من الفئة وحاول مجددًا."
                  : "Could not post transaction. Check the category and try again.";
              setPostError(err instanceof Error && err.message ? err.message : fallback);
            } finally {
              setIsSaving(false);
            }
          }}
          className="space-y-4 text-xs"
        >
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">
              {isAr ? "نوع الحركة المالية" : "Transaction Type"}
            </label>
            <select
              name="type"
              value={txType}
              onChange={(e) => setTxType(e.target.value as "REVENUE" | "EXPENSE")}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-white px-3.5 py-2 text-xs text-primary focus:border-[var(--gold-primary)] focus:outline-none"
            >
              <option value="REVENUE">{isAr ? "إيراد / دفعة مريض (+)" : "Revenue / Patient Payment (+)"}</option>
              <option value="EXPENSE">{isAr ? "مصروف / تكلفة تشغيلية (-)" : "Expense / Operational (-)"}</option>
            </select>
          </div>

          {editingTx ? (
            <>
              <Input
                name="amount"
                label={isAr ? "المبلغ (ج.م)" : "Amount (EGP)"}
                type="number"
                min={1}
                value={editAmount}
                onChange={(e) => setEditAmount(e.target.value)}
                required
              />
              <Input
                name="effectiveOn"
                label={isAr ? "التاريخ الفعلي" : "Effective date"}
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                required
              />
            </>
          ) : (
            <>
              <Input name="amount" label={isAr ? "المبلغ (ج.م)" : "Amount (EGP)"} type="number" placeholder="e.g. 1500" required />
              <Input
                name="effectiveOn"
                label={isAr ? "التاريخ الفعلي" : "Effective date"}
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                required
              />
            </>
          )}

          <div>
            <label className="block text-xs font-medium text-secondary mb-1">
              {isAr ? "فئة المصروف / الإيراد" : "Category"}
            </label>
            <select
              name="categoryId"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              required
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-white px-3.5 py-2 text-xs text-primary focus:border-[var(--gold-primary)] focus:outline-none"
            >
              {filteredCategories.length === 0 ? (
                <option value="">{isAr ? "لا توجد فئات — أضف من الإعدادات" : "No categories — add in Settings"}</option>
              ) : (
                filteredCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {categoryLabel(cat)}
                  </option>
                ))
              )}
            </select>
          </div>

          {editingTx ? (
            <Input
              name="description"
              label={isAr ? "البيان / الوصف" : "Description"}
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              required
            />
          ) : (
            <Input
              name="description"
              label={isAr ? "البيان / الوصف" : "Description"}
              placeholder={isAr ? "مثل: حملة فيسبوك أو شراء مواد حشو" : "e.g. Facebook campaign or composite materials"}
              required
            />
          )}

          {postError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {postError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t glass-divider/60">
            <Button variant="outline" size="sm" type="button" onClick={closeTxForm}>
              {dict.patientNew.cancelButton}
            </Button>
            <Button variant="primary" size="sm" type="submit" disabled={!categoryId || isSaving}>
              {editingTx
                ? dict.financials.saveTransaction
                : isAr
                  ? "ترحيل إلى الدفتر"
                  : "Post to Ledger"}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={payoutInvestor !== null}
        onClose={() => {
          if (isPayingOut) return;
          setPayoutInvestor(null);
          setPayoutError(null);
        }}
        title={dict.financials.investorsRecordPayout}
        description={
          payoutInvestor
            ? `${isAr ? payoutInvestor.nameAr || payoutInvestor.nameEn : payoutInvestor.nameEn} · ${dict.financials.investorsOwed}: ${payoutInvestor.owedEGP.toLocaleString()} ${currency}`
            : undefined
        }
      >
        <form
          className="space-y-4 text-xs"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!payoutInvestor) return;
            setPayoutError(null);
            const amount = parseInt(payoutAmount || "0", 10);
            if (!(amount > 0)) {
              setPayoutError(dict.financials.investorsPayoutError);
              return;
            }
            setIsPayingOut(true);
            try {
              const today = new Date().toISOString().slice(0, 10);
              const created = await postInvestorEvent({
                investorId: payoutInvestor.id,
                kind: "PAYOUT",
                amountEGP: amount,
                effectiveOn: today,
                note: isAr ? "صرف أرباح مستثمر" : "Investor profit payout",
              });
              if (!created) {
                setPayoutError(dict.financials.investorsPayoutError);
                return;
              }
              await loadData();
              setPayoutInvestor(null);
              setPayoutAmount("");
            } finally {
              setIsPayingOut(false);
            }
          }}
        >
          <Input
            label={dict.financials.investorsPayoutAmount}
            type="number"
            min={1}
            value={payoutAmount}
            onChange={(e) => setPayoutAmount(e.target.value)}
            required
          />
          {payoutError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {payoutError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-3 border-t glass-divider/60">
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={isPayingOut}
              onClick={() => {
                setPayoutInvestor(null);
                setPayoutError(null);
              }}
            >
              {dict.patientNew.cancelButton}
            </Button>
            <Button variant="primary" size="sm" type="submit" disabled={isPayingOut}>
              {dict.financials.investorsPayoutConfirm}
            </Button>
          </div>
        </form>
      </Modal>
    </AppShell>
  );
}
