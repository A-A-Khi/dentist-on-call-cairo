"""Progressive doctor share brackets."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import uuid4
from zoneinfo import ZoneInfo

from app.services.revenue_split import (
    CLINIC_TZ,
    DOCTOR_SHARE_PERCENT,
    PaymentEvent,
    VisitShareInput,
    clinic_month_key,
    clinic_month_start,
    compute_share_amounts_by_visit,
    month_bounds_utc,
    progressive_doctor_egp,
    split_basis_egp,
    split_visit_into_payment_lines,
)


def test_split_basis_deducts_case_costs() -> None:
    assert split_basis_egp(10_000, 2_500) == 7_500
    assert split_basis_egp(1_000, 2_000) == 0


def test_progressive_first_band() -> None:
    assert progressive_doctor_egp(40_000, 0) == 14_000  # 35%


def test_progressive_spans_brackets() -> None:
    # prior 45k, basis 10k → 5k@35% + 5k@20% = 1_750 + 1_000
    assert progressive_doctor_egp(10_000, 45_000) == 2_750


def test_progressive_top_band() -> None:
    assert progressive_doctor_egp(10_000, 225_000) == 500  # 5%


def test_monthly_sequence_applies_tiers() -> None:
    doctor_id = uuid4()
    day = datetime(2026, 11, 12, 10, 0, tzinfo=UTC)
    visits = [
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=day,
            paid_egp=50_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=0,
        ),
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=datetime(2026, 11, 13, 10, 0, tzinfo=UTC),
            paid_egp=100_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=0,
        ),
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=datetime(2026, 11, 14, 10, 0, tzinfo=UTC),
            paid_egp=75_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=0,
        ),
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=datetime(2026, 11, 15, 10, 0, tzinfo=UTC),
            paid_egp=20_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=0,
        ),
    ]
    amounts = compute_share_amounts_by_visit(visits)
    assert amounts[visits[0].id]["doctor"] == 17_500  # 35% of 50k (0–50k)
    assert amounts[visits[1].id]["doctor"] == 20_000  # 20% of next 100k (50k–150k)
    assert amounts[visits[2].id]["doctor"] == 7_500  # 10% of next 75k (150k–225k)
    assert amounts[visits[3].id]["doctor"] == 1_000  # 5% above 225k


def test_pre_policy_stays_fixed_35() -> None:
    doctor_id = uuid4()
    visit = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 10, 10, 0, tzinfo=UTC),
        paid_egp=80_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    amounts = compute_share_amounts_by_visit([visit])
    assert amounts[visit.id]["doctor"] == 80_000 * DOCTOR_SHARE_PERCENT // 100


def test_case_cost_reduces_basis_before_tiers() -> None:
    doctor_id = uuid4()
    visit = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 12, 10, 0, tzinfo=UTC),
        paid_egp=60_000,
        case_cost_egp=10_000,
        assistant_percent=15,
        referral_percent=0,
    )
    amounts = compute_share_amounts_by_visit([visit])
    # Net 50k @ 35%
    assert amounts[visit.id]["basis"] == 50_000
    assert amounts[visit.id]["doctor"] == 17_500


def test_clinic_month_starts_on_the_11th() -> None:
    assert clinic_month_start(date(2026, 12, 3)) == date(2026, 11, 11)
    assert clinic_month_start(date(2026, 11, 11)) == date(2026, 11, 11)
    assert clinic_month_start(date(2026, 11, 10)) == date(2026, 10, 11)
    assert clinic_month_key(date(2026, 12, 3)) == (2026, 11)
    assert clinic_month_key(date(2026, 12, 11)) == (2026, 12)


def test_clinic_month_bounds_span_11th_to_10th() -> None:
    around = datetime(2026, 12, 3, 15, 0, tzinfo=CLINIC_TZ)
    start, end = month_bounds_utc(around)
    assert start.astimezone(CLINIC_TZ).date() == date(2026, 11, 11)
    assert end.astimezone(CLINIC_TZ).date() == date(2026, 12, 11)


def test_tiers_accumulate_across_calendar_month_boundary() -> None:
    """Nov 20 and Dec 5 are the same clinic month (11 Nov → 10 Dec)."""
    doctor_id = uuid4()
    cairo = ZoneInfo("Africa/Cairo")
    first = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 20, 12, 0, tzinfo=cairo),
        paid_egp=50_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    second = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 12, 5, 12, 0, tzinfo=cairo),
        paid_egp=50_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    amounts = compute_share_amounts_by_visit([first, second])
    assert amounts[first.id]["doctor"] == 17_500  # 35% of first 50k
    assert amounts[second.id]["doctor"] == 10_000  # 20% of next 50k in same clinic month


def _line_amounts(lines):
    return compute_share_amounts_by_visit(lines)


def test_balance_paid_later_counts_in_payment_month_not_visit_month() -> None:
    """Amr's 10k balance (case in Oct) must not re-price the doctor's earlier months."""
    cairo = ZoneInfo("Africa/Cairo")
    doctor_id = uuid4()
    amr_visit = uuid4()
    amr_lines = split_visit_into_payment_lines(
        visit_id=amr_visit,
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 12, 12, 0, tzinfo=cairo),  # Nov clinic month
        paid_egp=15_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
        payments=[
            PaymentEvent(datetime(2026, 11, 12, 12, 0, tzinfo=cairo), 5_000),
            PaymentEvent(datetime(2026, 12, 15, 12, 0, tzinfo=cairo), 10_000),  # next clinic month
        ],
    )
    assert [(ln.paid_egp, ln.occurred_at.date()) for ln in amr_lines] == [
        (5_000, date(2026, 11, 12)),
        (10_000, date(2026, 12, 15)),
    ]

    other_nov = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 20, 12, 0, tzinfo=cairo),
        paid_egp=60_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    # Nov month alone (what the doctor was already paid on).
    before = _line_amounts([amr_lines[0], other_nov])
    # Same Nov month after the balance is recorded in Dec: Nov lines are unchanged.
    after = _line_amounts([amr_lines[0], other_nov, amr_lines[1]])
    assert after[other_nov.id] == before[other_nov.id]
    assert after[amr_lines[0].id] == before[amr_lines[0].id]
    # The 10k balance collected on 15 Dec uses the flat 20% doctor / 10% assistant rule.
    assert after[amr_lines[1].id]["doctor"] == 2_000
    assert after[amr_lines[1].id]["assistant"] == 1_000


def test_flat_rate_from_2026_12_11_onward() -> None:
    """From 2026-12-11 onward, doctor takes flat 20% and assistant takes 10% regardless of volume."""
    cairo = ZoneInfo("Africa/Cairo")
    doctor_id = uuid4()
    visits = [
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=datetime(2026, 12, 11, 10, 0, tzinfo=cairo),
            paid_egp=100_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=0,
        ),
        VisitShareInput(
            id=uuid4(),
            doctor_id=doctor_id,
            occurred_at=datetime(2026, 12, 15, 10, 0, tzinfo=cairo),
            paid_egp=200_000,
            case_cost_egp=0,
            assistant_percent=15,
            referral_percent=10,
        ),
    ]
    amounts = compute_share_amounts_by_visit(visits)
    assert amounts[visits[0].id]["doctor"] == 20_000
    assert amounts[visits[0].id]["assistant"] == 10_000
    assert amounts[visits[0].id]["doctor_percent"] == 20
    assert amounts[visits[0].id]["assistant_percent"] == 10
    assert amounts[visits[0].id]["org_percent"] == 70
    assert amounts[visits[1].id]["doctor"] == 40_000
    assert amounts[visits[1].id]["assistant"] == 20_000
    assert amounts[visits[1].id]["referral"] == 20_000
    assert amounts[visits[1].id]["org"] == 120_000


def test_balance_paid_later_in_same_month_ranks_after_cases_already_collected() -> None:
    """Amr's balance recorded 7 Dec must not push the 4 Dec case into a lower tier."""
    cairo = ZoneInfo("Africa/Cairo")
    doctor_id = uuid4()
    big = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 15, 12, 0, tzinfo=cairo),
        paid_egp=90_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    amr_lines = split_visit_into_payment_lines(
        visit_id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 11, 30, 12, 0, tzinfo=cairo),
        paid_egp=26_500,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
        payments=[
            PaymentEvent(datetime(2026, 11, 30, 12, 0, tzinfo=cairo), 16_500),
            PaymentEvent(datetime(2026, 12, 7, 12, 0, tzinfo=cairo), 10_000),  # same clinic month
        ],
    )
    assert [ln.paid_egp for ln in amr_lines] == [16_500, 10_000]
    nafeen = VisitShareInput(
        id=uuid4(),
        doctor_id=doctor_id,
        occurred_at=datetime(2026, 12, 4, 12, 0, tzinfo=cairo),
        paid_egp=1_000,
        case_cost_egp=0,
        assistant_percent=15,
        referral_percent=0,
    )
    before = compute_share_amounts_by_visit([big, amr_lines[0], nafeen])
    after = compute_share_amounts_by_visit([big, amr_lines[0], nafeen, amr_lines[1]])
    assert after[nafeen.id] == before[nafeen.id]
    assert after[big.id] == before[big.id]


def test_unrecorded_paid_amount_falls_back_to_visit_date_and_cost_hits_earliest_money() -> None:
    cairo = ZoneInfo("Africa/Cairo")
    lines = split_visit_into_payment_lines(
        visit_id=uuid4(),
        doctor_id=uuid4(),
        occurred_at=datetime(2026, 11, 12, 12, 0, tzinfo=cairo),
        paid_egp=15_000,
        case_cost_egp=6_000,
        assistant_percent=15,
        referral_percent=0,
        payments=[PaymentEvent(datetime(2026, 12, 20, 12, 0, tzinfo=cairo), 10_000)],
    )
    # 5k with no recorded payment sits at the visit date; the 10k is dated when collected.
    assert [(ln.paid_egp, ln.case_cost_egp) for ln in lines] == [(5_000, 5_000), (10_000, 1_000)]
    assert lines[0].occurred_at.date() == date(2026, 11, 12)
    assert lines[1].occurred_at.date() == date(2026, 12, 20)

