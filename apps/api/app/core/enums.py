"""Shared business enumerations (spec v1.3 section 4)."""

from enum import StrEnum


class AccountType(StrEnum):
    BANK = "bank"
    CASH = "cash"
    WALLET = "wallet"
    OTHER = "other"
    CREDIT = "credit"
    INVESTMENT = "investment"


class Liquidity(StrEnum):
    """Withdrawal speed for accounts and investments (asset-design 4.2)."""

    NONE = "none"
    T0 = "T0"
    T1 = "T1"
    T2 = "T2"
    T3 = "T3"


class ExchangeRateSource(StrEnum):
    MANUAL = "manual"
    IMPORT = "import"
    SYSTEM = "system"


class InvestmentType(StrEnum):
    FIXED = "fixed"
    DAILY = "daily"
    FUND = "fund"
    CASH = "cash"
    STOCK = "stock"
    BOND = "bond"
    OTHER = "other"


class InvestmentStatus(StrEnum):
    ACTIVE = "active"
    REDEEMED = "redeemed"


class InvestmentLinkDirection(StrEnum):
    FUND = "fund"
    REDEEM = "redeem"


class Market(StrEnum):
    """Quote markets mapped to their settlement currency."""

    SH = "SH"
    SZ = "SZ"
    HK = "HK"
    US = "US"


class LoanStatus(StrEnum):
    ACTIVE = "active"
    SETTLED = "settled"


class RepaymentType(StrEnum):
    MONTHLY_INTEREST = "monthly_interest"
    ONE_TIME = "one_time"


class CategoryType(StrEnum):
    INCOME = "income"
    EXPENSE = "expense"


class TransactionType(StrEnum):
    INCOME = "income"
    EXPENSE = "expense"
    OPENING_BALANCE = "opening_balance"


class TransactionStatus(StrEnum):
    DRAFT = "draft"
    CONFIRMED = "confirmed"
    REVERSED = "reversed"


class TransactionSource(StrEnum):
    MANUAL = "manual"
    SYSTEM = "system"
    IMPORT = "import"


class BalanceSource(StrEnum):
    MANUAL = "manual"
    BANK = "bank"


class SortOrder(StrEnum):
    ASC = "asc"
    DESC = "desc"


class LedgerAccountClass(StrEnum):
    ASSET = "asset"
    LIABILITY = "liability"
    EQUITY = "equity"
    INCOME = "income"
    EXPENSE = "expense"


class NormalBalance(StrEnum):
    DEBIT = "debit"
    CREDIT = "credit"


class JournalEntryStatus(StrEnum):
    POSTED = "posted"
    REVERSED = "reversed"


class JournalSourceType(StrEnum):
    TRANSACTION = "transaction"
    TRANSFER = "transfer"
    OPENING_BALANCE = "opening_balance"
    LOAN_DISBURSE = "loan_disburse"
    LOAN_REPAY = "loan_repay"
    LOAN_SETTLE = "loan_settle"
    INVESTMENT_REDEEM = "investment_redeem"
    TRADE = "trade"
    FX_REVAL = "fx_reval"
    REVERSAL = "reversal"
    MANUAL = "manual"


class SystemLedgerRole(StrEnum):
    OPENING_BALANCE_EQUITY = "opening_balance_equity"
    LOAN_WRITEOFF_EQUITY = "loan_writeoff_equity"
    UNCATEGORIZED_INCOME = "uncategorized_income"
    UNCATEGORIZED_EXPENSE = "uncategorized_expense"
    TRANSFER_FEE_EXPENSE = "transfer_fee_expense"
    LOAN_INTEREST_EXPENSE = "loan_interest_expense"
    INVESTMENT_REALIZED_GAIN = "investment_realized_gain"
    INVESTMENT_REALIZED_LOSS = "investment_realized_loss"
    FX_GAIN = "fx_gain"
    FX_LOSS = "fx_loss"
