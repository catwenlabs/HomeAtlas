"""Ledger read endpoints: Chart of Accounts, Journal Entries, Trial Balance."""

from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_db
from app.core.enums import JournalEntryStatus, JournalSourceType, LedgerAccountClass
from app.core.pagination import PaginationDep, page_payload
from app.core.responses import success_response
from app.modules.households.dependencies import CurrentHousehold
from app.modules.ledger import service

router = APIRouter(prefix="/ledger", tags=["ledger"])

SessionDep = Annotated[AsyncSession, Depends(get_db)]


@router.get("/accounts")
async def list_ledger_accounts(
    session: SessionDep,
    household: CurrentHousehold,
    pagination: PaginationDep,
    account_class: Annotated[LedgerAccountClass | None, Query()] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> dict[str, Any]:
    items, total = await service.list_ledger_accounts(
        session,
        household,
        pagination,
        account_class=account_class,
        is_active=is_active,
    )
    return success_response(page_payload(items, total, pagination))


@router.get("/entries")
async def list_journal_entries(
    session: SessionDep,
    household: CurrentHousehold,
    pagination: PaginationDep,
    start_date: Annotated[date | None, Query()] = None,
    end_date: Annotated[date | None, Query()] = None,
    source_type: Annotated[JournalSourceType | None, Query()] = None,
    source_id: Annotated[UUID | None, Query()] = None,
    ledger_account_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[JournalEntryStatus | None, Query()] = None,
) -> dict[str, Any]:
    items, total = await service.list_journal_entries(
        session,
        household,
        pagination,
        start_date=start_date,
        end_date=end_date,
        source_type=source_type,
        source_id=source_id,
        ledger_account_id=ledger_account_id,
        status=status,
    )
    return success_response(page_payload(items, total, pagination))


@router.get("/entries/{entry_id}")
async def get_journal_entry(
    entry_id: UUID,
    session: SessionDep,
    household: CurrentHousehold,
) -> dict[str, Any]:
    entry = await service.get_journal_entry(session, household.id, entry_id)
    return success_response(entry)


@router.get("/trial-balance")
async def get_trial_balance(
    session: SessionDep,
    household: CurrentHousehold,
    as_of: Annotated[date | None, Query()] = None,
) -> dict[str, Any]:
    result = await service.trial_balance(session, household, as_of=as_of)
    return success_response(result)
