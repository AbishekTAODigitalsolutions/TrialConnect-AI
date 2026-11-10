from __future__ import annotations

from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

import app.services.study_document_assistant as assistant
from app.config import settings
from app.models.participant import Patient
from app.models.study_document import StudyDocument
from app.services.study_document_assistant import (
    NO_APPROVED_INFORMATION,
    generate_trial_document_answer,
)


class FakePage:
    def extract_text(self) -> str:
        return "Study drug side effects may include rash. Contact the study coordinator promptly."


class FakeCdcVaccinePage:
    def extract_text(self) -> str:
        return (
            "People sometimes faint after medical procedures, including vaccination. "
            "The CDC advises telling the vaccination provider if a person feels dizzy, "
            "has vision changes, or hears ringing in the ears. Dizziness by itself does "
            "not show what caused the symptom. For signs of a severe allergic reaction, "
            "such as hives, swelling of the face and throat, difficulty breathing, a fast "
            "heartbeat, dizziness, or weakness, call 911 and get the person to the nearest "
            "hospital. For other signs that concern you, call your healthcare provider."
        )


class FakePdfReader:
    is_encrypted = False
    pages = [FakePage()]

    def __init__(self, _file_path: Path, *, strict: bool) -> None:
        assert strict is True


class FakeOllamaResponse:
    def raise_for_status(self) -> None:
        return None

    def json(self) -> object:
        return {
            "message": {
                "content": (
                    '{"answer":"The study document lists rash as a possible side effect. Contact your '
                    'study coordinator promptly.","citations":["D1-P1"],"confidence":"Medium"}'
                )
            }
        }


class FakeOllamaClient:
    request_json: dict[str, Any] | None = None

    async def __aenter__(self) -> FakeOllamaClient:
        return self

    async def __aexit__(self, *_args: object) -> None:
        return None

    async def post(self, _url: str, *, json: dict[str, Any]) -> FakeOllamaResponse:
        self.request_json = json
        return FakeOllamaResponse()


class ScalarResult:
    def __init__(self, documents: list[StudyDocument]) -> None:
        self.documents = documents

    def scalars(self) -> ScalarResult:
        return self

    def all(self) -> list[StudyDocument]:
        return self.documents


class SessionStub:
    def __init__(self, documents: list[StudyDocument]) -> None:
        self.documents = documents
        self.query: object | None = None

    async def execute(self, query: object) -> ScalarResult:
        self.query = query
        return ScalarResult(self.documents)


def make_patient(**overrides: Any) -> Patient:
    values: dict[str, Any] = {
        "id": UUID("00000000-0000-0000-0000-000000000001"),
        "external_id": "PAT-TEST-001",
        "given_name": "Alex",
        "family_name": "Example",
        "email": "alex@example.test",
        "study_id": "TRIAL-001",
        "protocol_id": "PROTOCOL-3",
        "drug_id": "DRUG-KEY",
        "study_arm": "Arm A",
        "site_id": "SITE-01",
        "timezone": "UTC",
        "is_active": True,
    }
    values.update(overrides)
    return Patient(**values)


def make_document(storage_key: str) -> StudyDocument:
    return StudyDocument(
        id=UUID("00000000-0000-0000-0000-000000000010"),
        study_id="TRIAL-001",
        protocol_id="PROTOCOL-3",
        drug_id="DRUG-KEY",
        site_id="SITE-01",
        study_arm="Arm A",
        document_type="patient_handbook",
        version="3.0",
        document_status="approved",
        effective_from=date(2026, 1, 1),
        effective_to=None,
        original_filename="patient-handbook.pdf",
        storage_key=storage_key,
        size_bytes=100,
        created_at=datetime.now(UTC),
    )


@pytest.mark.asyncio
async def test_trial_answer_uses_approved_matching_document_and_escalates_side_effect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "handbook.pdf").write_bytes(b"test")
    document = make_document("handbook.pdf")
    fake_client = FakeOllamaClient()
    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", FakePdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: fake_client)
    session = SessionStub([document])

    answer = await generate_trial_document_answer(
        "What side effects may occur with the study drug?",
        make_patient(),
        session,  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "rash as a possible side effect" in answer.answer
    assert "contact your study coordinator or investigator promptly" in answer.answer
    assert "patient-handbook.pdf, page 1" in answer.answer
    assert session.query is not None
    statement = str(session.query)
    for field in ("study_id", "drug_id", "protocol_id", "site_id", "study_arm", "document_status"):
        assert f"study_documents.{field}" in statement
    assert fake_client.request_json is not None
    system_prompt = fake_client.request_json["messages"][0]["content"]
    assert "exact active trial, protocol, assigned drug, site, and study arm" in system_prompt
    assert "do not combine separate warning signs into a new emergency rule" in system_prompt
    assert "do not claim that the symptom alone means the patient is having that reaction" in system_prompt
    assert "'tell your provider if you feel dizzy' must not become 'tell your provider immediately.'" in system_prompt
    assert "Recommend local emergency services only when the approved excerpt explicitly gives emergency instructions" in system_prompt
    assert "Do not call a symptom common or expected unless the excerpt explicitly lists that symptom as common" in system_prompt


@pytest.mark.asyncio
async def test_missing_patient_drug_assignment_never_queries_or_calls_ai(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("AI must not run without an assigned drug")

    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)
    session = SessionStub([])

    answer = await generate_trial_document_answer(
        "What does this study medicine do?",
        make_patient(drug_id=None),
        session,  # type: ignore[arg-type]
    )

    assert answer.category == "coordinator_redirect"
    assert answer.answer == NO_APPROVED_INFORMATION
    assert session.query is None


@pytest.mark.asyncio
async def test_no_matching_approved_documents_returns_exact_escalation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("AI must not run without matching approved documents")

    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "What side effects are listed?",
        make_patient(),
        SessionStub([]),  # type: ignore[arg-type]
    )

    assert answer.category == "coordinator_redirect"
    assert answer.answer == NO_APPROVED_INFORMATION


@pytest.mark.asyncio
async def test_vaccine_dizziness_uses_cdc_document_wording_without_llm_inference(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    document.original_filename = "cdc-vaccine.pdf"

    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("This source-specific dizziness answer must not be paraphrased by the LLM")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "After taking the vaccination feeling dizziness",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "advises telling the vaccination provider" in answer.answer
    assert "does not determine the cause" in answer.answer
    assert "Separately, it says to call 911" in answer.answer
    assert "This is a general reference, not a study protocol." in answer.answer
    assert "verify the correct local emergency number" in answer.answer
    assert "cdc-vaccine.pdf, page 1" in answer.answer
    assert "common side effect" not in answer.answer.casefold()
    assert "provider immediately" not in answer.answer.casefold()


@pytest.mark.asyncio
async def test_vaccine_medicine_question_says_source_has_no_medicine_recommendation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    document.original_filename = "CDC-COVID-Vaccine-Safety-Summary.pdf"

    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("Do not ask the LLM to invent a medicine recommendation")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "okay any medicine suggested?",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "does not recommend a medicine to treat dizziness" in answer.answer
    assert "does not say what medicine, if any, to take" in answer.answer
    assert "CDC-COVID-Vaccine-Safety-Summary.pdf, page 1" in answer.answer
    assert "could not find this information" not in answer.answer.casefold()


@pytest.mark.asyncio
async def test_vaccine_depression_question_gets_scoped_document_draft(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    document.original_filename = "CDC-COVID-Vaccine-Safety-Summary.pdf"

    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("Do not infer a vaccine-depression relationship from this reference")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "It could it possible to cause depression",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "coordinator_redirect"
    assert "does not discuss depression" in answer.answer
    assert "cannot answer whether there is a connection for an individual" in answer.answer
    assert "CDC-COVID-Vaccine-Safety-Summary.pdf, page 1" in answer.answer
    assert "could not find this information" not in answer.answer.casefold()


@pytest.mark.asyncio
async def test_urgent_symptoms_return_immediate_emergency_guidance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("urgent safety responses must not wait for AI")

    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "I am having difficulty breathing",
        make_patient(),
        SessionStub([]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "contact local emergency services now" in answer.answer
