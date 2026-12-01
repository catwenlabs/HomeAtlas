"""Loan endpoints (asset-design section 6.4; double-entry Phase 4)."""

import uuid
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_db
from app.core.pagination import PaginationDep, page_payload
from app.core.responses import success_response
from app.modules.households.dependencies import CurrentHousehold
from app.modules.loans import service
from app.modules.loans.models import Loan, LoanRepayment
from app.modules.loans.schemas import (
    LoanCreate,
    LoanRead,
    LoanRepaymentCreate,
    LoanRepaymentRead,
    LoanRepaymentReverse,
    LoanSettle,
    LoanUpdate,
)

router = APIRouter(prefix="/loans", tags=["loans"])

SessionDep = Annotated[AsyncSession, Depends(get_db)]


def _loan(loan: Loan, *, remaining_principal: Decimal | None = None) -> dict[str, Any]:
    read = LoanRead.model_validate(loan)
    rem = remaining_principal if remaining_principal is not None else loan.remaining_principal
    read.remaining_principal = rem
    data = read.model_dump(mode="json")
    data["daily_interest"] = str(service.daily_interest(loan, remaining_principal=rem))
    return data


def _repayment(repayment: LoanRepayment) -> dict[str, Any]:
    return LoanRepaymentRead.model_validate(repayment).model_dump(mode="json")


@router.get("")
async def list_loans(
    session: SessionDep,
    household: CurrentHousehold,
    pagination: PaginationDep,
    status_filter: Annotated[str | None, Query(alias="status")] = None,
) -> dict[str, Any]:
    loans, total = await service.list_loans(session, household, pagination, status=status_filter)
    remaining_map = await service.derived_remaining_map(session, loans)
    return success_response(
        page_payload(
            [_loan(loan, remaining_principal=remaining_map[loan.id]) for loan in loans],
            total,
            pagination,
        )
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_loan(
    session: SessionDep,
    household: CurrentHousehold,
    payload: LoanCreate,
) -> dict[str, Any]:
    loan = await service.create_loan(session, household, payload)
    remaining_map = await service.derived_remaining_map(session, [loan])
    return success_response(_loan(loan, remaining_principal=remaining_map[loan.id]))


@router.get("/{loan_id}")
async def get_loan(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
) -> dict[str, Any]:
    loan = await service.get_loan(session, household.id, loan_id)
    remaining_map = await service.derived_remaining_map(session, [loan])
    return success_response(_loan(loan, remaining_principal=remaining_map[loan.id]))


@router.put("/{loan_id}")
async def update_loan(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
    payload: LoanUpdate,
) -> dict[str, Any]:
    loan = await service.update_loan(session, household, loan_id, payload)
    remaining_map = await service.derived_remaining_map(session, [loan])
    return success_response(_loan(loan, remaining_principal=remaining_map[loan.id]))


@router.delete("/{loan_id}")
async def delete_loan(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
) -> dict[str, Any]:
    await service.delete_loan(session, household, loan_id)
    return success_response(message="Loan deleted")


@router.post("/{loan_id}/settle")
async def settle_loan(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
    payload: LoanSettle,
) -> dict[str, Any]:
    loan = await service.settle_loan(session, household, loan_id, payload)
    remaining_map = await service.derived_remaining_map(session, [loan])
    return success_response(_loan(loan, remaining_principal=remaining_map[loan.id]))


@router.get("/{loan_id}/repayments")
async def list_loan_repayments(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
    pagination: PaginationDep,
) -> dict[str, Any]:
    items, total = await service.list_loan_repayments(session, household, loan_id, pagination)
    return success_response(page_payload([_repayment(item) for item in items], total, pagination))


@router.post("/{loan_id}/repayments", status_code=status.HTTP_201_CREATED)
async def repay_loan(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
    payload: LoanRepaymentCreate,
) -> dict[str, Any]:
    repayment = await service.repay_loan(session, household, loan_id, payload)
    return success_response(_repayment(repayment))


@router.post("/{loan_id}/repayments/{repayment_id}/reverse", status_code=status.HTTP_201_CREATED)
async def reverse_loan_repayment(
    session: SessionDep,
    household: CurrentHousehold,
    loan_id: uuid.UUID,
    repayment_id: uuid.UUID,
    payload: Annotated[LoanRepaymentReverse | None, Body()] = None,
) -> dict[str, Any]:
    repayment = await service.reverse_loan_repayment(
        session, household, loan_id, repayment_id, payload or LoanRepaymentReverse()
    )
    return success_response(_repayment(repayment))
