"""Import every ORM model so Base.metadata is complete for Alembic autogenerate."""

from app.modules.accounts.models import Account, AccountBalance
from app.modules.assets.models import NetWorthSnapshot
from app.modules.audit.models import AuditLog
from app.modules.auth.models import User
from app.modules.capital_strategy.models import CapitalStrategy
from app.modules.categories.models import Category
from app.modules.currencies.models import Currency
from app.modules.exchange_rates.models import ExchangeRate
from app.modules.households.models import Household
from app.modules.imports.models import ImportBatch, ImportRow
from app.modules.investments.models import (
    Holding,
    HoldingNote,
    Investment,
    InvestmentTag,
    InvestmentTagLink,
    InvestmentTransfer,
    Trade,
)
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount
from app.modules.loans.models import Loan, LoanRepayment
from app.modules.transactions.models import Transaction
from app.modules.transfers.models import Transfer

__all__ = [
    "Account",
    "AccountBalance",
    "AuditLog",
    "CapitalStrategy",
    "Category",
    "Currency",
    "ExchangeRate",
    "Holding",
    "HoldingNote",
    "Household",
    "ImportBatch",
    "ImportRow",
    "Investment",
    "InvestmentTag",
    "InvestmentTagLink",
    "InvestmentTransfer",
    "JournalEntry",
    "JournalEntryLine",
    "LedgerAccount",
    "Loan",
    "LoanRepayment",
    "NetWorthSnapshot",
    "Trade",
    "Transaction",
    "Transfer",
    "User",
]
