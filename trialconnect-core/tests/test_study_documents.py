from __future__ import annotations

from io import BytesIO
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import delete
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app.config import settings
from app.database import get_db
from app.main import app
from app.models.coordinator_account import CoordinatorAccount
from app.models.participant import Patient
from app.models.study_document import StudyDocument
from app.models.study_document_patient import StudyDocumentPatient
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
    def __init__(self, items: list[object]) -> None:
        self.items = items

    def scalars(self) -> ScalarResult:
        return self

    def all(self) -> list[object]:
        return self.items


class SessionStub:
    def __init__(self) -> None:
        self.documents: dict[UUID, StudyDocument] = {}
        self.patients: dict[UUID, Patient] = {}
        self.assignments: list[StudyDocumentPatient] = []

    async def execute(self, query: object) -> ScalarResult:
        if isinstance(query, type(delete(StudyDocumentPatient))):
            self.assignments.clear()
            return ScalarResult([])
        entity = query.column_descriptions[0]["entity"]  # type: ignore[attr-defined]
        if entity is StudyDocument:
            return ScalarResult(list(self.documents.values()))
        if entity is Patient:
            if query.get_final_froms()[0].__class__.__name__ == "Join":  # type: ignore[attr-defined]
                assigned_ids = {assignment.patient_id for assignment in self.assignments}
                return ScalarResult([
                    patient for patient in self.patients.values() if patient.id in assigned_ids
                ])
            return ScalarResult(list(self.patients.values()))
        return ScalarResult([])

    def add(self, document: StudyDocument | StudyDocumentPatient) -> None:
        if isinstance(document, StudyDocumentPatient):
            self.assignments.append(document)
            return
        self.documents[document.id] = document

    def add_all(self, documents: list[StudyDocumentPatient]) -> None:
        self.assignments.extend(documents)

    async def commit(self) -> None:
        return None

    async def refresh(self, document: StudyDocument) -> None:
        document.created_at = datetime.now(UTC)

    async def get(self, model: type[StudyDocument] | type[Patient], object_id: UUID) -> StudyDocument | Patient | None:
        if model is Patient:
            return self.patients.get(object_id)
        return self.documents.get(object_id)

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


def _assignment_patient(patient_id: UUID, **overrides: object) -> Patient:
    values: dict[str, object] = {
        "id": patient_id,
        "external_id": f"PT-{patient_id.hex[:8]}",
        "given_name": "Test",
        "family_name": "Patient",
        "email": f"{patient_id.hex[:8]}@example.test",
        "study_id": "TRIAL-001",
        "protocol_id": "PROTOCOL-3",
        "drug_id": "DRUG-KEY",
        "study_arm": "Arm A",
        "site_id": "SITE-01",
        "timezone": "UTC",
        "is_active": True,
    }
    values.update(overrides)
    return Patient(**values)  # type: ignore[arg-type]


def test_document_can_be_restricted_to_multiple_patients_and_restored_study_wide(
    client: TestClient,
    session_stub: SessionStub,
) -> None:
    document_id = UUID("00000000-0000-0000-0000-000000000010")
    patient_ids = [
        UUID("00000000-0000-0000-0000-000000000011"),
        UUID("00000000-0000-0000-0000-000000000012"),
    ]
    document = StudyDocument(
        id=document_id,
        study_id="TRIAL-001",
        protocol_id="PROTOCOL-3",
        drug_id="DRUG-KEY",
        site_id="SITE-01",
        study_arm="Arm A",
        document_type="patient_handbook",
        version="1.0",
        document_status="pending_review",
        patient_specific=False,
        original_filename="handbook.pdf",
        storage_key="handbook.pdf",
        size_bytes=100,
    )
    session_stub.documents[document_id] = document
    session_stub.patients = {
        patient_id: _assignment_patient(patient_id) for patient_id in patient_ids
    }

    assigned_response = client.put(
        f"/api/v1/coordinator/study-documents/{document_id}/patients",
        json={"patient_ids": [str(patient_id) for patient_id in patient_ids]},
    )

    assert assigned_response.status_code == 200
    assert {patient["id"] for patient in assigned_response.json()} == {
        str(patient_id) for patient_id in patient_ids
    }
    assert document.patient_specific is True
    assert len(session_stub.assignments) == 2
    listed_response = client.get(
        f"/api/v1/coordinator/study-documents/{document_id}/patients"
    )
    assert listed_response.status_code == 200
    assert {patient["id"] for patient in listed_response.json()} == {
        str(patient_id) for patient_id in patient_ids
    }

    study_wide_response = client.post(
        f"/api/v1/coordinator/study-documents/{document_id}/study-wide"
    )
    assert study_wide_response.status_code == 200
    assert study_wide_response.json()["patient_specific"] is False
    assert session_stub.assignments == []


def test_document_assignment_rejects_patients_with_incompatible_context(
    client: TestClient,
    session_stub: SessionStub,
) -> None:
    document_id = UUID("00000000-0000-0000-0000-000000000020")
    patient_id = UUID("00000000-0000-0000-0000-000000000021")
    session_stub.documents[document_id] = StudyDocument(
        id=document_id,
        study_id="TRIAL-001",
        protocol_id="PROTOCOL-3",
        drug_id="DRUG-KEY",
        site_id="SITE-01",
        study_arm="Arm A",
        document_type="patient_handbook",
        version="1.0",
        document_status="pending_review",
        patient_specific=False,
        original_filename="handbook.pdf",
        storage_key="handbook.pdf",
        size_bytes=100,
    )
    session_stub.patients[patient_id] = _assignment_patient(
        patient_id,
        study_id="OTHER-TRIAL",
    )

    response = client.put(
        f"/api/v1/coordinator/study-documents/{document_id}/patients",
        json={"patient_ids": [str(patient_id)]},
    )

    assert response.status_code == 422
    assert session_stub.documents[document_id].patient_specific is False
    assert session_stub.assignments == []


def test_general_reference_document_can_be_assigned_to_unassigned_patient(
    client: TestClient,
    session_stub: SessionStub,
) -> None:
    document_id = UUID("00000000-0000-0000-0000-000000000030")
    patient_id = UUID("00000000-0000-0000-0000-000000000031")
    session_stub.documents[document_id] = StudyDocument(
        id=document_id,
        study_id="COVID-VACCINE-CDC-DEMO",
        protocol_id="CDC-GENERAL-REFERENCE",
        drug_id="COVID-19 vaccine",
        site_id=None,
        study_arm=None,
        document_type="patient_handbook",
        version="1.0",
        document_status="approved",
        patient_specific=False,
        original_filename="covid-reference.pdf",
        storage_key="covid-reference.pdf",
        size_bytes=100,
    )
    session_stub.patients[patient_id] = _assignment_patient(
        patient_id,
        study_id="COVID-VACCINE-CDC-DEMO",
        protocol_id=None,
        drug_id=None,
        study_arm=None,
        site_id="SITE-01",
    )

    response = client.put(
        f"/api/v1/coordinator/study-documents/{document_id}/patients",
        json={"patient_ids": [str(patient_id)]},
    )

    assert response.status_code == 200
    assert response.json()[0]["id"] == str(patient_id)
    assert session_stub.documents[document_id].patient_specific is True
    assert len(session_stub.assignments) == 1


def test_unassigned_patient_cannot_be_mapped_to_specific_drug_document(
    client: TestClient,
    session_stub: SessionStub,
) -> None:
    document_id = UUID("00000000-0000-0000-0000-000000000040")
    patient_id = UUID("00000000-0000-0000-0000-000000000041")
    session_stub.documents[document_id] = StudyDocument(
        id=document_id,
        study_id="COVID-VACCINE-CDC-DEMO",
        protocol_id="PROTOCOL-3",
        drug_id="COVID-19 vaccine",
        site_id=None,
        study_arm=None,
        document_type="patient_handbook",
        version="1.0",
        document_status="approved",
        patient_specific=False,
        original_filename="specific-reference.pdf",
        storage_key="specific-reference.pdf",
        size_bytes=100,
    )
    session_stub.patients[patient_id] = _assignment_patient(
        patient_id,
        study_id="COVID-VACCINE-CDC-DEMO",
        protocol_id=None,
        drug_id=None,
        study_arm=None,
        site_id="SITE-01",
    )

    response = client.put(
        f"/api/v1/coordinator/study-documents/{document_id}/patients",
        json={"patient_ids": [str(patient_id)]},
    )

    assert response.status_code == 422
    assert session_stub.documents[document_id].patient_specific is False
    assert session_stub.assignments == []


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
