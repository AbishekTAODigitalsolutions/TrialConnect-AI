from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.config import settings
from app.models.study import Study
from app.models.study_document import StudyDocument
from app.schemas.coordinator_assistant import CoordinatorAssistantQuestion
from app.services import coordinator_assistant


def test_trusted_public_sources_require_https_and_exact_allowed_domains() -> None:
    assert coordinator_assistant._is_trusted_url("https://www.fda.gov/example")
    assert coordinator_assistant._is_trusted_url("https://pubmed.ncbi.nlm.nih.gov/123")
    assert not coordinator_assistant._is_trusted_url("http://www.fda.gov/example")
    assert not coordinator_assistant._is_trusted_url("https://fda.gov.attacker.example/")


@pytest.mark.asyncio
async def test_public_search_is_limited_to_trusted_domains_and_filters_untrusted_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "TAVILY_API_KEY", "test-key")
    captured_request: dict[str, object] = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {
                "results": [
                    {
                        "title": "FDA resource",
                        "url": "https://www.fda.gov/example",
                        "content": "Approved public source.",
                        "published_date": "2026-01-03",
                    },
                    {
                        "title": "Untrusted resource",
                        "url": "https://example.attacker.test/",
                        "content": "Must be excluded.",
                    },
                ]
            }

    class FakeAsyncClient:
        def __init__(self, **_kwargs: object) -> None:
            pass

        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, url: str, json: dict[str, object]) -> FakeResponse:
            assert url == "https://api.tavily.com/search"
            captured_request.update(json)
            return FakeResponse()

    monkeypatch.setattr(coordinator_assistant.httpx, "AsyncClient", FakeAsyncClient)
    results = await coordinator_assistant._search_public_sources("protocol visit requirements")

    assert len(results) == 1
    assert results[0]["published_date"] == "2026-01-03"
    assert captured_request["search_depth"] == "fast"
    assert captured_request["include_domains"] == list(coordinator_assistant.TRUSTED_MEDICAL_DOMAINS)
    assert captured_request["api_key"] == "test-key"


@pytest.mark.asyncio
async def test_public_search_fails_explicitly_when_key_is_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "TAVILY_API_KEY", "")
    assert await coordinator_assistant._search_public_sources("question") == []


@pytest.mark.parametrize("web_search_configured", [True, False])
@pytest.mark.asyncio
async def test_coordinator_answer_combines_study_material_and_trusted_web_sources(
    monkeypatch: pytest.MonkeyPatch,
    web_search_configured: bool,
) -> None:
    study = Study(
        study_id="STUDY-001",
        name="Example study",
        protocol_id="PROTO-1",
    )
    document = StudyDocument(
        study_id=study.study_id,
        protocol_id=study.protocol_id,
        drug_id="DRUG-1",
        document_type="study_protocol",
        version="3.0",
        original_filename="protocol.pdf",
    )
    scalars = SimpleNamespace(all=lambda: [document])
    session = SimpleNamespace(
        get=AsyncMock(return_value=study),
        scalars=AsyncMock(return_value=scalars),
    )
    monkeypatch.setattr(settings, "LLM_ENABLED", True)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")
    monkeypatch.setattr(settings, "OLLAMA_MODEL", "qwen3:4b")
    monkeypatch.setattr(settings, "TAVILY_API_KEY", "test-key" if web_search_configured else "")
    monkeypatch.setattr(
        coordinator_assistant,
        "_read_relevant_document_pages",
        lambda _documents, _question: [(document, 4, "The approved protocol passage.")],
    )
    search_mock = AsyncMock(
        return_value=[
            {
                "title": "FDA research guidance",
                "url": "https://www.fda.gov/example",
                "content": "Public source excerpt.",
                "published_date": "2026-01-03",
            }
        ]
    )
    monkeypatch.setattr(
        coordinator_assistant,
        "_search_public_sources",
        search_mock,
    )

    captured_request: dict[str, object] = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"message": {"content": "Compare the protocol with current public guidance."}}

    class FakeAsyncClient:
        def __init__(self, **_kwargs: object) -> None:
            pass

        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, url: str, json: dict[str, object]) -> FakeResponse:
            assert url == "http://ollama.test/api/chat"
            captured_request.update(json)
            return FakeResponse()

    monkeypatch.setattr(coordinator_assistant.httpx, "AsyncClient", FakeAsyncClient)
    request = CoordinatorAssistantQuestion(
        study_id="STUDY-001",
        question="What does the protocol say?",
        history=[{"role": "user", "content": "Previous question"}],
    )
    reply = await coordinator_assistant.generate_coordinator_assistant_reply(request, session)

    assert reply.answer == "Compare the protocol with current public guidance."
    assert reply.document_sources[0].title == "protocol.pdf"
    assert reply.document_sources[0].page == 4
    assert reply.web_search_performed is web_search_configured
    if web_search_configured:
        assert str(reply.web_sources[0].url) == "https://www.fda.gov/example"
        assert reply.web_sources[0].published_date == "2026-01-03"
        assert reply.web_search_notice is None
        search_mock.assert_awaited_once()
    else:
        assert reply.web_sources == []
        assert "TAVILY_API_KEY is not configured" in (reply.web_search_notice or "")
        search_mock.assert_not_awaited()
    prompt = str(captured_request["messages"])
    assert "The approved protocol passage." in prompt
    assert ("Public source excerpt." in prompt) is web_search_configured
    assert ("Web search was not configured" in prompt) is not web_search_configured
    assert "Previous question" in prompt


def test_coordinator_chat_input_is_bounded_and_trimmed() -> None:
    request = CoordinatorAssistantQuestion(
        study_id=" STUDY-001 ",
        question="  Explain the visit schedule.  ",
        history=[{"role": "user", "content": "What is in the protocol?"}],
    )

    assert request.study_id == "STUDY-001"
    assert request.question == "Explain the visit schedule."
    assert len(request.history) == 1


@pytest.mark.parametrize(
    "question",
    ["Please review PAT-4AF5D90D3434", "Email coordinator@example.test"],
)
def test_coordinator_chat_rejects_common_direct_identifiers(question: str) -> None:
    with pytest.raises(ValueError, match="Remove patient identifiers"):
        CoordinatorAssistantQuestion(study_id="STUDY-001", question=question)
