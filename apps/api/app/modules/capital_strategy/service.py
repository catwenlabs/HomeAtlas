"""Persistence service for finance.capital_strategies."""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError
from app.core.pagination import Pagination
from app.modules.audit.service import write_audit
from app.modules.capital_strategy.models import CapitalStrategy
from app.modules.capital_strategy.schemas import (
    CapitalStrategyCreate,
    CapitalStrategyUpdate,
)
from app.modules.households.models import Household


async def list_strategies(
    session: AsyncSession,
    household: Household,
    pagination: Pagination,
) -> tuple[list[CapitalStrategy], int]:
    base = select(CapitalStrategy).where(CapitalStrategy.household_id == household.id)
    total = int(
        (await session.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    )
    rows = (
        (
            await session.execute(
                base.order_by(CapitalStrategy.updated_at.desc())
                .offset(pagination.offset)
                .limit(pagination.page_size)
            )
        )
        .scalars()
        .all()
    )
    return list(rows), total


async def get_strategy(
    session: AsyncSession,
    household_id: UUID,
    strategy_id: UUID,
) -> CapitalStrategy:
    strategy = await session.scalar(
        select(CapitalStrategy).where(
            CapitalStrategy.id == strategy_id,
            CapitalStrategy.household_id == household_id,
        )
    )
    if strategy is None:
        raise NotFoundError("Capital strategy not found", error_code="CAPITAL_STRATEGY_NOT_FOUND")
    return strategy


async def create_strategy(
    session: AsyncSession,
    household: Household,
    payload: CapitalStrategyCreate,
) -> CapitalStrategy:
    strategy = CapitalStrategy(
        household_id=household.id,
        name=payload.name.strip(),
        description=payload.description,
        scenarios=[sc.model_dump(mode="json", by_alias=True) for sc in payload.scenarios],
    )
    session.add(strategy)
    await session.flush()

    write_audit(
        session,
        household_id=household.id,
        action="capital_strategy.create",
        entity_type="capital_strategy",
        entity_id=strategy.id,
        after=strategy.to_audit_dict(),
    )
    await session.commit()
    await session.refresh(strategy)
    return strategy


async def update_strategy(
    session: AsyncSession,
    household: Household,
    strategy_id: UUID,
    payload: CapitalStrategyUpdate,
) -> CapitalStrategy:
    strategy = await get_strategy(session, household.id, strategy_id)
    before = strategy.to_audit_dict()

    if payload.name is not None:
        strategy.name = payload.name.strip()
    if payload.description is not None:
        strategy.description = payload.description
    if payload.scenarios is not None:
        strategy.scenarios = [sc.model_dump(mode="json", by_alias=True) for sc in payload.scenarios]

    write_audit(
        session,
        household_id=household.id,
        action="capital_strategy.update",
        entity_type="capital_strategy",
        entity_id=strategy.id,
        before=before,
        after=strategy.to_audit_dict(),
    )
    await session.commit()
    await session.refresh(strategy)
    return strategy


async def delete_strategy(
    session: AsyncSession,
    household: Household,
    strategy_id: UUID,
) -> None:
    strategy = await get_strategy(session, household.id, strategy_id)
    before = strategy.to_audit_dict()

    write_audit(
        session,
        household_id=household.id,
        action="capital_strategy.delete",
        entity_type="capital_strategy",
        entity_id=strategy.id,
        before=before,
    )
    await session.delete(strategy)
    await session.commit()
