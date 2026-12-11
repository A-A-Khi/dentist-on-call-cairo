from typing import Any

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth.dependencies import CurrentUser, DatabaseSession
from app.models.identity import AssistantProfile

router = APIRouter(prefix="/assistants", tags=["assistants"])


class AssistantCreateRequest(BaseModel):
    display_name: str = Field(..., min_length=2, max_length=160)
    phone: str | None = Field(default=None, max_length=32)


@router.get("")
def list_assistants(
    current_user: CurrentUser,
    session: DatabaseSession,
) -> list[dict[str, Any]]:
    rows = session.scalars(
        select(AssistantProfile)
        .where(
            AssistantProfile.organization_id == current_user.organization_id,
            AssistantProfile.is_active.is_(True),
        )
        .order_by(AssistantProfile.created_at.asc())
    ).all()
    return [
        {
            "id": str(a.id),
            "name": a.display_name,
            "phone": a.phone or "—",
            "isActive": a.is_active,
        }
        for a in rows
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_assistant(
    payload: AssistantCreateRequest,
    current_user: CurrentUser,
    session: DatabaseSession,
) -> dict[str, Any]:
    name = payload.display_name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Assistant name is required")
    assistant = AssistantProfile(
        organization_id=current_user.organization_id,
        display_name=name,
        phone=(payload.phone or "").strip() or None,
        is_active=True,
    )
    session.add(assistant)
    session.commit()
    session.refresh(assistant)
    return {
        "id": str(assistant.id),
        "name": assistant.display_name,
        "phone": assistant.phone or "—",
        "isActive": assistant.is_active,
    }
