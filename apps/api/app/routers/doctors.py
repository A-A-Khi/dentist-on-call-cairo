from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.auth.dependencies import CurrentUser, DatabaseSession
from app.models.enums import DoctorStatus, UserRole, VisitStatus
from app.models.identity import DoctorProfile, User
from app.models.patients import PatientCareAssignment, Visit

router = APIRouter(prefix="/doctors", tags=["doctors"])


class DoctorCreateRequest(BaseModel):
    display_name: str = Field(..., min_length=2, max_length=160)
    specialization: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=32)


@router.get("")
def list_doctors(
    current_user: CurrentUser,
    session: DatabaseSession,
) -> list[dict[str, Any]]:
    query = (
        select(DoctorProfile, User.display_name)
        .outerjoin(User, User.id == DoctorProfile.user_id)
        .where(DoctorProfile.organization_id == current_user.organization_id)
        .order_by(DoctorProfile.created_at.asc())
    )

    rows = session.execute(query).all()
    include_metrics = current_user.role == UserRole.ADMIN
    doctor_ids = [d.id for d, _ in rows]

    care_counts: dict[Any, int] = {}
    visit_counts: dict[Any, int] = {}
    if include_metrics and doctor_ids:
        care_rows = session.execute(
            select(PatientCareAssignment.doctor_id, func.count(PatientCareAssignment.id))
            .where(
                PatientCareAssignment.doctor_id.in_(doctor_ids),
                PatientCareAssignment.unassigned_at.is_(None),
            )
            .group_by(PatientCareAssignment.doctor_id)
        ).all()
        care_counts = {doctor_id: int(count) for doctor_id, count in care_rows}

        month_start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        visit_rows = session.execute(
            select(Visit.doctor_id, func.count(Visit.id))
            .where(
                Visit.doctor_id.in_(doctor_ids),
                Visit.occurred_at >= month_start,
                Visit.status.in_([VisitStatus.COMPLETED, VisitStatus.AMENDED]),
            )
            .group_by(Visit.doctor_id)
        ).all()
        visit_counts = {doctor_id: int(count) for doctor_id, count in visit_rows}

    result: list[dict[str, Any]] = []
    for d, user_display_name in rows:
        row: dict[str, Any] = {
            "id": str(d.id),
            "code": d.doctor_code,
            "name": d.display_name or user_display_name or "Specialist",
            "specialization": d.specialization or "General Dentistry",
            "phone": d.phone or "—",
            "status": d.status.value,
        }
        if include_metrics:
            row["activePatients"] = care_counts.get(d.id, 0)
            row["completedVisitsThisMonth"] = visit_counts.get(d.id, 0)
        else:
            row["activePatients"] = 0
            row["completedVisitsThisMonth"] = 0
        result.append(row)

    return result


@router.post("", status_code=status.HTTP_201_CREATED)
def create_doctor(
    payload: DoctorCreateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    name = payload.display_name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Doctor name is required")
    code = f"DOC-{uuid4().hex[:6].upper()}"
    doc = DoctorProfile(
        organization_id=current_user.organization_id,
        user_id=None,
        display_name=name,
        doctor_code=code,
        specialization=(payload.specialization or "").strip() or "General Dentistry",
        phone=(payload.phone or "").strip() or None,
        status=DoctorStatus.ACTIVE,
    )
    session.add(doc)
    session.commit()
    session.refresh(doc)
    return {
        "id": str(doc.id),
        "code": doc.doctor_code,
        "name": doc.display_name or "Specialist",
        "specialization": doc.specialization or "General Dentistry",
        "phone": doc.phone or "—",
        "status": doc.status.value,
        "activePatients": 0,
        "completedVisitsThisMonth": 0,
    }
