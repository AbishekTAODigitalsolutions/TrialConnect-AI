from __future__ import annotations

import structlog
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.coordinator_account import CoordinatorAccount
from app.schemas.coordinator_assistant import (
    CoordinatorAssistantQuestion,
    CoordinatorAssistantReply,
)
from app.services.coordinator_assistant import generate_coordinator_assistant_reply
from app.services.study_faq import AssistantConfigurationError, AssistantProviderError
from app.services.coordinator_auth import require_coordinator

router = APIRouter(prefix="/coordinator/assistant", tags=["coordinator assistant"])
logger = structlog.get_logger("coordinator_assistant")


@router.post("/chat", response_model=CoordinatorAssistantReply)
async def coordinator_assistant_chat(
    request: CoordinatorAssistantQuestion,
    coordinator: CoordinatorAccount = Depends(require_coordinator),
    session: AsyncSession = Depends(get_db),
) -> CoordinatorAssistantReply:
    try:
        reply = await generate_coordinator_assistant_reply(request, session)
    except AssistantConfigurationError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except AssistantProviderError as exc:
        logger.warning(
            "coordinator_assistant_request_failed",
            coordinator_id=str(coordinator.id),
            error_type=type(exc).__name__,
        )
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    logger.info(
        "coordinator_assistant_answered",
        coordinator_id=str(coordinator.id),
        study_id=request.study_id,
        document_source_count=len(reply.document_sources),
        web_source_count=len(reply.web_sources),
    )
    return reply
