from __future__ import annotations

from io import BytesIO
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app.config import settings
from app.database import get_db
from app.main import app
from app.models.coordinator_account import CoordinatorAccount
from app.models.study_document import StudyDocument
from app.services.coordinator_auth import require_coordinator

def make_pdf() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


PDF_CONTENT = make_pdf()
COORDINATOR_ID = UUID("00000000-0000-0000-0000-000000000002")


class ScalarResult:
    def __init__(self, items: list[StudyDocument]) -> None:
        self.items = items

    def scalars(self) -> ScalarResult:
        return self

    def all(self) -> list[StudyDocument]:
        return self.items


class SessionStub:
    def __init__(self) -> None:
        self.documents: dict[UUID, StudyDocument] = {}

    async def execute(self, _query: object) -> ScalarResult:
        return ScalarResult(list(self.documents.values()))

    def add(self, document: StudyDocument) -> None:
        self.documents[document.id] = document

    async def commit(self) -> None:
        return None

    async def refresh(self, document: StudyDocument) -> None:
        document.created_at = datetime.now(UTC)

    async def get(self, _model: type[StudyDocument], document_id: UUID) -> StudyDocument | None:
        return self.documents.get(document_id)

    async def rollback(self) -> None:
        return None


@pytest.fixture
def session_stub() -> SessionStub:
    return SessionStub()


@pytest.fixture
def client(
    session_stub: SessionStub,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> TestClient:
    monkeypatch.setattr(settings, "STUDY_DOCUMENT_STORAGE_PATH", str(tmp_path))

    async def override_get_db():
        yield session_stub

    async def override_require_coordinator() -> CoordinatorAccount:
        return CoordinatorAccount(
            id=COORDINATOR_ID,
            email="coordinator@example.test",
            full_name="Test Coordinator",
            password_hash="unused",
            role="coordinator",
            is_active=True,
        )

    async def skip_admin_bootstrap() -> None:
        return None

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_coordinator] = override_require_coordinator
    from app import main

    original_bootstrap = main.bootstrap_coordinator_admin
    main.bootstrap_coordinator_admin = skip_admin_bootstrap
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        main.bootstrap_coordinator_admin = original_bootstrap
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(require_coordinator, None)


def test_upload_catalog_and_download_pdf(client: TestClient, session_stub: SessionStub) -> None:
    response = client.post(
        "/api/v1/coordinator/study-documents",
        data={
            "study_id": "TRIAL-001",
            "protocol_id": "PROTOCOL-3",
            "drug_id": "DRUG-KEY",
            "document_type": "study_protocol",
            "version": "3.0",
            "site_id": "SITE-01",
            "study_arm": "Arm A",
            "effective_from": "2026-01-01",
        },
        files={"file": ("protocol.pdf", PDF_CONTENT, "application/pdf")},
    )

    assert response.status_code == 201
    document = response.json()
    assert document["study_id"] == "TRIAL-001"
    assert document["protocol_id"] == "PROTOCOL-3"
    assert document["drug_id"] == "DRUG-KEY"
    assert document["document_status"] == "pending_review"
    assert document["size_bytes"] == len(PDF_CONTENT)

    catalog_response = client.get(
        "/api/v1/coordinator/study-documents?study_id=TRIAL-001&drug_id=DRUG-KEY"
    )
    assert catalog_response.status_code == 200
    assert [item["id"] for item in catalog_response.json()] == [document["id"]]

    download_response = client.get(
        f"/api/v1/coordinator/study-documents/{document['id']}/file"
    )
    assert download_response.status_code == 200
    assert download_response.content == PDF_CONTENT
    assert session_stub.documents[UUID(document["id"])].uploaded_by == COORDINATOR_ID


def test_upload_rejects_non_pdf_and_pdf_with_invalid_signature(client: TestClient) -> None:
    fields = {
        "study_id": "TRIAL-001",
        "drug_id": "DRUG-KEY",
        "document_type": "study_protocol",
        "version": "1.0",
    }
    wrong_extension = client.post(
        "/api/v1/coordinator/study-documents",
        data=fields,
        files={"file": ("protocol.txt", PDF_CONTENT, "application/pdf")},
    )
    assert wrong_extension.status_code == 415

    invalid_pdf = client.post(
        "/api/v1/coordinator/study-documents",
        data=fields,
        files={"file": ("protocol.pdf", b"%PDF-1.7\nnot a valid PDF", "application/pdf")},
    )
    assert invalid_pdf.status_code == 415


def test_upload_rejects_unknown_document_type(client: TestClient) -> None:
    response = client.post(
        "/api/v1/coordinator/study-documents",
        data={
            "study_id": "TRIAL-001",
            "drug_id": "DRUG-KEY",
            "document_type": "unrecognized",
            "version": "1.0",
        },
        files={"file": ("protocol.pdf", PDF_CONTENT, "application/pdf")},
    )

    assert response.status_code == 422


def test_upload_rejects_reversed_effective_dates(client: TestClient) -> None:
    response = client.post(
        "/api/v1/coordinator/study-documents",
        data={
            "study_id": "TRIAL-001",
            "drug_id": "DRUG-KEY",
            "document_type": "study_protocol",
            "version": "1.0",
            "effective_from": "2026-06-01",
            "effective_to": "2026-05-01",
        },
        files={"file": ("protocol.pdf", PDF_CONTENT, "application/pdf")},
    )

    assert response.status_code == 422


def test_document_requires_explicit_coordinator_approval(
    client: TestClient,
    session_stub: SessionStub,
) -> None:
    upload_response = client.post(
        "/api/v1/coordinator/study-documents",
        data={
            "study_id": "TRIAL-001",
            "drug_id": "DRUG-KEY",
            "document_type": "study_protocol",
            "version": "1.0",
        },
        files={"file": ("protocol.pdf", PDF_CONTENT, "application/pdf")},
    )
    document_id = upload_response.json()["id"]

    approval_response = client.post(
        f"/api/v1/coordinator/study-documents/{document_id}/approve"
    )

    assert approval_response.status_code == 200
    assert approval_response.json()["document_status"] == "approved"
    assert approval_response.json()["approved_by"] == str(COORDINATOR_ID)
    assert approval_response.json()["approved_at"] is not None
    assert session_stub.documents[UUID(document_id)].document_status == "approved"
    assert client.post(
        f"/api/v1/coordinator/study-documents/{document_id}/approve"
    ).status_code == 409


def test_upload_rejects_files_over_20_mib(client: TestClient) -> None:
    oversized_pdf = b"%PDF-1.7\n" + b"x" * (20 * 1024 * 1024)
    response = client.post(
        "/api/v1/coordinator/study-documents",
        data={
            "study_id": "TRIAL-001",
            "drug_id": "DRUG-KEY",
            "document_type": "study_protocol",
            "version": "1.0",
        },
        files={"file": ("protocol.pdf", oversized_pdf, "application/pdf")},
    )

    assert response.status_code == 413
