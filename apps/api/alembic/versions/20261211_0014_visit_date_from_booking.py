"""Visits linked to a booking take the booking's date (visits saved before this kept the save time).

A payment can never be dated before its visit, so a visit saved on 11 Dec for a 10 Dec booking
pushed any payment moved to 10 Dec back to 11 Dec. Aligning the visit to its booking fixes that.

Revision ID: 20261211_0014
Revises: 20261211_0013
Create Date: 2026-12-11
"""

from alembic import op

revision = "20261211_0014"
down_revision = "20261211_0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE visits v
           SET occurred_at = a.starts_at
          FROM appointments a
         WHERE v.appointment_id = a.id
           AND v.occurred_at <> a.starts_at
        """
    )


def downgrade() -> None:
    # The original save times are not kept, so they cannot be restored.
    pass
