from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class StudyCreate(BaseModel):
    study_id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    protocol_id: str | None = Field(default=None, max_length=64)
    description: str | None = None

    @field_validator("study_id", "name")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("value must not be blank")
        return value

    @field_validator("protocol_id", "description")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class StudyUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    protocol_id: str | None = Field(default=None, max_length=64)
    description: str | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("name must not be blank")
        return value

    @field_validator("protocol_id", "description")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @model_validator(mode="after")
    def require_at_least_one_change(self) -> "StudyUpdate":
        if not self.model_fields_set:
            raise ValueError("at least one field must be provided")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("name must not be null")
        return self


class StudyRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    study_id: str
    name: str
    protocol_id: str | None
    description: str | None
    created_at: datetime
    updated_at: datetime
