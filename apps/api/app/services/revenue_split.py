"""Case revenue share: doctor / assistant / referrer / Dentist on Call.

Doctor & assistant share regimes (evaluated by payment collection date in Africa/Cairo):
- Before 2026-11-11: legacy fixed 35% doctor / 15% assistant.
- 2026-11-11 to 2026-12-10: progressive doctor tiers on monthly net (clinic month starts on the 11th)
  with 15% assistant:
    0 – 50,000 → 35%, 50,001 – 150,000 → 20%, 150,001 – 225,000 → 10%, above 225,000 → 5%.
- From 2026-12-11 onward: flat 20% doctor / 10% assistant for any number of cases or revenue.

Money counts in the clinic month it was *collected*. A balance paid on an older case
(e.g. 10,000 EGP settled weeks later) is its own payment line dated when it was paid, so it
uses the policy active on the payment date and never re-prices the month the case happened
in (whose doctor shares were already settled).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Hashable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.models.enums import TransactionStatus, TransactionType
from app.models.operations import CaseStream, FinancialTransaction
from app.models.patients import Patient, Visit

DOCTOR_SHARE_PERCENT = 35  # legacy fixed rate / first progressive band
ASSISTANT_SHARE_PERCENT = 15  # legacy rate before 2026-12-11
FLAT_DOCTOR_SHARE_PERCENT = 20  # flat rate from 2026-12-11 onward
FLAT_ASSISTANT_SHARE_PERCENT = 10  # flat rate from 2026-12-11 onward
MAX_REFERRAL_PERCENT = 100 - DOCTOR_SHARE_PERCENT - ASSISTANT_SHARE_PERCENT  # 50

# Progressive doctor commission (marginal brackets on monthly net basis EGP, 2026-11-11..2026-12-10).
DOCTOR_SHARE_BRACKETS: tuple[tuple[int | None, int], ...] = (
    (50_000, 35),
    (150_000, 20),
    (225_000, 10),
    (None, 5),
)

POLICY_START_DATE = date(2026, 11, 11)
FLAT_RATE_POLICY_DATE = date(2026, 12, 11)
CLINIC_TZ = ZoneInfo("Africa/Cairo")
# Operations / commission month starts on this day each calendar month.
CLINIC_MONTH_START_DAY = 11


def clinic_month_start(day: date) -> date:
    """First day (inclusive) of the Dentist on Call month containing `day`."""
    if day.day >= CLINIC_MONTH_START_DAY:
        return date(day.year, day.month, CLINIC_MONTH_START_DAY)
    if day.month == 1:
        return date(day.year - 1, 12, CLINIC_MONTH_START_DAY)
    return date(day.year, day.month - 1, CLINIC_MONTH_START_DAY)


def clinic_month_end_exclusive(start: date) -> date:
    """Day after the last day of the clinic month that begins on `start`."""
    if start.month == 12:
        return date(start.year + 1, 1, CLINIC_MONTH_START_DAY)
    return date(start.year, start.month + 1, CLINIC_MONTH_START_DAY)


def clinic_month_key(day: date) -> tuple[int, int]:
    """Stable (year, month) key for the clinic month — labeled by its start month."""
    start = clinic_month_start(day)
    return start.year, start.month


def clinic_today() -> date:
    return datetime.now(CLINIC_TZ).date()


@dataclass(frozen=True)
class VisitShareInput:
    """One collected-money line the doctor's progressive share is computed on.

    A line is normally a visit's payment(s). `occurred_at` is the moment the money was
    *collected*: a balance paid weeks later is its own line dated when it was paid, so it
    lands in the clinic month it was actually collected in (never in the visit's old month).
    """

    id: Hashable
    doctor_id: UUID
    occurred_at: datetime
    paid_egp: int
    case_cost_egp: int
    assistant_percent: int
    referral_percent: int
    visit_id: UUID | None = None
    doctor_percent_override: int | None = None


def clamp_referral_percent(value: int | None) -> int:
    if value is None:
        return 0
    return max(0, min(int(value), MAX_REFERRAL_PERCENT))


def resolve_referral_percent_for_stream(session: Session, source_stream_id: UUID | None) -> int:
    """Referral % for a visit source. None/missing stream => fully ours (0%)."""
    if not source_stream_id:
        return 0
    stream = session.get(CaseStream, source_stream_id)
    if stream is None or not stream.is_active:
        return 0
    return clamp_referral_percent(stream.referral_percent)


def resolve_referral_percent(session: Session, patient: Patient) -> int:
    """Patient-level acquisition stream (registration). Visit splits use visit source."""
    return resolve_referral_percent_for_stream(session, patient.source_stream_id)


def build_share_percents(
    referral_percent: int,
    doctor_percent: int = FLAT_DOCTOR_SHARE_PERCENT,
    assistant_percent: int = FLAT_ASSISTANT_SHARE_PERCENT,
) -> dict[str, int]:
    referral = clamp_referral_percent(referral_percent)
    doctor = max(0, min(100, int(doctor_percent)))
    assistant = max(0, min(100, int(assistant_percent)))
    # Keep assistant + referral intact; org absorbs doctor-rate changes.
    max_doctor = max(0, 100 - assistant - referral)
    doctor = min(doctor, max_doctor)
    return {
        "doctor": doctor,
        "assistant": assistant,
        "referral": referral,
        "org": 100 - doctor - assistant - referral,
    }


def split_basis_egp(paid_egp: int, case_cost_egp: int = 0) -> int:
    """Amount to split after deducting case costs (lab, materials, etc.)."""
    return max(0, max(0, int(paid_egp)) - max(0, int(case_cost_egp)))


def allocate_egp(amount_egp: int, percents: dict[str, int]) -> dict[str, int]:
    """Split integer EGP by percent; leftover goes to org (Dentist on Call)."""
    amount = max(0, int(amount_egp))
    doctor = amount * percents["doctor"] // 100
    assistant = amount * percents["assistant"] // 100
    referral = amount * percents["referral"] // 100
    org = amount - doctor - assistant - referral
    return {
        "doctor": doctor,
        "assistant": assistant,
        "referral": referral,
        "org": org,
    }


def allocate_with_doctor_egp(
    amount_egp: int,
    *,
    doctor_egp: int,
    assistant_percent: int,
    referral_percent: int,
) -> dict[str, int]:
    """Split basis with an exact doctor EGP (progressive); leftover to org."""
    amount = max(0, int(amount_egp))
    doctor = max(0, min(amount, int(doctor_egp)))
    assistant = amount * max(0, int(assistant_percent)) // 100
    referral = amount * max(0, int(referral_percent)) // 100
    used = doctor + assistant + referral
    if used > amount:
        # Should not happen with max doctor band 35% + assistant 15% + referral ≤ 50%.
        overflow = used - amount
        doctor = max(0, doctor - overflow)
        used = doctor + assistant + referral
        if used > amount:
            referral = max(0, referral - (used - amount))
            used = doctor + assistant + referral
            if used > amount:
                assistant = max(0, assistant - (used - amount))
    org = amount - doctor - assistant - referral
    return {
        "doctor": doctor,
        "assistant": assistant,
        "referral": referral,
        "org": org,
    }


def visit_local_date(occurred_at: datetime) -> date:
    dt = occurred_at if occurred_at.tzinfo is not None else occurred_at.replace(tzinfo=UTC)
    return dt.astimezone(CLINIC_TZ).date()


def progressive_doctor_egp(basis_egp: int, prior_net_egp: int) -> int:
    """Marginal doctor share for `basis` given prior monthly net already counted."""
    remaining = max(0, int(basis_egp))
    cursor = max(0, int(prior_net_egp))
    doctor = 0
    for cap, rate in DOCTOR_SHARE_BRACKETS:
        if remaining <= 0:
            break
        if cap is not None:
            if cursor >= cap:
                continue
            room = cap - cursor
        else:
            room = remaining
        take = min(remaining, room)
        doctor += take * rate // 100
        remaining -= take
        cursor += take
    return doctor


def doctor_band_percent_at(prior_net_egp: int) -> int:
    """Which marginal rate applies to the next pound of monthly net."""
    cursor = max(0, int(prior_net_egp))
    for cap, rate in DOCTOR_SHARE_BRACKETS:
        if cap is None or cursor < cap:
            return rate
    return DOCTOR_SHARE_BRACKETS[-1][1]


def effective_doctor_percent(doctor_egp: int, basis_egp: int, *, fallback: int = DOCTOR_SHARE_PERCENT) -> int:
    basis = max(0, int(basis_egp))
    if basis <= 0:
        return fallback
    return max(0, min(100, int(round(max(0, int(doctor_egp)) * 100 / basis))))


def compute_share_amounts_by_visit(
    visits: Sequence[VisitShareInput],
) -> dict[Hashable, dict[str, int]]:
    """Exact EGP shares per line, applying progressive doctor tiers per doctor-month."""
    grouped: dict[tuple[UUID, int, int], list[VisitShareInput]] = {}
    for visit in visits:
        local = visit_local_date(visit.occurred_at)
        year, month = clinic_month_key(local)
        key = (visit.doctor_id, year, month)
        grouped.setdefault(key, []).append(visit)

    out: dict[Hashable, dict[str, int]] = {}
    for rows in grouped.values():
        rows.sort(key=lambda v: (v.occurred_at, str(v.id)))
        progressive_prior = 0
        for visit in rows:
            basis = split_basis_egp(visit.paid_egp, visit.case_cost_egp)
            local = visit_local_date(visit.occurred_at)
            if visit.doctor_percent_override is not None:
                override = max(0, min(100, int(visit.doctor_percent_override)))
                doctor_egp = basis * override // 100
                band = override
                assistant_percent = visit.assistant_percent
            elif local >= FLAT_RATE_POLICY_DATE:
                doctor_egp = basis * FLAT_DOCTOR_SHARE_PERCENT // 100
                band = FLAT_DOCTOR_SHARE_PERCENT
                assistant_percent = FLAT_ASSISTANT_SHARE_PERCENT
            elif local < POLICY_START_DATE:
                doctor_egp = basis * DOCTOR_SHARE_PERCENT // 100
                band = DOCTOR_SHARE_PERCENT
                assistant_percent = visit.assistant_percent
            else:
                doctor_egp = progressive_doctor_egp(basis, progressive_prior)
                band = doctor_band_percent_at(progressive_prior)
                progressive_prior += basis
                assistant_percent = visit.assistant_percent
            amounts = allocate_with_doctor_egp(
                basis,
                doctor_egp=doctor_egp,
                assistant_percent=assistant_percent,
                referral_percent=visit.referral_percent,
            )
            doctor_percent = effective_doctor_percent(amounts["doctor"], basis, fallback=band)
            org_percent = max(
                0,
                100 - doctor_percent - assistant_percent - visit.referral_percent,
            )
            out[visit.id] = {
                **amounts,
                "basis": basis,
                "doctor_percent": doctor_percent,
                "assistant_percent": assistant_percent,
                "referral_percent": visit.referral_percent,
                "org_percent": org_percent,
            }
    return out


def visit_to_share_input(visit: Visit) -> VisitShareInput:
    return VisitShareInput(
        id=visit.id,
        doctor_id=visit.doctor_id,
        occurred_at=visit.occurred_at,
        paid_egp=(visit.paid_amount_minor or 0) // 100,
        case_cost_egp=(visit.case_cost_minor or 0) // 100,
        assistant_percent=visit.assistant_share_percent,
        referral_percent=visit.referral_share_percent,
        doctor_percent_override=visit.doctor_share_override_percent,
    )


def compute_share_amounts_for_orm_visits(visits: Sequence[Visit]) -> dict[Hashable, dict[str, int]]:
    """Legacy single-line-per-visit calc (whole paid amount dated at the visit). Prefer payment lines."""
    return compute_share_amounts_by_visit([visit_to_share_input(v) for v in visits])


# --------------------------------------------------------------------------------------
# Payment lines: money counts in the clinic month it was *collected*, not the visit's month.
# --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class PaymentEvent:
    paid_at: datetime
    amount_egp: int


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def payment_moment(tx: FinancialTransaction) -> datetime:
    """When a visit payment was collected: its `effective_on` day, at the time it was recorded."""
    eff = tx.effective_on
    created = tx.created_at
    if created is None:
        return datetime.combine(eff, time(12, 0), tzinfo=CLINIC_TZ)
    created = _aware(created)
    created_local = created.astimezone(CLINIC_TZ)
    if created_local.date() == eff:
        return created
    return datetime.combine(eff, created_local.time().replace(tzinfo=None), tzinfo=CLINIC_TZ)


def split_visit_into_payment_lines(
    *,
    visit_id: UUID,
    doctor_id: UUID,
    occurred_at: datetime,
    paid_egp: int,
    case_cost_egp: int,
    assistant_percent: int,
    referral_percent: int,
    payments: Sequence[PaymentEvent],
    doctor_percent_override: int | None = None,
) -> list[VisitShareInput]:
    """Turn a visit's collected money into dated lines (one per recorded payment).

    Each payment keeps its own collection moment, even inside the visit's own clinic month:
    a balance paid on 7 Dec ranks *after* cases already collected on 4 Dec, so it can never
    push those earlier cases into a lower doctor-share tier.

    * Payments are never dated before the visit itself.
    * Any paid amount not backed by a recorded payment (legacy data) counts at the visit date.
    * Payments beyond `paid_egp` (e.g. later reduced) are trimmed from the most recent first.
    * The visit's case cost is deducted from the earliest money first.
    """
    paid = max(0, int(paid_egp))
    if paid <= 0:
        return []
    visit_start = _aware(occurred_at)
    events = sorted(
        (
            PaymentEvent(max(_aware(p.paid_at), visit_start), int(p.amount_egp))
            for p in payments
            if int(p.amount_egp) > 0
        ),
        key=lambda e: e.paid_at,
    )
    total = sum(e.amount_egp for e in events)
    if total > paid:
        excess = total - paid
        kept: list[PaymentEvent] = []
        for ev in reversed(events):
            cut = min(excess, ev.amount_egp)
            excess -= cut
            if ev.amount_egp - cut > 0:
                kept.append(PaymentEvent(ev.paid_at, ev.amount_egp - cut))
        events = list(reversed(kept))
    elif total < paid:
        events.insert(0, PaymentEvent(visit_start, paid - total))

    remaining_cost = max(0, int(case_cost_egp))
    lines: list[VisitShareInput] = []
    for idx, (paid_at, amount) in enumerate((e.paid_at, e.amount_egp) for e in events):
        absorbed = min(remaining_cost, amount)
        remaining_cost -= absorbed
        lines.append(
            VisitShareInput(
                id=(visit_id, idx),
                visit_id=visit_id,
                doctor_id=doctor_id,
                occurred_at=paid_at,
                paid_egp=amount,
                case_cost_egp=absorbed,
                assistant_percent=assistant_percent,
                referral_percent=referral_percent,
                doctor_percent_override=doctor_percent_override,
            )
        )
    return lines


def build_payment_lines(session: Session, visits: Sequence[Visit]) -> list[VisitShareInput]:
    """Payment lines (dated by collection) for the given visits."""
    session.flush()  # sessions run with autoflush off; make pending payments visible to the query
    paid_visits = [v for v in visits if (v.paid_amount_minor or 0) > 0]
    if not paid_visits:
        return []
    events_by_visit: dict[UUID, list[PaymentEvent]] = defaultdict(list)
    txs = session.scalars(
        select(FinancialTransaction).where(
            FinancialTransaction.visit_id.in_([v.id for v in paid_visits]),
            FinancialTransaction.type == TransactionType.REVENUE,
            FinancialTransaction.status == TransactionStatus.POSTED,
        )
    ).all()
    for tx in txs:
        if tx.visit_id is None:
            continue
        events_by_visit[tx.visit_id].append(
            PaymentEvent(payment_moment(tx), (tx.amount_minor or 0) // 100)
        )
    lines: list[VisitShareInput] = []
    for visit in paid_visits:
        lines.extend(
            split_visit_into_payment_lines(
                visit_id=visit.id,
                doctor_id=visit.doctor_id,
                occurred_at=visit.occurred_at,
                paid_egp=(visit.paid_amount_minor or 0) // 100,
                case_cost_egp=(visit.case_cost_minor or 0) // 100,
                assistant_percent=visit.assistant_share_percent,
                referral_percent=visit.referral_share_percent,
                payments=events_by_visit.get(visit.id, []),
                doctor_percent_override=visit.doctor_share_override_percent,
            )
        )
    return lines


def load_doctor_month_lines(session: Session, doctor_id: UUID, around: datetime) -> list[VisitShareInput]:
    """Every payment line of this doctor collected inside the clinic month around `around`.

    Includes balance payments on visits from earlier months (they count here, where collected).
    """
    session.flush()
    start_at, end_at = month_bounds_utc(around)
    start_d = start_at.astimezone(CLINIC_TZ).date()
    end_d = end_at.astimezone(CLINIC_TZ).date()
    paid_in_month = (
        select(FinancialTransaction.visit_id)
        .where(
            FinancialTransaction.visit_id.is_not(None),
            FinancialTransaction.type == TransactionType.REVENUE,
            FinancialTransaction.status == TransactionStatus.POSTED,
            FinancialTransaction.effective_on >= start_d,
            FinancialTransaction.effective_on < end_d,
        )
    )
    visits = session.scalars(
        select(Visit).where(
            Visit.doctor_id == doctor_id,
            or_(
                and_(Visit.occurred_at >= start_at, Visit.occurred_at < end_at),
                Visit.id.in_(paid_in_month),
            ),
        )
    ).all()
    return [
        line
        for line in build_payment_lines(session, visits)
        if start_at <= _aware(line.occurred_at) < end_at
    ]


def compute_visit_line_shares(
    session: Session,
    visits: Sequence[Visit],
    *,
    complete_history: bool = False,
) -> dict[UUID, list[dict[str, Any]]]:
    """Per visit: its payment lines with shares computed in the right doctor-month context.

    `complete_history=True` means `visits` already holds every visit of the affected doctors
    (e.g. all-time totals), so no extra month loading is needed.
    """
    lines = build_payment_lines(session, visits)
    if not lines:
        return {}
    contexts: dict[tuple[UUID, int, int], dict[Hashable, dict[str, int]]] = {}
    if complete_history:
        everything = compute_share_amounts_by_visit(lines)
    out: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
    for line in lines:
        if complete_history:
            amounts = everything.get(line.id)
        else:
            year, month = clinic_month_key(visit_local_date(line.occurred_at))
            key = (line.doctor_id, year, month)
            if key not in contexts:
                contexts[key] = compute_share_amounts_by_visit(
                    load_doctor_month_lines(session, line.doctor_id, line.occurred_at)
                )
            amounts = contexts[key].get(line.id)
        if amounts is None:  # defensive: line missing from its own month context
            amounts = compute_share_amounts_by_visit([line])[line.id]
        assert line.visit_id is not None
        out[line.visit_id].append(
            {
                **amounts,
                "paid_at": _aware(line.occurred_at),
                "paid": line.paid_egp,
                "case_cost": line.case_cost_egp,
            }
        )
    return out


def aggregate_line_shares(parts: Sequence[dict[str, Any]]) -> dict[str, int]:
    """Sum a visit's payment lines into one share record (percents are effective rates)."""
    doctor = sum(int(p["doctor"]) for p in parts)
    assistant = sum(int(p["assistant"]) for p in parts)
    referral = sum(int(p["referral"]) for p in parts)
    org = sum(int(p["org"]) for p in parts)
    basis = sum(int(p["basis"]) for p in parts)
    first = parts[0]
    doctor_percent = effective_doctor_percent(doctor, basis, fallback=int(first["doctor_percent"]))
    assistant_percent = int(first["assistant_percent"])
    referral_percent = int(first["referral_percent"])
    return {
        "doctor": doctor,
        "assistant": assistant,
        "referral": referral,
        "org": org,
        "basis": basis,
        "doctor_percent": doctor_percent,
        "assistant_percent": assistant_percent,
        "referral_percent": referral_percent,
        "org_percent": max(0, 100 - doctor_percent - assistant_percent - referral_percent),
    }


def compute_share_amounts_with_month_context(
    session: Session,
    visits: Sequence[Visit],
    *,
    complete_history: bool = False,
) -> dict[UUID, dict[str, int]]:
    """Total shares per visit across all of its payment lines, each in its own collection month."""
    per_visit = compute_visit_line_shares(session, visits, complete_history=complete_history)
    return {visit_id: aggregate_line_shares(parts) for visit_id, parts in per_visit.items()}


def load_visits_collected_in_window(
    session: Session,
    *,
    organization_id: UUID,
    start_at: datetime,
    end_at: datetime,
    doctor_id: UUID | None = None,
    stream_id: UUID | None = None,
    statuses: Sequence[Any] | None = None,
) -> list[Visit]:
    """Visits that happened in the window OR received a payment recorded inside it."""
    start_d = start_at.astimezone(CLINIC_TZ).date()
    end_d = end_at.astimezone(CLINIC_TZ).date()
    paid_in_window = (
        select(FinancialTransaction.visit_id)
        .where(
            FinancialTransaction.organization_id == organization_id,
            FinancialTransaction.visit_id.is_not(None),
            FinancialTransaction.type == TransactionType.REVENUE,
            FinancialTransaction.status == TransactionStatus.POSTED,
            FinancialTransaction.effective_on >= start_d,
            FinancialTransaction.effective_on <= end_d,
        )
    )
    query = (
        select(Visit)
        .join(Patient, Patient.id == Visit.patient_id)
        .where(
            Visit.organization_id == organization_id,
            Patient.deleted_at.is_(None),
            or_(
                and_(Visit.occurred_at >= start_at, Visit.occurred_at <= end_at),
                Visit.id.in_(paid_in_window),
            ),
        )
    )
    if statuses:
        query = query.where(Visit.status.in_(list(statuses)))
    if doctor_id is not None:
        query = query.where(Visit.doctor_id == doctor_id)
    if stream_id is not None:
        query = query.where(Visit.source_stream_id == stream_id)
    return list(session.scalars(query.order_by(Visit.occurred_at.asc(), Visit.id.asc())).all())


def month_bounds_utc(around: datetime) -> tuple[datetime, datetime]:
    """Inclusive-start / exclusive-end UTC bounds for the clinic month (starts on the 11th)."""
    dt = around if around.tzinfo is not None else around.replace(tzinfo=UTC)
    local_day = dt.astimezone(CLINIC_TZ).date()
    start_d = clinic_month_start(local_day)
    end_d = clinic_month_end_exclusive(start_d)
    start_local = datetime.combine(start_d, time.min, tzinfo=CLINIC_TZ)
    end_local = datetime.combine(end_d, time.min, tzinfo=CLINIC_TZ)
    return start_local.astimezone(UTC), end_local.astimezone(UTC)


def load_doctor_month_visits(session: Session, doctor_id: UUID, around: datetime) -> list[Visit]:
    start_at, end_at = month_bounds_utc(around)
    return list(
        session.scalars(
            select(Visit)
            .where(
                Visit.doctor_id == doctor_id,
                Visit.occurred_at >= start_at,
                Visit.occurred_at < end_at,
            )
            .order_by(Visit.occurred_at.asc(), Visit.id.asc())
        ).all()
    )


def persist_doctor_month_shares(session: Session, doctor_id: UUID, around: datetime) -> None:
    """Rewrite doctor/org % snapshots for the visits of that doctor's clinic month (from the 11th).

    Shares are computed on money *collected* in that month, so a balance paid later never
    changes the snapshots (or amounts) of the earlier month the visit happened in.
    """
    session.flush()
    visits = load_doctor_month_visits(session, doctor_id, around)
    if not visits:
        return
    month_lines = load_doctor_month_lines(session, doctor_id, around)
    amounts = compute_share_amounts_by_visit(month_lines)
    parts_by_visit: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
    for line in month_lines:
        if line.visit_id is not None and line.id in amounts:
            parts_by_visit[line.visit_id].append(amounts[line.id])
    for visit in visits:
        parts = parts_by_visit.get(visit.id)
        if not parts:
            continue
        share = aggregate_line_shares(parts)
        visit.doctor_share_percent = share["doctor_percent"]
        visit.assistant_share_percent = share["assistant_percent"]
        visit.org_share_percent = share["org_percent"]


def visit_share_snapshot(session: Session, source_stream_id: UUID | None = None) -> dict[str, int]:
    """Initial share % snapshot (flat 20% doctor / 10% assistant from 2026-12-11)."""
    referral = resolve_referral_percent_for_stream(session, source_stream_id)
    if clinic_today() >= FLAT_RATE_POLICY_DATE:
        return build_share_percents(
            referral,
            doctor_percent=FLAT_DOCTOR_SHARE_PERCENT,
            assistant_percent=FLAT_ASSISTANT_SHARE_PERCENT,
        )
    return build_share_percents(
        referral,
        doctor_percent=DOCTOR_SHARE_PERCENT,
        assistant_percent=ASSISTANT_SHARE_PERCENT,
    )


def serialize_revenue_share(
    *,
    doctor_percent: int,
    assistant_percent: int,
    referral_percent: int,
    org_percent: int,
    paid_egp: int,
    case_cost_egp: int = 0,
    case_cost_note: str | None = None,
    doctor_egp: int | None = None,
    assistant_egp: int | None = None,
    referral_egp: int | None = None,
    org_egp: int | None = None,
    basis_egp: int | None = None,
) -> dict[str, Any]:
    paid = max(0, int(paid_egp))
    costs = max(0, int(case_cost_egp))
    basis = split_basis_egp(paid, costs) if basis_egp is None else max(0, int(basis_egp))
    if doctor_egp is None:
        amounts = allocate_egp(
            basis,
            {
                "doctor": doctor_percent,
                "assistant": assistant_percent,
                "referral": referral_percent,
                "org": org_percent,
            },
        )
    else:
        amounts = {
            "doctor": max(0, int(doctor_egp)),
            "assistant": max(0, int(assistant_egp or 0)),
            "referral": max(0, int(referral_egp or 0)),
            "org": max(0, int(org_egp or 0)),
        }
        if assistant_egp is None or referral_egp is None or org_egp is None:
            amounts = allocate_with_doctor_egp(
                basis,
                doctor_egp=doctor_egp,
                assistant_percent=assistant_percent,
                referral_percent=referral_percent,
            )
    return {
        "doctorPercent": doctor_percent,
        "assistantPercent": assistant_percent,
        "referralPercent": referral_percent,
        "orgPercent": org_percent,
        "paidEGP": paid,
        "caseCostEGP": costs,
        "caseCostNote": case_cost_note,
        "basisEGP": basis,
        "doctorEGP": amounts["doctor"],
        "assistantEGP": amounts["assistant"],
        "referralEGP": amounts["referral"],
        "orgEGP": amounts["org"],
    }


def serialize_visit_revenue_share(session: Session, visit: Visit) -> dict[str, Any]:
    """Revenue share for one visit: each payment counted in the clinic month it was collected."""
    amounts = compute_share_amounts_with_month_context(session, [visit])
    share = amounts.get(visit.id)
    if share is None:
        return serialize_revenue_share(
            doctor_percent=visit.doctor_share_percent,
            assistant_percent=visit.assistant_share_percent,
            referral_percent=visit.referral_share_percent,
            org_percent=visit.org_share_percent,
            paid_egp=(visit.paid_amount_minor or 0) // 100,
            case_cost_egp=(visit.case_cost_minor or 0) // 100,
            case_cost_note=visit.case_cost_note,
        )
    return serialize_revenue_share(
        doctor_percent=share["doctor_percent"],
        assistant_percent=share["assistant_percent"],
        referral_percent=share["referral_percent"],
        org_percent=share["org_percent"],
        paid_egp=(visit.paid_amount_minor or 0) // 100,
        case_cost_egp=(visit.case_cost_minor or 0) // 100,
        case_cost_note=visit.case_cost_note,
        doctor_egp=share["doctor"],
        assistant_egp=share["assistant"],
        referral_egp=share["referral"],
        org_egp=share["org"],
        basis_egp=share["basis"],
    )


def backfill_progressive_doctor_shares(session: Session) -> int:
    """Recalc snapshots for every doctor clinic-month that has visits on/after the policy date."""
    start_at = datetime.combine(POLICY_START_DATE, time.min, tzinfo=CLINIC_TZ).astimezone(UTC)
    visits = session.scalars(
        select(Visit).where(Visit.occurred_at >= start_at).order_by(Visit.occurred_at.asc(), Visit.id.asc())
    ).all()
    seen: set[tuple[UUID, int, int]] = set()
    for visit in visits:
        local = visit_local_date(visit.occurred_at)
        year, month = clinic_month_key(local)
        key = (visit.doctor_id, year, month)
        if key in seen:
            continue
        seen.add(key)
        persist_doctor_month_shares(session, visit.doctor_id, visit.occurred_at)
    return len(seen)
