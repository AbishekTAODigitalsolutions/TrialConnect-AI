from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, Field, HttpUrl, field_validator

DIRECT_IDENTIFIER_PATTERN = re.compile(
    r"\b[A-Z]{2,6}-[A-Z0-9]{6,}\b|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}",
    re.IGNORECASE,
)


class CoordinatorChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class CoordinatorAssistantQuestion(BaseModel):
    study_id: str = Field(min_length=1, max_length=64)
    drug_id: str | None = Field(default=None, max_length=128)
    question: str = Field(min_length=1, max_length=2000)
    history: list[CoordinatorChatTurn] = Field(default_factory=list, max_length=8)

    @field_validator("study_id")
    @classmethod
    def trim_study_id(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("value cannot be blank")
        return value

    @field_validator("question")
    @classmethod
    def trim_question_and_reject_identifiers(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("value cannot be blank")
        if DIRECT_IDENTIFIER_PATTERN.search(value):
            raise ValueError("Remove patient identifiers before using public web search.")
        return value

    @field_validator("drug_id")
    @classmethod
    def trim_drug_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class CoordinatorDocumentSource(BaseModel):
    title: str
    document_type: str
    version: str
    drug_id: str
    page: int


class CoordinatorWebSource(BaseModel):
    title: str
    url: HttpUrl
    published_date: str | None = None


class CoordinatorAssistantReply(BaseModel):
    answer: str
    document_sources: list[CoordinatorDocumentSource] = Field(default_factory=list)
    web_sources: list[CoordinatorWebSource] = Field(default_factory=list)
    web_search_performed: bool
    web_search_notice: str | None = None
