from __future__ import annotations

from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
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
        return "Study drug side effects may include rash."


class FakeSicknessPage:
    def extract_text(self) -> str:
        return (
            "The CDC VIS says the following can happen after COVID-19 vaccination.\n"
            "Nausea, vomiting, or swollen lymph nodes."
        )


class FakeSwellingPage:
    def extract_text(self) -> str:
        return (
            "The CDC VIS identifies possible signs of a severe allergic reaction after vaccination, including:\n"
            "Hives\n"
            "Swelling of the face or throat\n"
            "Difficulty breathing\n"
            "A fast heartbeat\n"
            "Emergency language in the U.S. CDC source: For signs of a severe allergic reaction, "
            "the CDC VIS says to call 911 and go to the nearest hospital."
        )


class FakeDizzinessPage:
    def extract_text(self) -> str:
        return (
            "The CDC VIS says the following can happen after COVID-19 vaccination. "
            "Reactions vary from person to person; the list does not predict what a particular person will experience.\n"
            "Dizziness, vision changes, ringing in the ears, or fainting\n"
            "The CDC VIS says people sometimes faint after medical procedures, including vaccination.\n"
            "It advises telling the vaccination provider if a person feels dizzy, has vision changes, or hears ringing\n"
            "in the ears.\n"
            "Dizziness is also listed among possible signs of a severe allergic reaction. In that list it appears with\n"
            "other signs, such as hives, swelling of the face or throat, difficulty breathing, a fast heartbeat, or\n"
            "weakness.\n"
            "The source does not say that dizziness by itself establishes fainting, an allergic reaction, or another\n"
            "cause. It does not provide an individual assessment or a frequency estimate for dizziness."
        )


class FakeDizzinessEmergencyPage:
    def extract_text(self) -> str:
        return (
            "Potentially Urgent Reactions\n"
            "Severe allergic reaction\n"
            "The CDC VIS identifies possible signs of a severe allergic reaction after vaccination, including:\n"
            "Hives\n"
            "Swelling of the face or throat\n"
            "Difficulty breathing\n"
            "A fast heartbeat\n"
            "Dizziness or weakness\n"
            "Emergency language in the U.S. CDC source: For signs of a severe allergic reaction, the CDC\n"
            "VIS says to call 911 and go to the nearest hospital. The source is U.S.-specific; outside the United\n"
            "States, use the correct local emergency number and site procedures. Do not wait for an assistant\n"
            "response when a patient describes a possible emergency.\n"
            "The fact that dizziness appears in this group of warning signs does not mean dizziness alone\n"
            "establishes a severe allergic reaction. Preserve the source's conditions and list context; do not create a\n"
            "new emergency rule by combining unrelated symptoms."
        )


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
    def __init__(self, content: str | None = None) -> None:
        self.content = content or (
            '{"answer":"The study document lists rash as a possible side effect.",'
            '"citations":["D1-P1"],"confidence":"Medium"}'
        )

    def raise_for_status(self) -> None:
        return None

    def json(self) -> object:
        return {
            "message": {
                "content": self.content
            }
        }


class FakeOllamaClient:
    def __init__(self, response_content: str | None = None) -> None:
        self.request_json: dict[str, Any] | None = None
        self.response_content = response_content

    async def __aenter__(self) -> FakeOllamaClient:
        return self

    async def __aexit__(self, *_args: object) -> None:
        return None

    async def post(self, _url: str, *, json: dict[str, Any]) -> FakeOllamaResponse:
        self.request_json = json
        return FakeOllamaResponse(self.response_content)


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
    assert "contact your study coordinator" not in answer.answer.casefold()
    assert "investigator" not in answer.answer.casefold()
    assert "patient-handbook.pdf, page 1" in answer.answer
    assert session.query is not None
    statement = str(session.query)
    for field in (
        "study_id",
        "drug_id",
        "protocol_id",
        "site_id",
        "study_arm",
        "document_status",
        "patient_specific",
    ):
        assert f"study_documents.{field}" in statement
    assert "study_document_patients" in statement
    assert fake_client.request_json is not None
    system_prompt = fake_client.request_json["messages"][0]["content"]
    assert "exact active trial, protocol, assigned drug, site, and study arm" in system_prompt
    assert "do not combine separate warning signs into a new emergency rule" in system_prompt
    assert "do not claim that the symptom alone means the patient is having that reaction" in system_prompt
    assert "'tell your provider if you feel dizzy' must not become 'tell your provider immediately.'" in system_prompt
    assert "Recommend local emergency services only when the approved excerpt explicitly gives emergency instructions" in system_prompt
    assert "Do not call a symptom common or expected unless the excerpt explicitly lists that symptom as common" in system_prompt
    assert "has already been routed to the coordinator" in system_prompt
    assert "Do not tell the patient to contact, reach, or notify the coordinator" in system_prompt
    assert "Do not suggest that the vaccine or study treatment caused the patient's symptom" in system_prompt


@pytest.mark.asyncio
async def test_feeling_sick_matches_documented_nausea_and_vomiting(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "handbook.pdf").write_bytes(b"test")
    document = make_document("handbook.pdf")
    fake_client = FakeOllamaClient(
        '{"answer":"The reference lists nausea and vomiting among reactions that can happen '
        'after COVID-19 vaccination.",'
        '"citations":["D1-P1"],"confidence":"Medium"}'
    )
    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", FakePdfReader)
    monkeypatch.setattr(FakePdfReader, "pages", [FakeSicknessPage()])
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: fake_client)

    answer = await generate_trial_document_answer(
        "I am feeling sick",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "The reference lists nausea and vomiting among reactions that can happen" in answer.answer
    assert "could be a reaction" not in answer.answer.casefold()
    assert "contact" not in answer.answer.casefold()
    assert "investigator" not in answer.answer.casefold()
    assert "patient-handbook.pdf, page 1" in answer.answer
    assert fake_client.request_json is not None
    assert "Nausea, vomiting" in fake_client.request_json["messages"][1]["content"]


@pytest.mark.asyncio
async def test_model_timeout_returns_cited_document_draft_for_coordinator(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "handbook.pdf").write_bytes(b"test")
    document = make_document("handbook.pdf")

    class TimedOutOllamaClient(FakeOllamaClient):
        async def post(self, _url: str, *, json: dict[str, Any]) -> FakeOllamaResponse:
            raise httpx.ReadTimeout("model did not respond")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", FakePdfReader)
    monkeypatch.setattr(FakePdfReader, "pages", [FakeSicknessPage()])
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: TimedOutOllamaClient())

    answer = await generate_trial_document_answer(
        "I am sick",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert answer.answer.startswith('"The CDC VIS says the following')
    assert "The approved study material states:" not in answer.answer
    assert "says the following can happen after COVID-19 vaccination" in answer.answer
    assert "Nausea, vomiting" in answer.answer
    assert "handbook.pdf, page 1" in answer.answer
    assert "Confidence:\nLow (source excerpt; AI paraphrase unavailable)" in answer.answer
    assert "contact your study coordinator" not in answer.answer.casefold()


@pytest.mark.asyncio
async def test_dizziness_timeout_draft_includes_relevant_context_and_conditional_emergency_guidance(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "handbook.pdf").write_bytes(b"test")
    document = make_document("handbook.pdf")

    class TimedOutOllamaClient(FakeOllamaClient):
        async def post(self, _url: str, *, json: dict[str, Any]) -> FakeOllamaResponse:
            raise httpx.ReadTimeout("model did not respond")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", FakePdfReader)
    monkeypatch.setattr(
        FakePdfReader,
        "pages",
        [FakeDizzinessPage(), FakeDizzinessEmergencyPage()],
    )
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: TimedOutOllamaClient())

    answer = await generate_trial_document_answer(
        "I have dizziness",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert answer.answer.startswith('"Dizziness, vision changes, ringing in the ears, or fainting"')
    assert "telling the vaccination provider if a person feels dizzy" in answer.answer
    assert "possible signs of a severe allergic reaction" in answer.answer
    assert "does not say that dizziness by itself establishes" in answer.answer
    assert "For signs of a severe allergic reaction" in answer.answer
    assert "call 911 and go to the nearest hospital" in answer.answer
    assert "outside the United States, use the correct local emergency number and site procedures" in answer.answer
    assert "do not wait for an assistant response when a patient describes a possible emergency" in answer.answer.casefold()
    assert "new emergency rule by combining unrelated symptoms" in answer.answer
    assert "outside the United\"" not in answer.answer
    assert "handbook.pdf, page 1" in answer.answer
    assert "handbook.pdf, page 2" in answer.answer
    assert "Reactions and Dizziness" not in answer.answer
    assert "Confidence:\nLow (source excerpt; AI paraphrase unavailable)" in answer.answer


@pytest.mark.asyncio
async def test_missing_patient_drug_assignment_only_matches_general_reference_documents(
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
    assert session.query is not None
    statement = str(session.query)
    assert "study_documents.study_id" in statement
    assert "CDC-GENERAL-REFERENCE" in session.query.compile().params.values()
    assert "DRUG-KEY" not in session.query.compile().params.values()


@pytest.mark.asyncio
async def test_unassigned_covid_patient_gets_swelling_draft_from_general_reference(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    document.protocol_id = assistant.GENERAL_REFERENCE_PROTOCOL_ID
    document.drug_id = "COVID-19 vaccine"
    document.site_id = None

    class TimedOutOllamaClient(FakeOllamaClient):
        async def post(self, _url: str, *, json: dict[str, Any]) -> FakeOllamaResponse:
            raise httpx.ReadTimeout("model did not respond")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", FakePdfReader)
    monkeypatch.setattr(FakePdfReader, "pages", [FakeSwellingPage()])
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: TimedOutOllamaClient())

    answer = await generate_trial_document_answer(
        "I have swelling throughout my body.",
        make_patient(
            study_id="COVID-VACCINE-CDC-DEMO",
            protocol_id=None,
            drug_id=None,
            site_id="SITE-012",
        ),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "Swelling of the face or throat" in answer.answer
    assert "For signs of a severe allergic reaction" in answer.answer
    assert "call 911 and go to the nearest hospital" in answer.answer
    assert "whole-body swelling is a severe allergic reaction" not in answer.answer.casefold()
    assert "contact your study coordinator" not in answer.answer.casefold()


def test_swelling_fallback_prioritizes_page_with_conditional_emergency_guidance() -> None:
    reaction_page = make_document("reaction-page.pdf")
    urgent_page = make_document("urgent-page.pdf")
    reaction_page.original_filename = "reaction-page.pdf"
    urgent_page.original_filename = "urgent-page.pdf"
    pages = [
        (
            reaction_page,
            2,
            "Dizziness is listed among possible signs of a severe allergic reaction, "
            "including swelling of the face or throat.",
        ),
        (
            urgent_page,
            3,
            "The CDC VIS identifies possible signs of a severe allergic reaction, including:\n"
            "Swelling of the face or throat\n"
            "Difficulty breathing\n"
            "For signs of a severe allergic reaction, call 911 and go to the nearest hospital. "
            + "The source is U.S.-specific and gives additional jurisdiction guidance. " * 20,
        ),
    ]

    selected_pages = assistant._select_relevant_pages(
        "I have swelling throughout my body.",
        pages,
    )
    answer = assistant._document_excerpt_draft(
        "I have swelling throughout my body.",
        selected_pages,
    )

    assert selected_pages[0][1] == 3
    assert "Swelling of the face or throat" in answer.answer
    assert "For signs of a severe allergic reaction, call 911" in answer.answer
    assert "go to the nearest hospital." in answer.answer
    assert "U.S.-specific" not in answer.answer
    assert "urgent-page.pdf, page 3" in answer.answer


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
async def test_relevant_vaccine_question_gets_dynamic_cited_draft_from_ollama(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    document.original_filename = "CDC-COVID-Vaccine-Safety-Summary.pdf"
    fake_client = FakeOllamaClient(
        '{"answer":"The reference notes that fainting can occur after vaccination and advises telling '
        'the vaccination provider if you feel dizzy.","citations":["D1-P1"],"confidence":"High"}'
    )

    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "test-model")
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", lambda **_kwargs: fake_client)

    answer = await generate_trial_document_answer(
        "After taking the vaccination feeling dizziness",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "safety_escalation"
    assert "the reference notes that fainting can occur after vaccination" in answer.answer.casefold()
    assert "CDC-COVID-Vaccine-Safety-Summary.pdf, page 1" in answer.answer
    assert "Confidence:\nHigh" in answer.answer
    assert fake_client.request_json is not None
    assert "write a fresh, question-specific draft" in fake_client.request_json["messages"][0]["content"].casefold()


@pytest.mark.asyncio
async def test_vaccine_medicine_question_without_matching_document_text_uses_fallback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("Do not call the LLM without relevant document text")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "okay any medicine suggested?",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "coordinator_redirect"
    assert answer.answer == NO_APPROVED_INFORMATION


@pytest.mark.asyncio
async def test_vaccine_depression_question_without_matching_document_text_uses_fallback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "cdc-vaccine.pdf").write_bytes(b"test")
    document = make_document("cdc-vaccine.pdf")
    class CdcPdfReader:
        is_encrypted = False
        pages = [FakeCdcVaccinePage()]

        def __init__(self, _file_path: Path, *, strict: bool) -> None:
            assert strict is True

    def unexpected_ai_call(**_kwargs: object) -> None:
        raise AssertionError("Do not call the LLM without relevant document text")

    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))
    monkeypatch.setattr(assistant, "PdfReader", CdcPdfReader)
    monkeypatch.setattr(assistant.httpx, "AsyncClient", unexpected_ai_call)

    answer = await generate_trial_document_answer(
        "It could it possible to cause depression",
        make_patient(),
        SessionStub([document]),  # type: ignore[arg-type]
    )

    assert answer.category == "coordinator_redirect"
    assert answer.answer == NO_APPROVED_INFORMATION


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
