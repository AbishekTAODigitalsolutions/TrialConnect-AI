"""add patient trial context and document approval metadata

Revision ID: 20261104_patient_context
Revises: 20261104_study_docs
Create Date: 2026-11-05 00:00:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from app.config import settings

revision = "20261104_patient_context"
down_revision = "20261104_study_docs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = settings.POSTGRES_SCHEMA
    op.add_column("patients", sa.Column("protocol_id", sa.String(length=64), nullable=True), schema=schema)
    op.add_column("patients", sa.Column("drug_id", sa.String(length=128), nullable=True), schema=schema)
    op.add_column("patients", sa.Column("study_arm", sa.String(length=128), nullable=True), schema=schema)
    op.add_column(
        "study_documents",
        sa.Column("approved_by", sa.Uuid(), nullable=True),
        schema=schema,
    )
    op.add_column(
        "study_documents",
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        schema=schema,
    )
    op.create_foreign_key(
        "fk_study_documents_approved_by_coordinator",
        "study_documents",
        "coordinator_accounts",
        ["approved_by"],
        ["id"],
        source_schema=schema,
        referent_schema=schema,
        ondelete="SET NULL",
    )


def downgrade() -> None:
    schema = settings.POSTGRES_SCHEMA
    op.drop_constraint(
        "fk_study_documents_approved_by_coordinator",
        "study_documents",
        schema=schema,
        type_="foreignkey",
    )
    op.drop_column("study_documents", "approved_at", schema=schema)
    op.drop_column("study_documents", "approved_by", schema=schema)
    op.drop_column("patients", "study_arm", schema=schema)
    op.drop_column("patients", "drug_id", schema=schema)
    op.drop_column("patients", "protocol_id", schema=schema)
