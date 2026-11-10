from __future__ import annotations

import structlog
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.coordinator_account import CoordinatorAccount
from app.models.study import Study
from app.schemas.study import StudyCreate, StudyRead, StudyUpdate
from app.services.coordinator_auth import require_coordinator

router = APIRouter(prefix="/coordinator/studies", tags=["studies"])
audit_logger = structlog.get_logger("audit")


@router.get("", response_model=list[StudyRead])
async def list_studies(
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> list[Study]:
    result = await session.execute(select(Study).order_by(Study.name, Study.study_id))
    studies = list(result.scalars().all())
    audit_logger.info("study_listed", count=len(studies))
    return studies


@router.post("", response_model=StudyRead, status_code=201)
async def create_study(
    study_data: StudyCreate,
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> Study:
    study = Study(**study_data.model_dump())
    session.add(study)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(status_code=409, detail="A study with this ID already exists.") from exc
    await session.refresh(study)
    audit_logger.info("study_created", study_id=study.study_id)
    return study


@router.patch("/{study_id}", response_model=StudyRead)
async def update_study(
    study_id: str,
    study_data: StudyUpdate,
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> Study:
    study = await session.get(Study, study_id)
    if study is None:
        raise HTTPException(status_code=404, detail="Study not found.")
    for field, value in study_data.model_dump(exclude_unset=True).items():
        setattr(study, field, value)
    await session.commit()
    await session.refresh(study)
    audit_logger.info("study_updated", study_id=study.study_id)
    return study
