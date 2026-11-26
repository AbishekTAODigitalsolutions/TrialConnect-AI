"""support patient-specific study document assignments

Revision ID: 20261119_doc_patient
Revises: 20261105_studies
Create Date: 2026-11-19 00:00:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from app.config import settings

revision = "20261119_doc_patient"
down_revision = "20261105_studies"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = settings.POSTGRES_SCHEMA
    op.add_column(
        "study_documents",
        sa.Column("patient_specific", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema=schema,
    )
    op.create_table(
        "study_document_patients",
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("patient_id", sa.Uuid(), nullable=False),
        sa.Column("assigned_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["document_id"],
            [f"{schema}.study_documents.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["patient_id"],
            [f"{schema}.patients.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["assigned_by"],
            [f"{schema}.coordinator_accounts.id"],
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("document_id", "patient_id"),
        schema=schema,
    )
    op.create_index(
        "ix_study_document_patients_patient_id",
        "study_document_patients",
        ["patient_id"],
        schema=schema,
    )


def downgrade() -> None:
    schema = settings.POSTGRES_SCHEMA
    op.drop_index(
        "ix_study_document_patients_patient_id",
        table_name="study_document_patients",
        schema=schema,
    )
    op.drop_table("study_document_patients", schema=schema)
    op.drop_column("study_documents", "patient_specific", schema=schema)
