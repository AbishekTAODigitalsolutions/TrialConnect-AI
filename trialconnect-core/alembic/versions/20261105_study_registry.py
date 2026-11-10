"""create coordinator-managed study registry

Revision ID: 20261105_studies
Revises: 20261104_patient_context
Create Date: 2026-11-05 00:00:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from app.config import settings

revision = "20261105_studies"
down_revision = "20261104_patient_context"
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = settings.POSTGRES_SCHEMA
    op.create_table(
        "studies",
        sa.Column("study_id", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("protocol_id", sa.String(length=64), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("study_id"),
        schema=schema,
    )
    op.execute(
        sa.text(
            f"""
            INSERT INTO "{schema}".studies (study_id, name)
            SELECT existing_studies.study_id, existing_studies.study_id
            FROM (
                SELECT study_id FROM "{schema}".patients
                UNION
                SELECT study_id FROM "{schema}".study_documents
                UNION
                SELECT :default_study_id
            ) AS existing_studies
            ON CONFLICT (study_id) DO NOTHING
            """
        ).bindparams(default_study_id=settings.DEFAULT_STUDY_ID)
    )


def downgrade() -> None:
    op.drop_table("studies", schema=settings.POSTGRES_SCHEMA)
