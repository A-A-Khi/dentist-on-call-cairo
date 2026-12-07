"""A balance collected later must count in the month it was paid, not the case's old month."""

from __future__ import annotations

from datetime import date, datetime
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.enums import TransactionStatus, TransactionType, VisitStatus
from app.models.identity import DoctorProfile, Organization, User
from app.models.operations import FinancialCategory, FinancialTransaction
from app.models.patients import Patient, Visit
from app.services.revenue_split import (
    compute_share_amounts_with_month_context,
    compute_visit_line_shares,
    load_visits_collected_in_window,
    persist_doctor_month_shares,
)

CAIRO = ZoneInfo("Africa/Cairo")


def _visit(
    session: Session,
    org: Organization,
    doctor: DoctorProfile,
    patient: Patient,
    *,
    when: datetime,
    total: int,
    paid: int,
) -> Visit:
    visit = Visit(
        id=uuid4(),
        organization_id=org.id,
        patient_id=patient.id,
        doctor_id=doctor.id,
        occurred_at=when,
        status=VisitStatus.COMPLETED,
        total_cost_minor=total * 100,
        paid_amount_minor=paid * 100,
        case_cost_minor=0,
        doctor_share_percent=35,
        assistant_share_percent=15,
        referral_share_percent=0,
        org_share_percent=50,
    )
    session.add(visit)
    session.flush()
    return visit


def _pay(
    session: Session,
    org: Organization,
    admin: User,
    category: FinancialCategory,
    visit: Visit,
    amount: int,
    on: date,
) -> None:
    session.add(
        FinancialTransaction(
            id=uuid4(),
            organization_id=org.id,
            type=TransactionType.REVENUE,
            category_id=category.id,
            amount_minor=amount * 100,
            currency_code="EGP",
            visit_id=visit.id,
            doctor_id=visit.doctor_id,
            effective_on=on,
            status=TransactionStatus.POSTED,
            created_by_user_id=admin.id,
        )
    )
    session.flush()


def test_late_balance_does_not_reprice_earlier_month(
    db_session: Session,
    seeded_org: Organization,
    seeded_admin: User,
    seeded_doctor: tuple[User, DoctorProfile],
) -> None:
    _, doctor = seeded_doctor
    category = FinancialCategory(
        id=uuid4(),
        organization_id=seeded_org.id,
        transaction_type=TransactionType.REVENUE,
        name_en="Clinical Services",
        is_active=True,
    )
    patient = Patient(
        id=uuid4(),
        organization_id=seeded_org.id,
        patient_number=1,
        patient_code="DOC-000001",
        full_name="Amr",
    )
    db_session.add_all([category, patient])
    db_session.flush()

    # Amr: case on 12 Nov (clinic month 11 Nov → 10 Dec), 5k paid up front, 10k left.
    amr = _visit(
        db_session, seeded_org, doctor, patient,
        when=datetime(2026, 11, 12, 12, 0, tzinfo=CAIRO), total=15_000, paid=5_000,
    )
    _pay(db_session, seeded_org, seeded_admin, category, amr, 5_000, date(2026, 11, 12))
    # A later case in the same month that the doctor was already paid on.
    other = _visit(
        db_session, seeded_org, doctor, patient,
        when=datetime(2026, 11, 20, 12, 0, tzinfo=CAIRO), total=60_000, paid=60_000,
    )
    _pay(db_session, seeded_org, seeded_admin, category, other, 60_000, date(2026, 11, 20))

    before = compute_share_amounts_with_month_context(db_session, [amr, other])
    other_doctor_before = before[other.id]["doctor"]
    assert before[amr.id]["doctor"] == 1_750  # 5k @ 35%
    assert other_doctor_before == 18_750  # 45k @ 35% + 15k @ 20%

    # Amr settles the remaining 10k on 15 Dec (next clinic month, 11 Dec → 10 Jan).
    amr.paid_amount_minor = 15_000 * 100
    _pay(db_session, seeded_org, seeded_admin, category, amr, 10_000, date(2026, 12, 15))
    persist_doctor_month_shares(db_session, doctor.id, datetime(2026, 12, 15, 12, 0, tzinfo=CAIRO))

    after = compute_share_amounts_with_month_context(db_session, [amr, other])
    # The earlier case the doctor was already paid on is untouched.
    assert after[other.id] == before[other.id]
    # Amr's balance is its own December line, tiered from zero (35%).
    assert after[amr.id]["doctor"] == 1_750 + 3_500
    assert after[amr.id]["basis"] == 15_000

    parts = compute_visit_line_shares(db_session, [amr])[amr.id]
    assert [(p["paid"], p["paid_at"].astimezone(CAIRO).date()) for p in parts] == [
        (5_000, date(2026, 11, 12)),
        (10_000, date(2026, 12, 15)),
    ]

    # The December report window sees only the balance, even though the case is from November.
    dec_start = datetime(2026, 12, 11, 0, 0, tzinfo=CAIRO)
    dec_end = datetime(2026, 12, 31, 23, 59, tzinfo=CAIRO)
    collected = load_visits_collected_in_window(
        db_session, organization_id=seeded_org.id, start_at=dec_start, end_at=dec_end
    )
    assert [v.id for v in collected] == [amr.id]
