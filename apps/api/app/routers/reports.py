"""Operational & acquisition analytics for the Reports center."""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select

from app.auth.dependencies import CurrentUser, DatabaseSession, require_roles
from app.models.enums import UserRole, VisitStatus
from app.models.identity import AssistantProfile, DoctorProfile, User
from app.models.operations import CaseStream
from app.models.patients import Patient, Visit, VisitProcedure
from app.services.revenue_split import (
    CLINIC_TZ,
    aggregate_line_shares,
    clinic_month_start,
    clinic_today,
    compute_visit_line_shares,
    load_visits_collected_in_window,
)

router = APIRouter(prefix="/reports", tags=["reports"])


def _egp(minor: int | None) -> int:
    return (minor or 0) // 100


def _parse_day(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _period_bounds(
    *,
    preset: str | None,
    date_from: str | None,
    date_to: str | None,
) -> tuple[datetime, datetime, str]:
    today = clinic_today()
    preset_key = (preset or "month").lower()

    if date_from or date_to:
        start_d = _parse_day(date_from) or clinic_month_start(today)
        end_d = _parse_day(date_to) or today
        if end_d < start_d:
            start_d, end_d = end_d, start_d
        return (
            datetime.combine(start_d, time.min, tzinfo=CLINIC_TZ).astimezone(UTC),
            datetime.combine(end_d, time.max, tzinfo=CLINIC_TZ).astimezone(UTC),
            "custom",
        )

    if preset_key in ("week", "this_week"):
        start_d = today - timedelta(days=today.weekday())
        end_d = today
        label = "week"
    elif preset_key in ("year", "ytd", "this_year"):
        start_d = today.replace(month=1, day=1)
        end_d = today
        label = "year"
    elif preset_key in ("quarter", "this_quarter"):
        q_month = ((today.month - 1) // 3) * 3 + 1
        start_d = today.replace(month=q_month, day=1)
        end_d = today
        label = "quarter"
    else:
        # Clinic month starts on the 11th (e.g. 11 Nov → today).
        start_d = clinic_month_start(today)
        end_d = today
        label = "month"

    return (
        datetime.combine(start_d, time.min, tzinfo=CLINIC_TZ).astimezone(UTC),
        datetime.combine(end_d, time.max, tzinfo=CLINIC_TZ).astimezone(UTC),
        label,
    )


def _pct(part: int, whole: int) -> float:
    if whole <= 0:
        return 0.0
    return round((part * 100.0) / whole, 1)


@router.get("/analytics", dependencies=[Depends(require_roles(UserRole.ADMIN))])
def reports_analytics(
    current_user: CurrentUser,
    session: DatabaseSession,
    preset: str | None = Query(None, description="week | month | quarter | year"),
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    stream_id: UUID | None = Query(None),
    doctor_id: UUID | None = Query(None),
) -> dict[str, Any]:
    org_id = current_user.organization_id
    start_at, end_at, period_label = _period_bounds(
        preset=preset, date_from=date_from, date_to=date_to
    )

    streams = session.scalars(
        select(CaseStream)
        .where(CaseStream.organization_id == org_id)
        .order_by(CaseStream.name_en.asc())
    ).all()
    stream_by_id = {s.id: s for s in streams}

    doctors = session.scalars(
        select(DoctorProfile).where(DoctorProfile.organization_id == org_id)
    ).all()
    doctor_options: list[dict[str, Any]] = []
    for doc in doctors:
        user = session.get(User, doc.user_id) if doc.user_id else None
        doctor_options.append(
            {
                "id": str(doc.id),
                "name": doc.display_name or (user.display_name if user else "Doctor"),
            }
        )

    assistants = session.scalars(
        select(AssistantProfile).where(AssistantProfile.organization_id == org_id)
    ).all()
    assistant_names = {str(a.id): a.display_name for a in assistants}

    visit_query = (
        select(Visit, Patient)
        .join(Patient, Patient.id == Visit.patient_id)
        .where(
            Visit.organization_id == org_id,
            Visit.occurred_at >= start_at,
            Visit.occurred_at <= end_at,
            Visit.status.in_((VisitStatus.COMPLETED, VisitStatus.AMENDED)),
            Patient.deleted_at.is_(None),
        )
    )
    if doctor_id is not None:
        visit_query = visit_query.where(Visit.doctor_id == doctor_id)
    if stream_id is not None:
        visit_query = visit_query.where(Visit.source_stream_id == stream_id)

    rows = session.execute(visit_query.order_by(Visit.occurred_at.asc())).all()

    totals = {
        "visits": 0,
        "patients": 0,
        "grossCollectedEGP": 0,
        "caseCostsEGP": 0,
        "splitBasisEGP": 0,
        "treatmentValueEGP": 0,
        "doctorShareEGP": 0,
        "assistantShareEGP": 0,
        "referralShareEGP": 0,
        "clinicShareEGP": 0,
        "outstandingEGP": 0,
    }
    patient_ids: set[UUID] = set()
    by_source: dict[str, dict[str, Any]] = {}
    by_day: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"visits": 0, "paidEGP": 0, "clinicShareEGP": 0, "treatmentValueEGP": 0}
    )
    by_month: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"visits": 0, "paidEGP": 0, "clinicShareEGP": 0, "treatmentValueEGP": 0}
    )
    by_doctor: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"visits": 0, "paidEGP": 0, "clinicShareEGP": 0, "name": "—"}
    )
    visit_ids: list[UUID] = []
    cases: list[dict[str, Any]] = []
    doctor_names = {d["id"]: d["name"] for d in doctor_options}

    # Money is counted on the day it was COLLECTED: a balance paid in this period on an older
    # case belongs to this period (and its doctor tier), not to the month the case happened in.
    collected_visits = load_visits_collected_in_window(
        session,
        organization_id=org_id,
        start_at=start_at,
        end_at=end_at,
        doctor_id=doctor_id,
        stream_id=stream_id,
        statuses=(VisitStatus.COMPLETED, VisitStatus.AMENDED),
    )
    line_parts = compute_visit_line_shares(session, collected_visits)
    window_parts: dict[UUID, list[dict[str, Any]]] = {}
    for vid, parts in line_parts.items():
        in_window = [p for p in parts if start_at <= p["paid_at"] <= end_at and int(p["paid"]) > 0]
        if in_window:
            window_parts[vid] = in_window

    visit_patient: dict[UUID, tuple[Visit, Patient]] = {visit.id: (visit, patient) for visit, patient in rows}
    for visit in collected_visits:
        if visit.id in visit_patient or visit.id not in window_parts:
            continue
        extra_patient = session.get(Patient, visit.patient_id)
        if extra_patient is not None:
            visit_patient[visit.id] = (visit, extra_patient)

    def source_bucket(visit: Visit) -> dict[str, Any]:
        resolved_stream_id = visit.source_stream_id
        if resolved_stream_id and resolved_stream_id in stream_by_id:
            stream = stream_by_id[resolved_stream_id]
            source_key = str(stream.id)
            source_name_en = stream.name_en
            source_name_ar = stream.name_ar
            referral_pct = visit.referral_share_percent
            is_owned = referral_pct == 0
        else:
            # No source chosen on the visit => fully ours this time.
            source_key = "dentist_on_call"
            source_name_en = "Dentist on Call"
            source_name_ar = "دنتست أون كول"
            referral_pct = 0
            is_owned = True

        if source_key not in by_source:
            by_source[source_key] = {
                "streamId": None if source_key == "dentist_on_call" else source_key,
                "nameEn": source_name_en,
                "nameAr": source_name_ar,
                "referralPercent": referral_pct,
                "isOwnedChannel": is_owned,
                "visitCount": 0,
                "patientIds": set(),
                "paidEGP": 0,
                "treatmentValueEGP": 0,
                "clinicShareEGP": 0,
                "referralShareEGP": 0,
                "doctorShareEGP": 0,
                "assistantShareEGP": 0,
            }
        return by_source[source_key]

    # Visit-based metrics: cases that happened in the period.
    for visit, patient in rows:
        visit_ids.append(visit.id)
        patient_ids.add(patient.id)
        total = _egp(visit.total_cost_minor)
        paid_now = _egp(visit.paid_amount_minor)

        bucket = source_bucket(visit)
        bucket["visitCount"] += 1
        bucket["patientIds"].add(patient.id)
        bucket["treatmentValueEGP"] += total

        day_key = visit.occurred_at.astimezone(CLINIC_TZ).strftime("%Y-%m-%d")
        by_day[day_key]["visits"] += 1
        by_day[day_key]["treatmentValueEGP"] += total

        month_key = visit.occurred_at.astimezone(CLINIC_TZ).strftime("%Y-%m")
        by_month[month_key]["visits"] += 1
        by_month[month_key]["treatmentValueEGP"] += total

        doc_key = str(visit.doctor_id)
        by_doctor[doc_key]["name"] = doctor_names.get(doc_key, "Doctor")
        by_doctor[doc_key]["visits"] += 1

        totals["visits"] += 1
        totals["treatmentValueEGP"] += total
        totals["outstandingEGP"] += max(total - paid_now, 0)

    # Money-based metrics + case rows: what was collected in the period.
    in_rows = {visit.id for visit, _ in rows}
    for vid, (visit, patient) in visit_patient.items():
        parts = window_parts.get(vid, [])
        if parts:
            shares = aggregate_line_shares(parts)
            paid = sum(int(p["paid"]) for p in parts)
            case_cost = sum(int(p["case_cost"]) for p in parts)
            collected_on = max(p["paid_at"] for p in parts).astimezone(CLINIC_TZ).date().isoformat()
        else:
            shares = {
                "doctor": 0,
                "assistant": 0,
                "referral": 0,
                "org": 0,
                "basis": 0,
                "doctor_percent": visit.doctor_share_percent,
                "assistant_percent": visit.assistant_share_percent,
                "referral_percent": visit.referral_share_percent,
                "org_percent": visit.org_share_percent,
            }
            paid = 0
            case_cost = 0
            collected_on = None
        basis = int(shares["basis"])
        cases.append(
            {
                "visitId": str(visit.id),
                "occurredAt": visit.occurred_at.astimezone(UTC).isoformat(),
                "collectedOn": collected_on,
                "isBalancePayment": vid not in in_rows,
                "patientName": patient.full_name,
                "doctorName": doctor_names.get(str(visit.doctor_id), "Doctor"),
                "assistantName": assistant_names.get(str(visit.assistant_id)) if visit.assistant_id else None,
                "paidEGP": paid,
                "caseCostEGP": case_cost,
                "caseCostNote": visit.case_cost_note,
                "splitBasisEGP": basis,
                "doctorEGP": shares["doctor"],
                "assistantEGP": shares["assistant"],
                "referralEGP": shares["referral"],
                "clinicEGP": shares["org"],
                "doctorPercent": shares["doctor_percent"],
                "assistantPercent": shares["assistant_percent"],
                "referralPercent": shares["referral_percent"],
                "orgPercent": shares["org_percent"],
                # Each collected payment on its own: lab cost first, then the split, dated when paid.
                "payments": [
                    {
                        "date": part["paid_at"].astimezone(CLINIC_TZ).date().isoformat(),
                        "paidEGP": int(part["paid"]),
                        "caseCostEGP": int(part["case_cost"]),
                        "splitBasisEGP": int(part["basis"]),
                        "doctorEGP": part["doctor"],
                        "assistantEGP": part["assistant"],
                        "referralEGP": part["referral"],
                        "clinicEGP": part["org"],
                        "doctorPercent": part["doctor_percent"],
                        "assistantPercent": part["assistant_percent"],
                        "referralPercent": part["referral_percent"],
                        "orgPercent": part["org_percent"],
                    }
                    for part in sorted(parts, key=lambda p: p["paid_at"])
                ],
            }
        )
        if not parts:
            continue

        bucket = source_bucket(visit)
        bucket["paidEGP"] += paid
        bucket["clinicShareEGP"] += shares["org"]
        bucket["referralShareEGP"] += shares["referral"]
        bucket["doctorShareEGP"] += shares["doctor"]
        bucket["assistantShareEGP"] += shares["assistant"]

        doc_key = str(visit.doctor_id)
        by_doctor[doc_key]["name"] = doctor_names.get(doc_key, "Doctor")
        by_doctor[doc_key]["paidEGP"] += paid
        by_doctor[doc_key]["clinicShareEGP"] += shares["org"]

        for part in parts:
            local_paid = part["paid_at"].astimezone(CLINIC_TZ)
            by_day[local_paid.strftime("%Y-%m-%d")]["paidEGP"] += int(part["paid"])
            by_day[local_paid.strftime("%Y-%m-%d")]["clinicShareEGP"] += part["org"]
            by_month[local_paid.strftime("%Y-%m")]["paidEGP"] += int(part["paid"])
            by_month[local_paid.strftime("%Y-%m")]["clinicShareEGP"] += part["org"]

        totals["grossCollectedEGP"] += paid
        totals["caseCostsEGP"] += case_cost
        totals["splitBasisEGP"] += basis
        totals["doctorShareEGP"] += shares["doctor"]
        totals["assistantShareEGP"] += shares["assistant"]
        totals["referralShareEGP"] += shares["referral"]
        totals["clinicShareEGP"] += shares["org"]

    totals["patients"] = len(patient_ids)
    cases.sort(key=lambda c: c["collectedOn"] or c["occurredAt"][:10], reverse=True)

    new_patients = session.scalar(
        select(func.count())
        .select_from(Patient)
        .where(
            Patient.organization_id == org_id,
            Patient.deleted_at.is_(None),
            Patient.created_at >= start_at,
            Patient.created_at <= end_at,
        )
    ) or 0

    # Top procedures in period (aligned with visit filters)
    proc_rows: list[Any] = []
    if visit_ids:
        proc_query = (
            select(
                VisitProcedure.procedure_name,
                func.count(VisitProcedure.id),
                func.coalesce(func.sum(VisitProcedure.cost_minor), 0),
            )
            .where(
                VisitProcedure.organization_id == org_id,
                VisitProcedure.visit_id.in_(visit_ids),
            )
            .group_by(VisitProcedure.procedure_name)
            .order_by(func.coalesce(func.sum(VisitProcedure.cost_minor), 0).desc())
            .limit(20)
        )
        proc_rows = list(session.execute(proc_query).all())
    proc_revenue_total = sum((_egp(int(cost or 0)) for _, _, cost in proc_rows), 0)
    top_procedures = [
        {
            "name": name,
            "count": int(count or 0),
            "revenueEGP": _egp(int(cost or 0)),
            "percentOfRevenue": _pct(_egp(int(cost or 0)), proc_revenue_total),
        }
        for name, count, cost in proc_rows
    ]

    visit_total = totals["visits"] or 0
    sources_out: list[dict[str, Any]] = []
    for _key, bucket in by_source.items():
        patient_count = len(bucket.pop("patientIds"))
        sources_out.append(
            {
                **bucket,
                "patientCount": patient_count,
                "percentOfVisits": _pct(bucket["visitCount"], visit_total),
            }
        )
    sources_out.sort(key=lambda s: s["visitCount"], reverse=True)

    days_out = [
        {"date": day, **vals}
        for day, vals in sorted(by_day.items(), key=lambda x: x[0])
    ]
    months_out = [
        {"month": month, **vals}
        for month, vals in sorted(by_month.items(), key=lambda x: x[0])
    ]
    doctors_out = [
        {"doctorId": doc_id, **vals}
        for doc_id, vals in sorted(by_doctor.items(), key=lambda x: x[1]["visits"], reverse=True)
    ]

    peak_day = max(days_out, key=lambda d: d["visits"], default=None)
    peak_month = max(months_out, key=lambda m: m["visits"], default=None)

    return {
        "period": {
            "preset": period_label,
            "from": start_at.date().isoformat(),
            "to": end_at.date().isoformat(),
        },
        "totals": {
            **totals,
            "newPatients": int(new_patients),
            "avgPaidPerVisitEGP": (
                round(totals["grossCollectedEGP"] / visit_total) if visit_total else 0
            ),
            "collectionRatePercent": _pct(
                totals["grossCollectedEGP"], totals["treatmentValueEGP"]
            ),
        },
        "bySource": sources_out,
        "byDay": days_out,
        "byMonth": months_out,
        "byDoctor": doctors_out,
        "topProcedures": top_procedures,
        "cases": cases,
        "insights": {
            "peakDay": peak_day,
            "peakMonth": peak_month,
            "ownedChannelVisits": sum(
                s["visitCount"] for s in sources_out if s.get("isOwnedChannel")
            ),
            "referrerChannelVisits": sum(
                s["visitCount"] for s in sources_out if not s.get("isOwnedChannel")
            ),
        },
        "filterOptions": {
            "streams": [
                {
                    "id": str(s.id),
                    "nameEn": s.name_en,
                    "nameAr": s.name_ar,
                    "referralPercent": s.referral_percent,
                    "isActive": s.is_active,
                }
                for s in streams
            ],
            "doctors": doctor_options,
        },
    }
