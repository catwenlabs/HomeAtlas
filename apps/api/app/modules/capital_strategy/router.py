"""Capital Strategy Lab persistence endpoints (/api/v1/capital-strategies)."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_db
from app.core.pagination import PaginationDep, page_payload
from app.core.responses import success_response
from app.modules.capital_strategy import service
from app.modules.capital_strategy.models import CapitalStrategy
from app.modules.capital_strategy.schemas import (
    CapitalStrategyCreate,
    CapitalStrategyRead,
    CapitalStrategyUpdate,
)
from app.modules.households.dependencies import CurrentHousehold

router = APIRouter(prefix="/capital-strategies", tags=["capital-strategies"])

SessionDep = Annotated[AsyncSession, Depends(get_db)]


def _serialize(strategy: CapitalStrategy) -> dict[str, Any]:
    return CapitalStrategyRead.model_validate(strategy).model_dump(mode="json", by_alias=True)


@router.get("")
async def list_strategies(
    session: SessionDep,
    household: CurrentHousehold,
    pagination: PaginationDep,
) -> dict[str, Any]:
    rows, total = await service.list_strategies(session, household, pagination)
    return success_response(page_payload([_serialize(row) for row in rows], total, pagination))


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_strategy(
    session: SessionDep,
    household: CurrentHousehold,
    payload: CapitalStrategyCreate,
) -> dict[str, Any]:
    strategy = await service.create_strategy(session, household, payload)
    return success_response(_serialize(strategy))


@router.get("/{strategy_id}")
async def get_strategy(
    session: SessionDep,
    household: CurrentHousehold,
    strategy_id: uuid.UUID,
) -> dict[str, Any]:
    strategy = await service.get_strategy(session, household.id, strategy_id)
    return success_response(_serialize(strategy))


@router.put("/{strategy_id}")
async def update_strategy(
    session: SessionDep,
    household: CurrentHousehold,
    strategy_id: uuid.UUID,
    payload: CapitalStrategyUpdate,
) -> dict[str, Any]:
    strategy = await service.update_strategy(session, household, strategy_id, payload)
    return success_response(_serialize(strategy))


@router.delete("/{strategy_id}")
async def delete_strategy(
    session: SessionDep,
    household: CurrentHousehold,
    strategy_id: uuid.UUID,
) -> dict[str, Any]:
    await service.delete_strategy(session, household, strategy_id)
    return success_response(message="Capital strategy deleted")
