from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth.dependencies import CurrentUser, DatabaseSession, require_csrf, require_roles
from app.models.audit import AuditLog
from app.models.enums import InvestorEventKind, TransactionStatus, TransactionType, UserRole
from app.models.identity import DoctorProfile, User
from app.models.operations import FinancialCategory, FinancialTransaction, Investor, InvestorEvent
from app.models.patients import Patient, Visit
from app.services.investor_profit import (
    compute_investor_profit_payload,
    ensure_default_investors,
)
from app.services.revenue_split import (
    build_payment_lines,
    clinic_month_end_exclusive,
    clinic_month_start,
    clinic_today,
    compute_share_amounts_by_visit,
    split_basis_egp,
    visit_local_date,
)

router = APIRouter(prefix="/financials", tags=["financials"])


class CategoryCreateRequest(BaseModel):
    transaction_type: str = Field(..., description="REVENUE or EXPENSE")
    name_en: str = Field(..., min_length=2, max_length=160)
    name_ar: str | None = Field(None, max_length=160)


class CategoryUpdateRequest(BaseModel):
    name_en: str | None = Field(None, min_length=2, max_length=160)
    name_ar: str | None = Field(None, max_length=160)
    is_active: bool | None = None


class TransactionCreateRequest(BaseModel):
    type: str = "REVENUE"  # REVENUE or EXPENSE
    category_id: UUID | None = None
    category_name: str | None = None
    amount_egp: int = Field(..., gt=0)
    description: str | None = None
    patient_id_or_code: str | None = None
    effective_on: date | None = None


class TransactionUpdateRequest(BaseModel):
    type: str | None = None  # REVENUE or EXPENSE
    category_id: UUID | None = None
    category_name: str | None = None
    amount_egp: int | None = Field(None, gt=0)
    description: str | None = None
    effective_on: date | None = None


class InvestorEventCreateRequest(BaseModel):
    investor_id: UUID
    kind: str = Field(..., description="CONTRIBUTION, WITHDRAWAL, or PAYOUT")
    amount_egp: int = Field(..., gt=0)
    effective_on: date
    note: str | None = Field(None, max_length=500)


def _parse_investor_event_kind(raw: str) -> InvestorEventKind:
    normalized = raw.strip().upper()
    try:
        return InvestorEventKind(normalized)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="kind must be CONTRIBUTION, WITHDRAWAL, or PAYOUT.",
        ) from exc


def _investor_payload(investor: Investor) -> dict[str, Any]:
    return {
        "id": str(investor.id),
        "key": investor.key,
        "nameEn": investor.name_en,
        "nameAr": investor.name_ar,
        "isActive": investor.is_active,
    }


def _investor_event_payload(event: InvestorEvent) -> dict[str, Any]:
    return {
        "id": str(event.id),
        "investorId": str(event.investor_id),
        "kind": event.kind.value,
        "amountEGP": event.amount_minor // 100,
        "effectiveOn": event.effective_on.isoformat(),
        "note": event.note,
    }


def _parse_tx_type(raw: str) -> TransactionType:
    normalized = raw.strip().upper()
    if normalized == "REVENUE":
        return TransactionType.REVENUE
    if normalized == "EXPENSE":
        return TransactionType.EXPENSE
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="type must be REVENUE or EXPENSE.")


def _category_payload(category: FinancialCategory) -> dict[str, Any]:
    return {
        "id": str(category.id),
        "transactionType": category.transaction_type.value,
        "nameEn": category.name_en,
        "nameAr": category.name_ar,
        "isActive": category.is_active,
    }


def _resolve_category(
    *,
    session: DatabaseSession,
    organization_id: UUID,
    tx_type: TransactionType,
    category_id: UUID | None,
    category_name: str | None,
) -> FinancialCategory:
    if category_id is not None:
        category = session.get(FinancialCategory, category_id)
        if (
            category is None
            or category.organization_id != organization_id
            or category.transaction_type != tx_type
            or not category.is_active
        ):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid financial category.")
        return category

    if category_name:
        name = category_name.strip()
        category = session.scalar(
            select(FinancialCategory).where(
                FinancialCategory.organization_id == organization_id,
                FinancialCategory.transaction_type == tx_type,
                FinancialCategory.name_en == name,
                FinancialCategory.is_active.is_(True),
            )
        )
        if category:
            return category
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Category '{name}' not found for {tx_type.value}. Add it in Settings first.",
        )

    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="category_id or category_name is required.")


@router.get("/categories", dependencies=[Depends(require_roles(UserRole.ADMIN))])
def list_categories(
    current_user: CurrentUser,
    session: DatabaseSession,
    transaction_type: str | None = Query(None, alias="type"),
    include_inactive: bool = Query(False),
) -> list[dict[str, Any]]:
    query = select(FinancialCategory).where(FinancialCategory.organization_id == current_user.organization_id)
    if transaction_type:
        tx_type = _parse_tx_type(transaction_type)
        query = query.where(FinancialCategory.transaction_type == tx_type)
    if not include_inactive:
        query = query.where(FinancialCategory.is_active.is_(True))
    query = query.order_by(FinancialCategory.transaction_type.asc(), FinancialCategory.name_en.asc())
    return [_category_payload(c) for c in session.scalars(query).all()]


@router.post(
    "/categories",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
    status_code=status.HTTP_201_CREATED,
)
def create_category(
    payload: CategoryCreateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    tx_type = _parse_tx_type(payload.transaction_type)
    name_en = payload.name_en.strip()
    existing = session.scalar(
        select(FinancialCategory).where(
            FinancialCategory.organization_id == current_user.organization_id,
            FinancialCategory.transaction_type == tx_type,
            FinancialCategory.name_en == name_en,
        )
    )
    if existing:
        if not existing.is_active:
            existing.is_active = True
            existing.name_ar = payload.name_ar.strip() if payload.name_ar else existing.name_ar
            session.commit()
            return _category_payload(existing)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Category already exists.")

    category = FinancialCategory(
        id=uuid4(),
        organization_id=current_user.organization_id,
        transaction_type=tx_type,
        name_en=name_en,
        name_ar=payload.name_ar.strip() if payload.name_ar else None,
        is_active=True,
    )
    session.add(category)
    session.commit()
    return _category_payload(category)


@router.patch(
    "/categories/{category_id}",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
)
def update_category(
    category_id: UUID,
    payload: CategoryUpdateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    category = session.get(FinancialCategory, category_id)
    if category is None or category.organization_id != current_user.organization_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found.")

    if payload.name_en is not None:
        category.name_en = payload.name_en.strip()
    if payload.name_ar is not None:
        category.name_ar = payload.name_ar.strip() or None
    if payload.is_active is not None:
        category.is_active = payload.is_active

    session.commit()
    return _category_payload(category)


@router.get("/transactions", dependencies=[Depends(require_roles(UserRole.ADMIN))])
def list_transactions(
    current_user: CurrentUser,
    session: DatabaseSession,
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
) -> list[dict[str, Any]]:
    query = (
        select(FinancialTransaction)
        .where(
            FinancialTransaction.organization_id == current_user.organization_id,
            FinancialTransaction.status == TransactionStatus.POSTED,
        )
        .order_by(FinancialTransaction.effective_on.desc(), FinancialTransaction.created_at.desc())
    )
    if date_from is not None:
        query = query.where(FinancialTransaction.effective_on >= date_from)
    if date_to is not None:
        query = query.where(FinancialTransaction.effective_on <= date_to)
    transactions = session.scalars(query).all()

    result: list[dict[str, Any]] = []
    for tx in transactions:
        if tx.patient_id:
            p = session.get(Patient, tx.patient_id)
            if p is not None and p.deleted_at is not None:
                continue

        category = session.get(FinancialCategory, tx.category_id)
        category_name = category.name_en if category else "General"

        patient_name = None
        patient_code = None
        if tx.patient_id:
            p = session.get(Patient, tx.patient_id)
            if p:
                patient_name = p.full_name
                patient_code = p.patient_code

        doctor_name = None
        if tx.doctor_id:
            d = session.get(DoctorProfile, tx.doctor_id)
            if d:
                du = session.get(User, d.user_id)
                if du:
                    doctor_name = du.display_name

        is_manual = tx.visit_id is None
        result.append(
            {
                "id": str(tx.id),
                "date": tx.effective_on.isoformat(),
                "type": tx.type.value,
                "category": category_name,
                "categoryId": str(tx.category_id),
                "amountEGP": tx.amount_minor // 100,
                "patientName": patient_name,
                "patientCode": patient_code,
                "doctorName": doctor_name,
                "description": tx.description or "Transaction",
                "status": tx.status.value,
                "visitId": str(tx.visit_id) if tx.visit_id else None,
                "isManual": is_manual,
            }
        )

    return result


@router.get("/summary", dependencies=[Depends(require_roles(UserRole.ADMIN))])
def financial_summary(
    current_user: CurrentUser,
    session: DatabaseSession,
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
) -> dict[str, Any]:
    """Clinic P&L using case revenue split (doctor / assistant / referrer / org)."""
    visits = session.scalars(
        select(Visit)
        .join(Patient, Patient.id == Visit.patient_id)
        .where(
            Visit.organization_id == current_user.organization_id,
            Visit.paid_amount_minor > 0,
            Patient.deleted_at.is_(None),
        )
    ).all()

    gross_collected = 0
    total_case_costs = 0
    doctor_share = 0
    assistant_share = 0
    referral_share = 0
    clinic_share = 0
    all_time_clinic_share = 0
    paid_visit_ids: set[UUID] = set()

    # Compute shares on all payment lines so progressive tiers have complete month context,
    # then filter lines to [date_from, date_to] when a period is selected.
    lines = build_payment_lines(session, visits)
    share_by_line = compute_share_amounts_by_visit(lines)
    for line in lines:
        amounts = share_by_line.get(line.id) or {
            "doctor": 0,
            "assistant": 0,
            "referral": 0,
            "org": 0,
            "basis": split_basis_egp(line.paid_egp, line.case_cost_egp),
        }
        all_time_clinic_share += amounts["org"]
        line_day = visit_local_date(line.occurred_at)
        if date_from is not None and line_day < date_from:
            continue
        if date_to is not None and line_day > date_to:
            continue
        gross_collected += line.paid_egp
        total_case_costs += line.case_cost_egp
        doctor_share += amounts["doctor"]
        assistant_share += amounts["assistant"]
        referral_share += amounts["referral"]
        clinic_share += amounts["org"]
        if line.visit_id is not None:
            paid_visit_ids.add(line.visit_id)

    # Manual ledger revenue (not tied to a visit) counts fully as clinic income.
    all_manual_revenue_txs = session.scalars(
        select(FinancialTransaction).where(
            FinancialTransaction.organization_id == current_user.organization_id,
            FinancialTransaction.type == TransactionType.REVENUE,
            FinancialTransaction.status == TransactionStatus.POSTED,
            FinancialTransaction.visit_id.is_(None),
        )
    ).all()
    all_time_manual_revenue = sum(tx.amount_minor // 100 for tx in all_manual_revenue_txs)
    manual_revenue_txs = [
        tx
        for tx in all_manual_revenue_txs
        if (date_from is None or tx.effective_on >= date_from)
        and (date_to is None or tx.effective_on <= date_to)
    ]
    manual_revenue = sum(tx.amount_minor // 100 for tx in manual_revenue_txs)
    clinic_share += manual_revenue
    gross_collected += manual_revenue

    all_expense_txs = session.scalars(
        select(FinancialTransaction).where(
            FinancialTransaction.organization_id == current_user.organization_id,
            FinancialTransaction.type == TransactionType.EXPENSE,
            FinancialTransaction.status == TransactionStatus.POSTED,
        )
    ).all()
    all_time_expenses = sum(tx.amount_minor // 100 for tx in all_expense_txs)
    expense_txs = [
        tx
        for tx in all_expense_txs
        if (date_from is None or tx.effective_on >= date_from)
        and (date_to is None or tx.effective_on <= date_to)
    ]
    total_expenses = sum(tx.amount_minor // 100 for tx in expense_txs)

    # Expense breakdown by category for the selected period.
    categories_by_id = {
        c.id: c
        for c in session.scalars(
            select(FinancialCategory).where(
                FinancialCategory.organization_id == current_user.organization_id
            )
        ).all()
    }
    expense_buckets: dict[UUID, dict[str, Any]] = {}
    for tx in expense_txs:
        amt = tx.amount_minor // 100
        cat = categories_by_id.get(tx.category_id)
        bucket = expense_buckets.get(tx.category_id)
        if bucket is None:
            bucket = {
                "categoryId": str(tx.category_id),
                "nameEn": cat.name_en if cat else "General",
                "nameAr": cat.name_ar if cat else None,
                "amountEGP": 0,
                "count": 0,
            }
            expense_buckets[tx.category_id] = bucket
        bucket["amountEGP"] += amt
        bucket["count"] += 1

    expenses_by_category = sorted(
        expense_buckets.values(),
        key=lambda row: (-row["amountEGP"], row["nameEn"]),
    )
    for row in expenses_by_category:
        row["sharePercent"] = (
            round((row["amountEGP"] / total_expenses) * 100, 1) if total_expenses > 0 else 0.0
        )

    expense_count = len(expense_txs)
    avg_expense = round(total_expenses / expense_count) if expense_count else 0

    paid_visit_count = len(paid_visit_ids)
    visit_collected = max(0, gross_collected - manual_revenue)
    avg_case = round(visit_collected / paid_visit_count) if paid_visit_count else 0
    net_clinic_profit = clinic_share - total_expenses
    all_time_net_profit = (all_time_clinic_share + all_time_manual_revenue) - all_time_expenses

    # Monthly net profit by clinic month (11th -> 10th of next month).
    monthly_buckets: dict[date, dict[str, int]] = {}

    def _month_bucket(day: date) -> dict[str, int]:
        start = clinic_month_start(day)
        b = monthly_buckets.get(start)
        if b is None:
            b = {"clinicShareEGP": 0, "expensesEGP": 0}
            monthly_buckets[start] = b
        return b

    # Always include the current clinic month.
    _month_bucket(clinic_today())

    for line in lines:
        amounts = share_by_line.get(line.id)
        if not amounts:
            continue
        _month_bucket(visit_local_date(line.occurred_at))["clinicShareEGP"] += amounts["org"]

    for tx in all_manual_revenue_txs:
        _month_bucket(tx.effective_on)["clinicShareEGP"] += tx.amount_minor // 100

    for tx in all_expense_txs:
        _month_bucket(tx.effective_on)["expensesEGP"] += tx.amount_minor // 100

    monthly_profit: list[dict[str, Any]] = []
    for start in sorted(monthly_buckets.keys()):
        end = clinic_month_end_exclusive(start) - timedelta(days=1)
        b = monthly_buckets[start]
        monthly_profit.append(
            {
                "monthKey": f"{start.year}-{start.month:02d}",
                "startDate": start.isoformat(),
                "endDate": end.isoformat(),
                "clinicShareEGP": b["clinicShareEGP"],
                "expensesEGP": b["expensesEGP"],
                "netProfitEGP": b["clinicShareEGP"] - b["expensesEGP"],
            }
        )

    if ensure_default_investors(session, current_user.organization_id):
        session.commit()
    investor_profit = compute_investor_profit_payload(
        session,
        organization_id=current_user.organization_id,
        net_clinic_profit_egp=all_time_net_profit,
    )

    return {
        "grossCollectedEGP": gross_collected,
        "caseCostsEGP": total_case_costs,
        "splitBasisEGP": max(0, gross_collected - manual_revenue - total_case_costs),
        "doctorShareEGP": doctor_share,
        "assistantShareEGP": assistant_share,
        "referralShareEGP": referral_share,
        "clinicShareEGP": clinic_share,
        "manualRevenueEGP": manual_revenue,
        "totalExpensesEGP": total_expenses,
        "expenseCount": expense_count,
        "avgExpenseEGP": avg_expense,
        "expensesByCategory": expenses_by_category,
        "monthlyProfit": monthly_profit,
        "netClinicProfitEGP": net_clinic_profit,
        "paidVisitCount": paid_visit_count,
        "avgCaseEGP": avg_case,
        "investorProfit": investor_profit,
    }


@router.post(
    "/transactions",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
    status_code=status.HTTP_201_CREATED,
)
def create_transaction(
    payload: TransactionCreateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    tx_type = _parse_tx_type(payload.type)
    category = _resolve_category(
        session=session,
        organization_id=current_user.organization_id,
        tx_type=tx_type,
        category_id=payload.category_id,
        category_name=payload.category_name,
    )

    patient_id = None
    if payload.patient_id_or_code:
        p = session.scalar(
            select(Patient).where(
                Patient.organization_id == current_user.organization_id,
                Patient.patient_code == payload.patient_id_or_code,
            )
        )
        if p:
            patient_id = p.id

    tx = FinancialTransaction(
        id=uuid4(),
        organization_id=current_user.organization_id,
        type=tx_type,
        category_id=category.id,
        amount_minor=payload.amount_egp * 100,
        currency_code="EGP",
        description=payload.description or f"Manual {tx_type.value} entry",
        patient_id=patient_id,
        effective_on=payload.effective_on or clinic_today(),
        status=TransactionStatus.POSTED,
        created_by_user_id=current_user.user_id,
    )
    session.add(tx)

    audit = AuditLog(
        id=uuid4(),
        organization_id=current_user.organization_id,
        actor_user_id=current_user.user_id,
        actor_role=current_user.role.value,
        action="TRANSACTION_POSTED",
        target_type="financial_transactions",
        target_id=tx.id,
        description=f"Posted {tx_type.value} of {payload.amount_egp} EGP ({category.name_en})",
        occurred_at=datetime.now(UTC),
        metadata_json={
            "type": tx_type.value,
            "amount_egp": payload.amount_egp,
            "category_id": str(category.id),
            "category": category.name_en,
            "description": payload.description,
        },
    )
    session.add(audit)
    session.commit()

    return {
        "id": str(tx.id),
        "status": tx.status.value,
        "amountEGP": payload.amount_egp,
        "category": category.name_en,
        "categoryId": str(category.id),
    }


@router.patch(
    "/transactions/{transaction_id}",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
)
def update_transaction(
    transaction_id: UUID,
    payload: TransactionUpdateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    tx = session.get(FinancialTransaction, transaction_id)
    if tx is None or tx.organization_id != current_user.organization_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found.")

    if tx.status != TransactionStatus.POSTED:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only posted transactions can be edited.")

    visit = session.get(Visit, tx.visit_id) if tx.visit_id is not None else None
    if tx.visit_id is not None and (
        visit is None or visit.organization_id != current_user.organization_id
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Visit not found.")
    if (
        visit is not None
        and tx.type == TransactionType.REVENUE
        and payload.type is not None
        and _parse_tx_type(payload.type) != TransactionType.REVENUE
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Visit payments stay recorded as revenue. Change the amount instead.",
        )

    before = {
        "type": tx.type.value,
        "amount_egp": tx.amount_minor // 100,
        "category_id": str(tx.category_id),
        "description": tx.description,
        "effective_on": tx.effective_on.isoformat(),
    }

    tx_type = tx.type
    if payload.type is not None:
        tx_type = _parse_tx_type(payload.type)
        tx.type = tx_type

    category_changed = payload.category_id is not None or (
        payload.category_name is not None and payload.category_name.strip() != ""
    )
    type_changed = payload.type is not None and tx_type != TransactionType(str(before["type"]))
    category: FinancialCategory
    if category_changed or type_changed:
        category = _resolve_category(
            session=session,
            organization_id=current_user.organization_id,
            tx_type=tx_type,
            category_id=payload.category_id,
            category_name=payload.category_name,
        )
        tx.category_id = category.id
    else:
        existing_category = session.get(FinancialCategory, tx.category_id)
        if existing_category is None or existing_category.transaction_type != tx_type:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Choose a category that matches the transaction type.",
            )
        category = existing_category

    if payload.amount_egp is not None:
        if visit is not None and tx.type == TransactionType.REVENUE:
            old_amount = tx.amount_minor // 100
            new_paid = (visit.paid_amount_minor or 0) // 100 + (payload.amount_egp - old_amount)
            total = (visit.total_cost_minor or 0) // 100
            if new_paid < 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="This amount would make the visit paid total negative.",
                )
            if new_paid > total:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Paid amount cannot exceed the visit total of {total} EGP.",
                )
            visit.paid_amount_minor = new_paid * 100
        tx.amount_minor = payload.amount_egp * 100

    if payload.description is not None:
        cleaned = payload.description.strip()
        tx.description = cleaned or f"Manual {tx_type.value} entry"

    if payload.effective_on is not None:
        tx.effective_on = payload.effective_on

    amount_egp = tx.amount_minor // 100
    category_name = category.name_en if category else "General"

    audit = AuditLog(
        id=uuid4(),
        organization_id=current_user.organization_id,
        actor_user_id=current_user.user_id,
        actor_role=current_user.role.value,
        action="TRANSACTION_UPDATED",
        target_type="financial_transactions",
        target_id=tx.id,
        description=f"Updated {tx_type.value} of {amount_egp} EGP ({category_name})",
        occurred_at=datetime.now(UTC),
        metadata_json={
            "before": before,
            "after": {
                "type": tx.type.value,
                "amount_egp": amount_egp,
                "category_id": str(tx.category_id),
                "category": category_name,
                "description": tx.description,
                "effective_on": tx.effective_on.isoformat(),
            },
        },
    )
    session.add(audit)
    session.commit()

    return {
        "id": str(tx.id),
        "status": tx.status.value,
        "type": tx.type.value,
        "amountEGP": amount_egp,
        "category": category_name,
        "categoryId": str(tx.category_id),
        "description": tx.description,
        "date": tx.effective_on.isoformat(),
        "isManual": True,
    }


@router.post(
    "/transactions/{transaction_id}/reverse",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
)
def reverse_transaction(
    transaction_id: UUID,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    orig = session.get(FinancialTransaction, transaction_id)
    if not orig or orig.organization_id != current_user.organization_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found.")

    if orig.status == TransactionStatus.VOIDED:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Transaction already voided.")

    orig.status = TransactionStatus.VOIDED
    orig.voided_at = datetime.now(UTC)

    # Keep visit balances consistent when voiding visit-linked revenue.
    if orig.visit_id is not None and orig.type == TransactionType.REVENUE:
        visit = session.get(Visit, orig.visit_id)
        if visit is not None and visit.organization_id == current_user.organization_id:
            visit.paid_amount_minor = max(0, (visit.paid_amount_minor or 0) - (orig.amount_minor or 0))

    session.commit()
    return {"id": str(orig.id), "status": "VOIDED"}


@router.get("/investors", dependencies=[Depends(require_roles(UserRole.ADMIN))])
def list_investors(
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    if ensure_default_investors(session, current_user.organization_id):
        session.commit()
    investors = session.scalars(
        select(Investor)
        .where(
            Investor.organization_id == current_user.organization_id,
            Investor.is_active.is_(True),
        )
        .order_by(Investor.name_en)
    ).all()
    events = session.scalars(
        select(InvestorEvent)
        .where(InvestorEvent.organization_id == current_user.organization_id)
        .order_by(InvestorEvent.effective_on.desc(), InvestorEvent.created_at.desc())
    ).all()
    return {
        "investors": [_investor_payload(i) for i in investors],
        "events": [_investor_event_payload(e) for e in events],
    }


@router.post(
    "/investors/events",
    dependencies=[Depends(require_csrf), Depends(require_roles(UserRole.ADMIN))],
    status_code=status.HTTP_201_CREATED,
)
def create_investor_event(
    payload: InvestorEventCreateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    investor = session.get(Investor, payload.investor_id)
    if (
        investor is None
        or investor.organization_id != current_user.organization_id
        or not investor.is_active
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investor not found.")

    kind = _parse_investor_event_kind(payload.kind)
    event_id = uuid4()
    event = InvestorEvent(
        id=event_id,
        organization_id=current_user.organization_id,
        investor_id=investor.id,
        kind=kind,
        amount_minor=payload.amount_egp * 100,
        currency_code="EGP",
        effective_on=payload.effective_on,
        note=(payload.note or "").strip() or None,
        created_by_user_id=current_user.user_id,
    )
    session.add(event)
    session.add(
        AuditLog(
            id=uuid4(),
            organization_id=current_user.organization_id,
            actor_user_id=current_user.user_id,
            actor_role=current_user.role.value,
            action="INVESTOR_EVENT_CREATED",
            target_type="investor_events",
            target_id=event_id,
            description=(
                f"{kind.value} {payload.amount_egp} EGP for investor {investor.key} "
                f"on {payload.effective_on.isoformat()}"
            ),
            occurred_at=datetime.now(UTC),
            metadata_json={
                "investor_id": str(investor.id),
                "kind": kind.value,
                "amount_egp": payload.amount_egp,
                "effective_on": payload.effective_on.isoformat(),
            },
        )
    )
    session.commit()
    session.refresh(event)
    return _investor_event_payload(event)
