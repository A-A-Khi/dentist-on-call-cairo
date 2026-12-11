"""Import mapped models so Alembic discovers one complete metadata graph."""

from app.models.audit import AuditLog
from app.models.identity import (
    AssistantProfile,
    AuthLoginAttempt,
    DoctorProfile,
    Organization,
    PasswordResetToken,
    RefreshSession,
    User,
)
from app.models.notifications import Notification, OutboxEvent, PushSubscription
from app.models.operations import (
    Attachment,
    AttachmentAccessEvent,
    CaseStream,
    FinancialCategory,
    FinancialTransaction,
    Investor,
    InvestorEvent,
    ProcedureCatalog,
)
from app.models.patients import (
    DentalHistory,
    MedicalHistory,
    MedicalHistoryFlag,
    Patient,
    PatientCareAssignment,
    PatientNote,
    Visit,
    VisitProcedure,
)
from app.models.scheduling import Appointment, AppointmentStatusEvent
from app.models.settings import SystemSetting

__all__ = [
    "Appointment",
    "AppointmentStatusEvent",
    "AssistantProfile",
    "Attachment",
    "AttachmentAccessEvent",
    "AuthLoginAttempt",
    "AuditLog",
    "CaseStream",
    "DentalHistory",
    "DoctorProfile",
    "FinancialCategory",
    "FinancialTransaction",
    "Investor",
    "InvestorEvent",
    "MedicalHistory",
    "MedicalHistoryFlag",
    "Notification",
    "Organization",
    "OutboxEvent",
    "PasswordResetToken",
    "Patient",
    "PatientCareAssignment",
    "PatientNote",
    "ProcedureCatalog",
    "PushSubscription",
    "RefreshSession",
    "SystemSetting",
    "User",
    "Visit",
    "VisitProcedure",
]
