from __future__ import annotations

import re
import uuid
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Annotated

import structlog
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import ValidationError
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.models.coordinator_account import CoordinatorAccount
from app.models.participant import Patient
from app.models.study_document import StudyDocument
from app.models.study_document_patient import StudyDocumentPatient
from app.schemas.study_document import (
    StudyDocumentPatientAssignmentUpdate,
    StudyDocumentPatientRead,
    StudyDocumentRead,
    StudyDocumentUpload,
)
from app.services.coordinator_auth import require_coordinator

router = APIRouter(prefix="/coordinator/study-documents", tags=["study documents"])
logger = structlog.get_logger("study_documents")
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024
DOCUMENT_TYPES = {
    "study_protocol",
    "protocol_amendment",
    "informed_consent_form",
    "investigator_brochure",
    "patient_handbook",
    "visit_schedule",
    "patient_faq",
    "site_instructions",
    "sop",
    "other",
}


def _safe_filename(filename: str | None) -> str:
    if not filename:
        return "study-document.pdf"
    basename = re.split(r"[\\/]", filename)[-1]
    sanitized = re.sub(r"[\r\n\x00]", "", basename).strip()
    return sanitized[:255] or "study-document.pdf"


@router.get("", response_model=list[StudyDocumentRead])
async def list_study_documents(
    study_id: str | None = None,
    drug_id: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> list[StudyDocument]:
    query = select(StudyDocument)
    if study_id:
        query = query.where(StudyDocument.study_id == study_id)
    if drug_id:
        query = query.where(StudyDocument.drug_id == drug_id)
    query = query.order_by(StudyDocument.created_at.desc()).limit(limit).offset(offset)
    result = await session.execute(query)
    return list(result.scalars().all())


@router.post("", response_model=StudyDocumentRead, status_code=status.HTTP_201_CREATED)
async def upload_study_document(
    file: Annotated[UploadFile, File()],
    study_id: Annotated[str, Form(min_length=1, max_length=64)],
    drug_id: Annotated[str, Form(min_length=1, max_length=128)],
    document_type: Annotated[str, Form(min_length=1, max_length=64)],
    version: Annotated[str, Form(min_length=1, max_length=64)],
    protocol_id: Annotated[str | None, Form(max_length=64)] = None,
    site_id: Annotated[str | None, Form(max_length=64)] = None,
    study_arm: Annotated[str | None, Form(max_length=128)] = None,
    effective_from: Annotated[date | None, Form()] = None,
    effective_to: Annotated[date | None, Form()] = None,
    coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> StudyDocument:
    try:
        metadata_form = StudyDocumentUpload(
            study_id=study_id,
            protocol_id=protocol_id,
            drug_id=drug_id,
            site_id=site_id,
            study_arm=study_arm,
            document_type=document_type,
            version=version,
            effective_from=effective_from,
            effective_to=effective_to,
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="Invalid study document metadata.") from exc
    filename = _safe_filename(file.filename)
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=415, detail="Only PDF documents are accepted.")
    if metadata_form.document_type not in DOCUMENT_TYPES:
        raise HTTPException(status_code=422, detail="Select a supported document type.")

    document_id = uuid.uuid4()
    storage_root = Path(settings.STUDY_DOCUMENT_STORAGE_PATH)
    destination = storage_root / f"{document_id}.pdf"
    total_bytes = 0
    header = bytearray()
    try:
        storage_root.mkdir(parents=True, exist_ok=True)
        with destination.open("xb") as stored_file:
            while chunk := await file.read(CHUNK_SIZE):
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail="PDF exceeds the 20 MiB upload limit.",
                    )
                if len(header) < 5:
                    header.extend(chunk[: 5 - len(header)])
                stored_file.write(chunk)
    except HTTPException:
        destination.unlink(missing_ok=True)
        raise
    except OSError as exc:
        logger.error("study_document_storage_failed", error_type=type(exc).__name__)
        destination.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Could not store the uploaded document.") from exc
    finally:
        await file.close()

    if total_bytes == 0 or not header.startswith(b"%PDF-"):
        destination.unlink(missing_ok=True)
        raise HTTPException(status_code=415, detail="The uploaded file is not a valid PDF.")
    try:
        pdf_reader = PdfReader(destination, strict=True)
        if pdf_reader.is_encrypted or not pdf_reader.pages:
            destination.unlink(missing_ok=True)
            raise HTTPException(status_code=415, detail="The PDF must be readable and must not be encrypted.")
    except (OSError, PdfReadError, ValueError) as exc:
        destination.unlink(missing_ok=True)
        raise HTTPException(status_code=415, detail="The uploaded PDF could not be read.") from exc

    document = StudyDocument(
        id=document_id,
        study_id=metadata_form.study_id,
        protocol_id=metadata_form.protocol_id,
        drug_id=metadata_form.drug_id,
        site_id=metadata_form.site_id,
        study_arm=metadata_form.study_arm,
        document_type=metadata_form.document_type,
        version=metadata_form.version,
        document_status="pending_review",
        patient_specific=False,
        effective_from=metadata_form.effective_from,
        effective_to=metadata_form.effective_to,
        original_filename=filename,
        storage_key=f"{document_id}.pdf",
        size_bytes=total_bytes,
        uploaded_by=coordinator.id,
        created_at=datetime.now(UTC),
    )
    session.add(document)
    try:
        await session.commit()
    except SQLAlchemyError as exc:
        await session.rollback()
        destination.unlink(missing_ok=True)
        logger.error("study_document_catalog_write_failed", error_type=type(exc).__name__)
        raise HTTPException(status_code=500, detail="Could not save the document catalog entry.") from exc

    logger.info(
        "study_document_uploaded",
        document_id=str(document.id),
        study_id=document.study_id,
        drug_id=document.drug_id,
        coordinator_id=str(coordinator.id),
        size_bytes=total_bytes,
    )
    return document


@router.get("/{document_id}/file")
async def download_study_document(
    document_id: uuid.UUID,
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> FileResponse:
    document = await session.get(StudyDocument, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Study document not found.")
    storage_root = Path(settings.STUDY_DOCUMENT_STORAGE_PATH).resolve()
    file_path = (storage_root / document.storage_key).resolve()
    if file_path.parent != storage_root or not file_path.is_file():
        logger.error("study_document_file_missing", document_id=str(document.id))
        raise HTTPException(status_code=404, detail="The stored study document is unavailable.")
    return FileResponse(
        file_path,
        media_type="application/pdf",
        filename=document.original_filename,
    )


@router.get(
    "/{document_id}/patients",
    response_model=list[StudyDocumentPatientRead],
)
async def list_study_document_patients(
    document_id: uuid.UUID,
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> list[Patient]:
    document = await session.get(StudyDocument, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Study document not found.")
    result = await session.execute(
        select(Patient)
        .join(StudyDocumentPatient, StudyDocumentPatient.patient_id == Patient.id)
        .where(StudyDocumentPatient.document_id == document_id)
        .order_by(Patient.family_name, Patient.given_name)
    )
    return list(result.scalars().all())


@router.put(
    "/{document_id}/patients",
    response_model=list[StudyDocumentPatientRead],
)
async def assign_study_document_patients(
    document_id: uuid.UUID,
    assignment: StudyDocumentPatientAssignmentUpdate,
    coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> list[Patient]:
    document = await session.get(StudyDocument, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Study document not found.")
    result = await session.execute(
        select(Patient).where(Patient.id.in_(assignment.patient_ids))
    )
    patients = list(result.scalars().all())
    if len(patients) != len(assignment.patient_ids):
        raise HTTPException(status_code=422, detail="One or more patients were not found.")
    incompatible_patients = [
        patient
        for patient in patients
        if patient.study_id != document.study_id
        or (
            patient.drug_id != document.drug_id
            and not (
                patient.drug_id is None
                and document.protocol_id == "CDC-GENERAL-REFERENCE"
            )
        )
        or (
            document.protocol_id is not None
            and document.protocol_id != "CDC-GENERAL-REFERENCE"
            and patient.protocol_id != document.protocol_id
        )
        or (document.site_id is not None and patient.site_id != document.site_id)
        or (document.study_arm is not None and patient.study_arm != document.study_arm)
    ]
    if incompatible_patients:
        raise HTTPException(
            status_code=422,
            detail="All assigned patients must match the document's study, drug, and optional protocol, site, and arm.",
        )

    await session.execute(
        delete(StudyDocumentPatient).where(
            StudyDocumentPatient.document_id == document_id
        )
    )
    session.add_all(
        [
            StudyDocumentPatient(
                document_id=document_id,
                patient_id=patient.id,
                assigned_by=coordinator.id,
            )
            for patient in patients
        ]
    )
    document.patient_specific = True
    try:
        await session.commit()
    except SQLAlchemyError as exc:
        await session.rollback()
        logger.error(
            "study_document_patient_assignment_failed",
            document_id=str(document_id),
            error_type=type(exc).__name__,
        )
        raise HTTPException(status_code=500, detail="Could not save patient assignments.") from exc
    return patients


@router.post("/{document_id}/study-wide", response_model=StudyDocumentRead)
async def make_study_document_study_wide(
    document_id: uuid.UUID,
    _coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> StudyDocument:
    document = await session.get(StudyDocument, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Study document not found.")
    await session.execute(
        delete(StudyDocumentPatient).where(
            StudyDocumentPatient.document_id == document_id
        )
    )
    document.patient_specific = False
    try:
        await session.commit()
    except SQLAlchemyError as exc:
        await session.rollback()
        logger.error(
            "study_document_scope_update_failed",
            document_id=str(document_id),
            error_type=type(exc).__name__,
        )
        raise HTTPException(status_code=500, detail="Could not update document scope.") from exc
    await session.refresh(document)
    return document


@router.post("/{document_id}/approve", response_model=StudyDocumentRead)
async def approve_study_document(
    document_id: uuid.UUID,
    coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> StudyDocument:
    document = await session.get(StudyDocument, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Study document not found.")
    if document.document_status != "pending_review":
        raise HTTPException(
            status_code=409,
            detail="Only documents pending review can be approved.",
        )
    document.document_status = "approved"
    document.approved_by = coordinator.id
    document.approved_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(document)
    logger.info(
        "study_document_approved",
        document_id=str(document.id),
        study_id=document.study_id,
        drug_id=document.drug_id,
        coordinator_id=str(coordinator.id),
    )
    return document
