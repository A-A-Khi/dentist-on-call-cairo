"""Time-weighted investor profit: pool of net clinic profit split by capital-days."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.enums import InvestorEventKind
from app.models.identity import Organization
from app.models.operations import Investor, InvestorEvent
from app.services.revenue_split import clinic_today

# Combined investor claim on cumulative net clinic profit.
INVESTOR_POOL_PERCENT = 15

# Seeded season-2026 partners (capital is not operating revenue).
DEFAULT_INVESTOR_SEEDS: tuple[dict[str, Any], ...] = (
    {
        "key": "marwan",
        "name_en": "Marwan Elbakry",
        "name_ar": "مروان البكري",
        "contributions": (
            (date(2026, 9, 9), 30_000),
            (date(2026, 10, 5), 20_000),
        ),
    },
    {
        "key": "moaz",
        "name_en": "Moaz",
        "name_ar": "معاذ",
        "contributions": ((date(2026, 10, 27), 50_000),),
    },
)


@dataclass(frozen=True)
class InvestorEventInput:
    investor_id: UUID
    kind: InvestorEventKind
    amount_egp: int
    effective_on: date


@dataclass(frozen=True)
class InvestorAllocation:
    investor_id: UUID
    key: str
    name_en: str
    name_ar: str | None
    capital_egp: int
    capital_days: int
    weight_bps: int  # basis points of total capital-days (0–10000)
    earned_egp: int
    paid_egp: int
    owed_egp: int


def inclusive_days(start: date, end: date) -> int:
    """Calendar days with capital outstanding from start through end inclusive."""
    if end < start:
        return 0
    return (end - start).days + 1


def capital_days_for_events(
    events: Sequence[InvestorEventInput],
    *,
    as_of: date,
) -> tuple[int, int]:
    """Return (capital outstanding EGP, capital-days) as of `as_of`."""
    capital_events = sorted(
        (
            e
            for e in events
            if e.kind in (InvestorEventKind.CONTRIBUTION, InvestorEventKind.WITHDRAWAL)
            and e.effective_on <= as_of
        ),
        key=lambda e: (e.effective_on, 0 if e.kind == InvestorEventKind.CONTRIBUTION else 1),
    )
    if not capital_events:
        return 0, 0

    balance = 0
    capital_days = 0
    cursor = capital_events[0].effective_on

    for event in capital_events:
        if event.effective_on > cursor:
            gap = (event.effective_on - cursor).days
            if balance > 0 and gap > 0:
                capital_days += balance * gap
            cursor = event.effective_on
        if event.kind == InvestorEventKind.CONTRIBUTION:
            balance += max(0, event.amount_egp)
        else:
            balance = max(0, balance - max(0, event.amount_egp))

    if balance > 0:
        capital_days += balance * inclusive_days(cursor, as_of)

    return balance, capital_days


def allocate_investor_pool(
    *,
    net_clinic_profit_egp: int,
    investors: Sequence[tuple[Investor, Sequence[InvestorEventInput]]],
    as_of: date | None = None,
    pool_percent: int = INVESTOR_POOL_PERCENT,
) -> dict[str, Any]:
    """Split max(0, net) * pool% by capital-days; remainder by largest fractional parts."""
    as_of = as_of or clinic_today()
    pool = max(0, int(net_clinic_profit_egp)) * max(0, int(pool_percent)) // 100

    rows: list[dict[str, Any]] = []
    for investor, events in investors:
        capital_egp, capital_days = capital_days_for_events(events, as_of=as_of)
        paid_egp = sum(
            max(0, e.amount_egp)
            for e in events
            if e.kind == InvestorEventKind.PAYOUT and e.effective_on <= as_of
        )
        rows.append(
            {
                "investor": investor,
                "capital_egp": capital_egp,
                "capital_days": capital_days,
                "paid_egp": paid_egp,
            }
        )

    total_cd = sum(r["capital_days"] for r in rows)
    if pool <= 0 or total_cd <= 0:
        allocations: list[InvestorAllocation] = []
        for r in rows:
            inv: Investor = r["investor"]
            allocations.append(
                InvestorAllocation(
                    investor_id=inv.id,
                    key=inv.key,
                    name_en=inv.name_en,
                    name_ar=inv.name_ar,
                    capital_egp=r["capital_egp"],
                    capital_days=r["capital_days"],
                    weight_bps=0,
                    earned_egp=0,
                    paid_egp=r["paid_egp"],
                    owed_egp=max(0, 0 - r["paid_egp"]),
                )
            )
        return _payload(as_of=as_of, pool_percent=pool_percent, pool_egp=pool, allocations=allocations)

    # Exact integer split with largest-remainder.
    prelim: list[tuple[int, int, int]] = []  # (idx, floor, remainder_x_total)
    assigned = 0
    for idx, r in enumerate(rows):
        raw = pool * r["capital_days"]
        floor = raw // total_cd
        rem = raw % total_cd
        prelim.append((idx, floor, rem))
        assigned += floor
    leftover = pool - assigned
    prelim.sort(key=lambda t: (-t[2], t[0]))
    bonus = {idx: 0 for idx, _, _ in prelim}
    for i in range(leftover):
        bonus[prelim[i][0]] += 1

    allocations = []
    for idx, r in enumerate(rows):
        inv = r["investor"]
        earned = next(f for i, f, _ in prelim if i == idx) + bonus[idx]
        weight_bps = (r["capital_days"] * 10_000) // total_cd
        owed = max(0, earned - r["paid_egp"])
        allocations.append(
            InvestorAllocation(
                investor_id=inv.id,
                key=inv.key,
                name_en=inv.name_en,
                name_ar=inv.name_ar,
                capital_egp=r["capital_egp"],
                capital_days=r["capital_days"],
                weight_bps=weight_bps,
                earned_egp=earned,
                paid_egp=r["paid_egp"],
                owed_egp=owed,
            )
        )

    return _payload(as_of=as_of, pool_percent=pool_percent, pool_egp=pool, allocations=allocations)


def _payload(
    *,
    as_of: date,
    pool_percent: int,
    pool_egp: int,
    allocations: Sequence[InvestorAllocation],
) -> dict[str, Any]:
    return {
        "asOf": as_of.isoformat(),
        "poolPercent": pool_percent,
        "poolEGP": pool_egp,
        "method": "capital_days",
        "investors": [
            {
                "id": str(a.investor_id),
                "key": a.key,
                "nameEn": a.name_en,
                "nameAr": a.name_ar,
                "capitalEGP": a.capital_egp,
                "capitalDays": a.capital_days,
                "weightPercent": round(a.weight_bps / 100, 2),
                "earnedEGP": a.earned_egp,
                "paidEGP": a.paid_egp,
                "owedEGP": a.owed_egp,
            }
            for a in allocations
        ],
        "totalOwedEGP": sum(a.owed_egp for a in allocations),
        "totalEarnedEGP": sum(a.earned_egp for a in allocations),
        "totalPaidEGP": sum(a.paid_egp for a in allocations),
    }


def load_investor_event_inputs(session: Session, organization_id: UUID) -> list[tuple[Investor, list[InvestorEventInput]]]:
    investors = session.scalars(
        select(Investor)
        .where(Investor.organization_id == organization_id, Investor.is_active.is_(True))
        .order_by(Investor.name_en)
    ).all()
    if not investors:
        return []

    events = session.scalars(
        select(InvestorEvent)
        .where(InvestorEvent.organization_id == organization_id)
        .order_by(InvestorEvent.effective_on, InvestorEvent.created_at)
    ).all()
    by_investor: dict[UUID, list[InvestorEventInput]] = {inv.id: [] for inv in investors}
    for event in events:
        if event.investor_id not in by_investor:
            continue
        by_investor[event.investor_id].append(
            InvestorEventInput(
                investor_id=event.investor_id,
                kind=event.kind,
                amount_egp=int(event.amount_minor) // 100,
                effective_on=event.effective_on,
            )
        )
    return [(inv, by_investor[inv.id]) for inv in investors]


def compute_investor_profit_payload(
    session: Session,
    *,
    organization_id: UUID,
    net_clinic_profit_egp: int,
    as_of: date | None = None,
) -> dict[str, Any]:
    rows = load_investor_event_inputs(session, organization_id)
    return allocate_investor_pool(
        net_clinic_profit_egp=net_clinic_profit_egp,
        investors=rows,
        as_of=as_of,
    )


def ensure_default_investors(session: Session, organization_id: UUID) -> int:
    """Idempotently seed Marwan/Moaz capital events. Returns number of rows created."""
    created = 0
    for seed in DEFAULT_INVESTOR_SEEDS:
        investor = session.scalar(
            select(Investor).where(
                Investor.organization_id == organization_id,
                Investor.key == seed["key"],
            )
        )
        if investor is None:
            investor = Investor(
                id=uuid4(),
                organization_id=organization_id,
                key=seed["key"],
                name_en=seed["name_en"],
                name_ar=seed["name_ar"],
                is_active=True,
            )
            session.add(investor)
            session.flush()
            created += 1

        for effective_on, amount_egp in seed["contributions"]:
            exists = session.scalar(
                select(InvestorEvent).where(
                    InvestorEvent.organization_id == organization_id,
                    InvestorEvent.investor_id == investor.id,
                    InvestorEvent.kind == InvestorEventKind.CONTRIBUTION,
                    InvestorEvent.effective_on == effective_on,
                    InvestorEvent.amount_minor == amount_egp * 100,
                )
            )
            if exists is not None:
                continue
            session.add(
                InvestorEvent(
                    id=uuid4(),
                    organization_id=organization_id,
                    investor_id=investor.id,
                    kind=InvestorEventKind.CONTRIBUTION,
                    amount_minor=amount_egp * 100,
                    currency_code="EGP",
                    effective_on=effective_on,
                    note="Season 2026 capital contribution",
                )
            )
            created += 1
    return created


def ensure_default_investors_for_all_orgs(session: Session) -> int:
    orgs = session.scalars(select(Organization)).all()
    total = 0
    for org in orgs:
        total += ensure_default_investors(session, org.id)
    return total
