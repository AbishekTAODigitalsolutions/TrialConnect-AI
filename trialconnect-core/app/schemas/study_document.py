from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StudyDocumentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    study_id: str
    protocol_id: str | None
    drug_id: str
    site_id: str | None
    study_arm: str | None
    document_type: str
    version: str
    document_status: str
    effective_from: date | None
    effective_to: date | None
    original_filename: str
    size_bytes: int
    uploaded_by: UUID | None
    approved_by: UUID | None
    approved_at: datetime | None
    created_at: datetime


class StudyDocumentUpload(BaseModel):
    study_id: str = Field(min_length=1, max_length=64)
    protocol_id: str | None = Field(default=None, max_length=64)
    drug_id: str = Field(min_length=1, max_length=128)
    site_id: str | None = Field(default=None, max_length=64)
    study_arm: str | None = Field(default=None, max_length=128)
    document_type: str = Field(min_length=1, max_length=64)
    version: str = Field(min_length=1, max_length=64)
    effective_from: date | None = None
    effective_to: date | None = None

    @model_validator(mode="after")
    def effective_dates_are_ordered(self) -> "StudyDocumentUpload":
        if self.effective_from and self.effective_to and self.effective_to < self.effective_from:
            raise ValueError("effective_to must be on or after effective_from")
        for field in ("study_id", "protocol_id", "drug_id", "site_id", "study_arm", "document_type", "version"):
            value = getattr(self, field)
            if value is not None:
                cleaned = value.strip()
                if not cleaned:
                    if field in {"protocol_id", "site_id", "study_arm"}:
                        setattr(self, field, None)
                    else:
                        raise ValueError(f"{field} must not be blank")
                else:
                    setattr(self, field, cleaned)
        return self
