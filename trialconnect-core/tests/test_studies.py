from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from app.database import get_db
from app.main import app
from app.models.coordinator_account import CoordinatorAccount
from app.models.study import Study
from app.services.coordinator_auth import require_coordinator


class StudyResult:
    def __init__(self, studies: list[Study]) -> None:
        self.studies = studies

    def scalars(self) -> StudyResult:
        return self

    def all(self) -> list[Study]:
        return self.studies


class StudySessionStub:
    def __init__(self) -> None:
        self.studies: dict[str, Study] = {}
        self.pending: Study | None = None

    async def execute(self, _query: object) -> StudyResult:
        return StudyResult(sorted(self.studies.values(), key=lambda study: study.name))

    async def get(self, _model: type[Study], study_id: str) -> Study | None:
        return self.studies.get(study_id)

    def add(self, study: Study) -> None:
        self.pending = study

    async def commit(self) -> None:
        if self.pending is not None:
            if self.pending.study_id in self.studies:
                raise IntegrityError("duplicate study", {}, Exception())
            now = datetime.now(UTC)
            self.pending.created_at = now
            self.pending.updated_at = now
            self.studies[self.pending.study_id] = self.pending
            self.pending = None

    async def refresh(self, _study: Study) -> None:
        return None

    async def rollback(self) -> None:
        self.pending = None


@pytest.fixture
def study_session() -> StudySessionStub:
    return StudySessionStub()


@pytest.fixture
def study_client(study_session: StudySessionStub) -> TestClient:
    async def override_get_db():
        yield study_session

    async def override_require_coordinator() -> CoordinatorAccount:
        return CoordinatorAccount(
            id=UUID("00000000-0000-0000-0000-000000000002"),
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


def test_coordinator_can_create_list_and_update_study(study_client: TestClient) -> None:
    create_response = study_client.post(
        "/api/v1/coordinator/studies",
        json={
            "study_id": "TRIAL-2026",
            "name": "Trial 2026",
            "protocol_id": "PROTOCOL-4",
            "description": "Synthetic study record",
        },
    )
    assert create_response.status_code == 201
    assert create_response.json()["study_id"] == "TRIAL-2026"

    list_response = study_client.get("/api/v1/coordinator/studies")
    assert list_response.status_code == 200
    assert [study["study_id"] for study in list_response.json()] == ["TRIAL-2026"]

    update_response = study_client.patch(
        "/api/v1/coordinator/studies/TRIAL-2026",
        json={"name": "Trial 2026 amended", "protocol_id": None},
    )
    assert update_response.status_code == 200
    assert update_response.json()["name"] == "Trial 2026 amended"
    assert update_response.json()["protocol_id"] is None


def test_study_id_and_name_must_not_be_blank(study_client: TestClient) -> None:
    response = study_client.post(
        "/api/v1/coordinator/studies",
        json={"study_id": " ", "name": " "},
    )
    assert response.status_code == 422
