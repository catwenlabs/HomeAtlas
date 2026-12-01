"""Chart of Accounts helpers: system accounts and business-entity bindings."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import exists, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import (
    AccountType,
    CategoryType,
    LedgerAccountClass,
    NormalBalance,
    SystemLedgerRole,
)
from app.modules.accounts.models import Account
from app.modules.categories.defaults import (
    FINANCIAL_FEE_NAME,
    INVESTMENT_INCOME_NAME,
    INVESTMENT_LOSS_NAME,
)
from app.modules.categories.models import Category
from app.modules.ledger.models import JournalEntryLine, LedgerAccount
from app.modules.loans.models import Loan


@dataclass(frozen=True)
class SystemAccountSpec:
    role: SystemLedgerRole
    code: str
    name: str
    account_class: LedgerAccountClass
    normal_balance: NormalBalance


SYSTEM_ACCOUNT_SPECS: tuple[SystemAccountSpec, ...] = (
    SystemAccountSpec(
        SystemLedgerRole.OPENING_BALANCE_EQUITY,
        "3001",
        "期初余额权益",
        LedgerAccountClass.EQUITY,
        NormalBalance.CREDIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.LOAN_WRITEOFF_EQUITY,
        "3002",
        "贷款核销权益",
        LedgerAccountClass.EQUITY,
        NormalBalance.CREDIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.INVESTMENT_REALIZED_GAIN,
        "4101",
        INVESTMENT_INCOME_NAME,
        LedgerAccountClass.INCOME,
        NormalBalance.CREDIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.FX_GAIN,
        "4102",
        "汇兑收益",
        LedgerAccountClass.INCOME,
        NormalBalance.CREDIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.UNCATEGORIZED_INCOME,
        "4999",
        "未分类收入",
        LedgerAccountClass.INCOME,
        NormalBalance.CREDIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.TRANSFER_FEE_EXPENSE,
        "5101",
        FINANCIAL_FEE_NAME,
        LedgerAccountClass.EXPENSE,
        NormalBalance.DEBIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.LOAN_INTEREST_EXPENSE,
        "5102",
        "贷款利息支出",
        LedgerAccountClass.EXPENSE,
        NormalBalance.DEBIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.INVESTMENT_REALIZED_LOSS,
        "5103",
        INVESTMENT_LOSS_NAME,
        LedgerAccountClass.EXPENSE,
        NormalBalance.DEBIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.FX_LOSS,
        "5104",
        "汇兑损失",
        LedgerAccountClass.EXPENSE,
        NormalBalance.DEBIT,
    ),
    SystemAccountSpec(
        SystemLedgerRole.UNCATEGORIZED_EXPENSE,
        "5999",
        "未分类支出",
        LedgerAccountClass.EXPENSE,
        NormalBalance.DEBIT,
    ),
)

BUILTIN_CATEGORY_ROLE_MAP: dict[tuple[str, str], SystemLedgerRole] = {
    (FINANCIAL_FEE_NAME, CategoryType.EXPENSE.value): SystemLedgerRole.TRANSFER_FEE_EXPENSE,
    (INVESTMENT_INCOME_NAME, CategoryType.INCOME.value): SystemLedgerRole.INVESTMENT_REALIZED_GAIN,
    (INVESTMENT_LOSS_NAME, CategoryType.EXPENSE.value): SystemLedgerRole.INVESTMENT_REALIZED_LOSS,
}


def account_classification(account_type: str) -> tuple[str, str, str]:
    """Return (account_class, normal_balance, code_prefix) for core.accounts.account_type."""
    if account_type == AccountType.CREDIT.value:
        return LedgerAccountClass.LIABILITY.value, NormalBalance.CREDIT.value, "2001"
    if account_type == AccountType.INVESTMENT.value:
        return LedgerAccountClass.ASSET.value, NormalBalance.DEBIT.value, "1101"
    return LedgerAccountClass.ASSET.value, NormalBalance.DEBIT.value, "1001"


def category_classification(category_type: str) -> tuple[str, str, str]:
    """Return (account_class, normal_balance, code_prefix) for finance.categories.category_type."""
    if category_type == CategoryType.INCOME.value:
        return LedgerAccountClass.INCOME.value, NormalBalance.CREDIT.value, "4201"
    return LedgerAccountClass.EXPENSE.value, NormalBalance.DEBIT.value, "5201"


async def next_ledger_account_code(session: AsyncSession, prefix: str) -> str:
    result = await session.execute(text("SELECT nextval('ledger.ledger_account_code_seq')"))
    seq = int(result.scalar_one())
    return f"{prefix}-{seq:04d}"


async def ensure_system_ledger_accounts(
    session: AsyncSession, household_id: UUID
) -> dict[SystemLedgerRole, LedgerAccount]:
    """Ensure all 10 built-in system ledger accounts exist for a household."""
    existing_rows = list(
        (
            await session.scalars(
                select(LedgerAccount).where(
                    LedgerAccount.household_id == household_id,
                    LedgerAccount.system_role.is_not(None),
                )
            )
        ).all()
    )
    by_role: dict[SystemLedgerRole, LedgerAccount] = {}
    for row in existing_rows:
        if row.system_role is not None:
            try:
                by_role[SystemLedgerRole(row.system_role)] = row
            except ValueError:  # pragma: no cover - defensive
                continue

    created = False
    for spec in SYSTEM_ACCOUNT_SPECS:
        if spec.role in by_role:
            continue
        account = LedgerAccount(
            household_id=household_id,
            code=spec.code,
            name=spec.name,
            account_class=spec.account_class.value,
            normal_balance=spec.normal_balance.value,
            parent_id=None,
            system_role=spec.role.value,
            is_system=True,
            is_active=True,
        )
        session.add(account)
        by_role[spec.role] = account
        created = True

    if created:
        await session.flush()
    return by_role


async def get_system_ledger_account(
    session: AsyncSession, household_id: UUID, role: SystemLedgerRole
) -> LedgerAccount:
    """Fetch a household's system ledger account by role, creating defaults if missing."""
    account = await session.scalar(
        select(LedgerAccount).where(
            LedgerAccount.household_id == household_id,
            LedgerAccount.system_role == role.value,
        )
    )
    if account is None:
        accounts = await ensure_system_ledger_accounts(session, household_id)
        return accounts[role]
    return account


async def has_journal_lines(session: AsyncSession, ledger_account_id: UUID) -> bool:
    return bool(
        await session.scalar(
            select(exists().where(JournalEntryLine.ledger_account_id == ledger_account_id))
        )
    )


async def create_ledger_account_for_account_fields(
    session: AsyncSession,
    *,
    household_id: UUID,
    name: str,
    account_type: str,
    is_active: bool = True,
) -> LedgerAccount:
    account_class, normal_balance, prefix = account_classification(account_type.strip())
    code = await next_ledger_account_code(session, prefix)
    ledger_account = LedgerAccount(
        household_id=household_id,
        code=code,
        name=name,
        account_class=account_class,
        normal_balance=normal_balance,
        parent_id=None,
        system_role=None,
        is_system=False,
        is_active=is_active,
    )
    session.add(ledger_account)
    await session.flush()
    return ledger_account


async def create_ledger_account_for_account(
    session: AsyncSession, account: Account
) -> LedgerAccount:
    ledger_account = await create_ledger_account_for_account_fields(
        session,
        household_id=account.household_id,
        name=account.name,
        account_type=str(account.account_type),
        is_active=account.is_active,
    )
    account.ledger_account_id = ledger_account.id
    return ledger_account


async def sync_ledger_account_for_account(session: AsyncSession, account: Account) -> None:
    if account.ledger_account_id is None:
        return
    ledger_account = await session.get(LedgerAccount, account.ledger_account_id)
    if ledger_account is None:
        return
    account_class, normal_balance, _ = account_classification(str(account.account_type).strip())
    ledger_account.name = account.name
    ledger_account.is_active = account.is_active
    ledger_account.account_class = account_class
    ledger_account.normal_balance = normal_balance


async def resolve_or_create_ledger_account_for_category(
    session: AsyncSession,
    *,
    household_id: UUID,
    name: str,
    category_type: str,
    parent_id: UUID | None = None,
    is_active: bool = True,
    exclude_category_id: UUID | None = None,
) -> LedgerAccount:
    """Bind built-in system categories to their system LedgerAccount, or create a new one."""
    role = BUILTIN_CATEGORY_ROLE_MAP.get((name, category_type))
    if role is not None and parent_id is None:
        system_account = await get_system_ledger_account(session, household_id, role)
        stmt = select(Category.id).where(
            Category.household_id == household_id,
            Category.ledger_account_id == system_account.id,
        )
        if exclude_category_id is not None:
            stmt = stmt.where(Category.id != exclude_category_id)
        if await session.scalar(stmt) is None:
            return system_account

    parent_ledger_id: UUID | None = None
    if parent_id is not None:
        parent = await session.get(Category, parent_id)
        if parent is not None:
            parent_ledger_id = parent.ledger_account_id

    account_class, normal_balance, prefix = category_classification(category_type)
    code = await next_ledger_account_code(session, prefix)
    ledger_account = LedgerAccount(
        household_id=household_id,
        code=code,
        name=name,
        account_class=account_class,
        normal_balance=normal_balance,
        parent_id=parent_ledger_id,
        system_role=None,
        is_system=False,
        is_active=is_active,
    )
    session.add(ledger_account)
    await session.flush()
    return ledger_account


async def create_or_bind_ledger_account_for_category(
    session: AsyncSession, category: Category
) -> LedgerAccount:
    ledger_account = await resolve_or_create_ledger_account_for_category(
        session,
        household_id=category.household_id,
        name=category.name,
        category_type=category.category_type,
        parent_id=category.parent_id,
        is_active=category.is_active,
        exclude_category_id=category.id,
    )
    category.ledger_account_id = ledger_account.id
    return ledger_account


async def create_ledger_account_for_loan_fields(
    session: AsyncSession,
    *,
    household_id: UUID,
    name: str,
) -> LedgerAccount:
    code = await next_ledger_account_code(session, "2101")
    ledger_account = LedgerAccount(
        household_id=household_id,
        code=code,
        name=name,
        account_class=LedgerAccountClass.LIABILITY.value,
        normal_balance=NormalBalance.CREDIT.value,
        parent_id=None,
        system_role=None,
        is_system=False,
        is_active=True,
    )
    session.add(ledger_account)
    await session.flush()
    return ledger_account


async def create_ledger_account_for_loan(session: AsyncSession, loan: Loan) -> LedgerAccount:
    ledger_account = await create_ledger_account_for_loan_fields(
        session, household_id=loan.household_id, name=loan.name
    )
    loan.ledger_account_id = ledger_account.id
    return ledger_account
