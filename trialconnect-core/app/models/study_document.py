import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Index, Integer, String, false, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class StudyDocument(Base):
    __tablename__ = "study_documents"
    __table_args__ = (
        Index("ix_study_documents_study_drug_created", "study_id", "drug_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    study_id: Mapped[str] = mapped_column(String(64), nullable=False)
    protocol_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    drug_id: Mapped[str] = mapped_column(String(128), nullable=False)
    site_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    study_arm: Mapped[str | None] = mapped_column(String(128), nullable=True)
    document_type: Mapped[str] = mapped_column(String(64), nullable=False)
    version: Mapped[str] = mapped_column(String(64), nullable=False)
    document_status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending_review")
    patient_specific: Mapped[bool] = mapped_column(
        default=False,
        server_default=false(),
        nullable=False,
    )
    effective_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("coordinator_accounts.id", ondelete="SET NULL"),
        nullable=True,
    )
    approved_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("coordinator_accounts.id", ondelete="SET NULL"),
        nullable=True,
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
