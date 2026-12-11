"""Clinic-local (Africa/Cairo) date/time helpers.

Rules:
- Wall-clock values typed by staff (appointment date + time) are Cairo time.
- They are stored as timezone-aware UTC instants.
- Anything shown to staff (date, time, "last visit") is converted back to Cairo time.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.enums import VisitStatus
from app.models.patients import Visit

CLINIC_TZ = ZoneInfo("Africa/Cairo")


def as_aware_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def to_clinic_time(value: datetime) -> datetime:
    return as_aware_utc(value).astimezone(CLINIC_TZ)


def clinic_date_str(value: datetime) -> str:
    return to_clinic_time(value).strftime("%Y-%m-%d")


def clinic_time_str(value: datetime) -> str:
    return to_clinic_time(value).strftime("%I:%M %p")


def clinic_wall_to_utc(day: date, clock: time) -> datetime:
    """Interpret a Cairo wall-clock date/time and return the UTC instant."""
    return datetime.combine(day, clock, tzinfo=CLINIC_TZ).astimezone(UTC)


def clinic_today() -> date:
    return datetime.now(CLINIC_TZ).date()


def last_visit_dates(session: Session, patient_ids: list[UUID]) -> dict[UUID, str]:
    """Latest completed/amended visit date (Cairo) per patient. Patients with no visits are absent."""
    if not patient_ids:
        return {}
    rows = session.execute(
        select(Visit.patient_id, func.max(Visit.occurred_at))
        .where(
            Visit.patient_id.in_(patient_ids),
            Visit.status.in_([VisitStatus.COMPLETED, VisitStatus.AMENDED]),
        )
        .group_by(Visit.patient_id)
    ).all()
    return {patient_id: clinic_date_str(latest) for patient_id, latest in rows if latest is not None}
