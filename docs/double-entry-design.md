# 严格复式记账内核设计（Double-Entry Ledger）

状态：设计评审稿 v2（2026-12-01）。基于当前 `main`（`0ecf310`，迁移基线 `0009_trades_ledger`）起草，参考复式记账通用工程架构，将 HomeAtlas 从「单边收支流水 + 转账表 + 衍生手续费/损益行」演进为「业务单据 + 统一复式会计引擎 + 分录投影」架构。

本阶段**仅产出设计文档，尚未产生代码**。

> **v2 修订记录**（经 Claude Code × Antigravity 双方对着代码交叉互审后收敛）：
>
> 1. §5 转账含手续费的分录统一为固定 4 行（覆盖 `fee_currency != from_currency` 的全部场景，含第三币种）。
> 2. §8 回填补齐「已冲正单据」两阶段回填规则；衍生行 `journal_entry_id` 保持 NULL 的例外写入 §4.1。
> 3. §4.3 修复 `fx_gain_loss` 违反 UNIQUE 约束的结构缺陷（拆为 `fx_gain` / `fx_loss`）；新增 `loan_writeoff_equity`；内置系统科目与 setup 内置 Category 1:1 合一，消除双科目分裂。
> 4. §7.2 「完全兼容」收窄为「Schema 兼容」；衍生行移除与测试改造明确落在 Phase 3。
> 5. §3.3 触发器从「注释说明」升级为 DB 级强约束（拒绝 UPDATE/DELETE 分录行、拦截空凭证、跨家庭科目校验）。
> 6. §5 新增 `loan_settle` 规则；§5 开账余额借贷方向改为严格按金额符号判定。
> 7. §8 / §9 贷款存量回填从 Phase 2 挪到 Phase 4（消除窗口期失步）；Phase 2 拆分为 2a / 2b。
> 8. 新增：`entry_no` 生成策略、冲正凭证 `entry_date` 与 `as_of` 语义、审计分层策略、Category 生命周期、已确认交易改分类的冲正重过账规则、外币贷款汇率口径、`DELETE /loans` 与 `base_currency` 修改锁、分录行 `exchange_rate` 方向定义、测试基建改造清单。
> 9. §10 决策点全部给出结论。

---

## 1. 背景、目标与非目标

### 1.1 当前架构的局限

HomeAtlas 已具备良好的工程地基（`NUMERIC(24,8)`、本位币固化、`draft→confirmed→reversed` 不可变状态机、余额由流水推导、强制托管投资、全量审计），但在严格会计口径下存在四处结构性缺口：

1. **无统一五类科目体系**：资产/信用/投资在 `core.accounts`，收支在 `finance.categories`，贷款在 `finance.loans`，**缺少所有者权益（Equity）**，导致 `opening_balance` 只能作为单边流水存在，无法满足 `资产 = 负债 + 所有者权益`。
2. **账本事实分散在多张表**：账户余额需 `UNION ALL` 拼接 `finance.transactions` 与 `finance.transfers`；转账手续费和投资赎回损益通过「衍生流水 + `transfer_id` 联动冲正」打补丁，耦合脆弱。
3. **贷款本金与支出混淆**：当前 `finance.loans.remaining_principal` 手动维护，还款记为普通支出，违背「还本金 = 负债减少 + 资产减少，不是费用」的基本会计原则。
4. **缺少全账自洽校验**：无法做试算平衡（Trial Balance），也无法从同一账本直接产出标准资产负债表与损益表。

### 1.2 设计目标

- **业务语义与会计核算分离**：前端与既有业务 API 保持用户友好的业务语义（收入、支出、转账、信用卡还款、贷款还本付息、投资入金/赎回），后端由 **Accounting Engine** 自动翻译为借贷平衡的复式分录。
- **单一事实来源（Single Source of Truth）**：所有影响资金、债权债务、损益的已过账事实统一沉淀到 `ledger.journal_entries` + `ledger.journal_entry_lines`；账户余额、收支统计、净资产、资产负债表全部由分录聚合推导。
- **强制不变量**：每张已过账凭证满足 `SUM(base_debit) = SUM(base_credit)`；已过账凭证不可修改，只能生成红字/反向冲正凭证。
- **渐进演进、Schema 兼容**：保留 `core.accounts`、`finance.categories`、`finance.loans`、`finance.transactions`、`finance.transfers` 作为业务壳与单据表，通过 `ledger_account_id` / `journal_entry_id` 关联，避免一次性推倒前端与历史数据。

### 1.3 非目标（本期不做）

- **不引入 Outbox + NATS + Async Workers**：沿用单体同步记账与实时聚合原则（与 Phase 2B-2 决策一致）；数据量增长前不增加后台组件，表结构预留扩展位。
- **不向普通用户暴露原始借贷录入界面**：仅在高级/核账视图提供凭证与分录只读查看。
- **不在第一阶段强绑 `finance.trades` 与券商现金账户**：股票逐笔交易接入复式分录列为 **Phase 6（可选扩展）**，先保证核心资金/贷款/投资托管闭环。
- **不引入自动期末汇兑重估定时任务**：预留 `fx_gain` / `fx_loss` 科目与手动重估凭证接口，后续按需开启。

---

## 2. 核心架构与原则

```text
Web / API Client（业务语义：收支、转账、还款、投资）
        │
        ▼
Business Services（transactions / transfers / loans / investments / imports）
  - 权限与 household 作用域校验
  - 业务单据持久化（transactions / transfers / loans / ...）
        │
        ▼
Accounting Engine（app/modules/ledger/）
  - 规则翻译：业务动作 → 多行借贷分录
  - 强校验：行数 ≥ 2、单边借/贷、SUM(base_debit) = SUM(base_credit)
  - 守卫：余额/信用额度校验（基于分录余额）
  - 过账与冲正（同一 PostgreSQL 事务内原子提交）
        │
        ▼
PostgreSQL（ledger schema）
  - ledger.ledger_accounts      （五类统一科目表）
  - ledger.journal_entries      （会计凭证头）
  - ledger.journal_entry_lines  （借贷分录行）
        │
        ▼
Read Projections（accounts 余额 / statistics / assets 净资产 / 试算平衡 / 资产负债表）
```

### 六条铁律

1. **五类科目借贷方向固定**：
   - `asset`（资产）、`expense`（费用）：`normal_balance = 'debit'`（借增贷减）
   - `liability`（负债）、`equity`（所有者权益）、`income`（收入）：`normal_balance = 'credit'`（贷增借减）
2. **本位币恒平，原币各记其币**：同一张跨币种凭证中，原币借贷可以不等（例如借 `1000 USD`、贷 `7200 CNY`），但折算后的家庭本位币必须严格相等：`SUM(base_debit) = SUM(base_credit)`。
3. **业务单据与凭证 1:1（或 1:N）绑定**：草稿态（`draft`）只写业务单据、**不生成过账凭证**；确认（`confirmed`）时生成 `posted` 凭证；冲正（`reversed`）时原凭证标 `reversed` 并生成等额反向 `posted` 凭证。**已过账凭证与分录行不可 UPDATE / DELETE**（数据库触发器强制，见 §3.3），唯一修改手段是冲正 + 重过账。
4. **金额精度延续现有规范**：金额 `NUMERIC(24, 8)`、汇率 `NUMERIC(24, 12)`、时间 `TIMESTAMPTZ`、币种 `CHAR(3)`、舍入采用 half-even。分录行 `exchange_rate` 恒定义为 **「1 单位分录行原币 = X 单位家庭本位币」**（外币行由 `base_amount / 原币金额` 或显式对本位币汇率计算；**禁止照搬 `finance.transfers.exchange_rate`**——该字段方向不统一，用户输入 `7.14` 与自动推导 `to/from` 互为倒数）。
5. **余额即投影**：禁止任何路径直接 `UPDATE` 账户余额或 `remaining_principal`；余额始终由 `journal_entry_lines` 聚合计算。
6. **家庭作用域隔离**：`ledger_accounts`、`journal_entries` 均带 `household_id`，跨家庭科目禁止出现在同一张凭证中（引擎校验 + DB 触发器双重强制，见 §3.3）。

---

## 3. 数据库设计（ERD + DDL）

新增独立 schema `ledger`，与现有 `core` / `finance` / `system` 职责隔离。迁移编号顺延为 `0010_ledger_core`（基于 `0009_trades_ledger`）。

### 3.1 ER 图

```mermaid
erDiagram
    HOUSEHOLDS ||--o{ LEDGER_ACCOUNTS : owns
    HOUSEHOLDS ||--o{ JOURNAL_ENTRIES : owns
    LEDGER_ACCOUNTS ||--o{ LEDGER_ACCOUNTS : parent_of
    LEDGER_ACCOUNTS ||--o{ JOURNAL_ENTRY_LINES : referenced_by
    JOURNAL_ENTRIES ||--|{ JOURNAL_ENTRY_LINES : contains
    JOURNAL_ENTRIES ||--o| JOURNAL_ENTRIES : reverses

    ACCOUNTS ||--|| LEDGER_ACCOUNTS : binds
    CATEGORIES ||--|| LEDGER_ACCOUNTS : binds
    LOANS ||--|| LEDGER_ACCOUNTS : binds

    TRANSACTIONS ||--o| JOURNAL_ENTRIES : posts
    TRANSFERS ||--o| JOURNAL_ENTRIES : posts
    LOAN_REPAYMENTS ||--o| JOURNAL_ENTRIES : posts

    LEDGER_ACCOUNTS {
        uuid id PK
        uuid household_id FK
        varchar code
        varchar name
        varchar account_class "asset|liability|equity|income|expense"
        varchar normal_balance "debit|credit"
        uuid parent_id FK
        varchar system_role "nullable system builtin key"
        boolean is_system
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    JOURNAL_ENTRIES {
        uuid id PK
        uuid household_id FK
        varchar entry_no
        timestamptz entry_date
        varchar status "posted|reversed"
        varchar source_type "transaction|transfer|opening_balance|loan_disburse|loan_repay|loan_settle|investment_redeem|trade|fx_reval|reversal|manual"
        uuid source_id
        uuid reverses_entry_id FK
        char base_currency
        text description
        timestamptz posted_at
        timestamptz created_at
    }

    JOURNAL_ENTRY_LINES {
        uuid id PK
        uuid journal_entry_id FK
        smallint line_no
        uuid ledger_account_id FK
        char currency
        numeric debit_amount
        numeric credit_amount
        numeric exchange_rate
        numeric base_debit
        numeric base_credit
        varchar memo
        timestamptz created_at
    }
```

### 3.2 PostgreSQL 17 DDL（遵循 `app/core/db.py` 命名约定）

```sql
CREATE SCHEMA IF NOT EXISTS ledger;

-- 凭证编号序列（entry_no 生成策略，见 §3.4）
CREATE SEQUENCE ledger.journal_entry_no_seq;

-- 1. 统一科目表（Chart of Accounts）
CREATE TABLE ledger.ledger_accounts (
    id              UUID PRIMARY KEY,
    household_id    UUID NOT NULL REFERENCES core.households(id),
    code            VARCHAR(32) NOT NULL,
    name            VARCHAR(120) NOT NULL,
    account_class   VARCHAR(16) NOT NULL,
    normal_balance  VARCHAR(8) NOT NULL,
    parent_id       UUID NULL REFERENCES ledger.ledger_accounts(id),
    system_role     VARCHAR(40) NULL,
    is_system       BOOLEAN NOT NULL DEFAULT FALSE,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_ledger_accounts_household_code
        UNIQUE (household_id, code),
    CONSTRAINT uq_ledger_accounts_household_system_role
        UNIQUE (household_id, system_role),
    CONSTRAINT ck_ledger_accounts_class_valid
        CHECK (account_class IN ('asset', 'liability', 'equity', 'income', 'expense')),
    CONSTRAINT ck_ledger_accounts_normal_balance_valid
        CHECK (
            (account_class IN ('asset', 'expense') AND normal_balance = 'debit')
            OR
            (account_class IN ('liability', 'equity', 'income') AND normal_balance = 'credit')
        ),
    CONSTRAINT ck_ledger_accounts_parent_not_self
        CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX ix_ledger_accounts_household_class
    ON ledger.ledger_accounts (household_id, account_class);
CREATE INDEX ix_ledger_accounts_parent
    ON ledger.ledger_accounts (parent_id);

-- 2. 会计凭证头（Journal Entries）
CREATE TABLE ledger.journal_entries (
    id                 UUID PRIMARY KEY,
    household_id       UUID NOT NULL REFERENCES core.households(id),
    entry_no           VARCHAR(64) NOT NULL,
    entry_date         TIMESTAMPTZ NOT NULL,
    status             VARCHAR(16) NOT NULL DEFAULT 'posted',
    source_type        VARCHAR(32) NOT NULL,
    source_id          UUID NULL,
    reverses_entry_id  UUID NULL REFERENCES ledger.journal_entries(id),
    base_currency      CHAR(3) NOT NULL REFERENCES core.currencies(code),
    description        TEXT NULL,
    posted_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_journal_entries_household_entry_no
        UNIQUE (household_id, entry_no),
    CONSTRAINT ck_journal_entries_status_valid
        CHECK (status IN ('posted', 'reversed')),
    CONSTRAINT ck_journal_entries_source_type_valid
        CHECK (source_type IN (
            'transaction', 'transfer', 'opening_balance',
            'loan_disburse', 'loan_repay', 'loan_settle',
            'investment_redeem', 'trade', 'fx_reval', 'reversal', 'manual'
        )),
    CONSTRAINT ck_journal_entries_reverses_not_self
        CHECK (reverses_entry_id IS NULL OR reverses_entry_id <> id)
);

-- 防止同一张凭证被重复冲正
CREATE UNIQUE INDEX uq_journal_entries_reverses_once
    ON ledger.journal_entries (reverses_entry_id)
    WHERE reverses_entry_id IS NOT NULL;

CREATE INDEX ix_journal_entries_household_date
    ON ledger.journal_entries (household_id, entry_date);
CREATE INDEX ix_journal_entries_source
    ON ledger.journal_entries (household_id, source_type, source_id);

-- 3. 借贷分录行（Journal Entry Lines）
CREATE TABLE ledger.journal_entry_lines (
    id                 UUID PRIMARY KEY,
    journal_entry_id   UUID NOT NULL REFERENCES ledger.journal_entries(id) ON DELETE RESTRICT,
    line_no            SMALLINT NOT NULL,
    ledger_account_id  UUID NOT NULL REFERENCES ledger.ledger_accounts(id) ON DELETE RESTRICT,
    currency           CHAR(3) NOT NULL REFERENCES core.currencies(code),
    debit_amount       NUMERIC(24, 8) NOT NULL DEFAULT 0,
    credit_amount      NUMERIC(24, 8) NOT NULL DEFAULT 0,
    exchange_rate      NUMERIC(24, 12) NOT NULL DEFAULT 1,
    base_debit         NUMERIC(24, 8) NOT NULL DEFAULT 0,
    base_credit        NUMERIC(24, 8) NOT NULL DEFAULT 0,
    memo               VARCHAR(255) NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_journal_entry_lines_entry_line
        UNIQUE (journal_entry_id, line_no),
    CONSTRAINT ck_journal_entry_lines_line_no_positive
        CHECK (line_no >= 1),
    CONSTRAINT ck_journal_entry_lines_rate_positive
        CHECK (exchange_rate > 0),
    CONSTRAINT ck_journal_entry_lines_one_sided_orig
        CHECK (
            (debit_amount > 0 AND credit_amount = 0)
            OR
            (credit_amount > 0 AND debit_amount = 0)
        ),
    CONSTRAINT ck_journal_entry_lines_one_sided_base
        CHECK (
            (debit_amount > 0 AND base_debit >= 0 AND base_credit = 0)
            OR
            (credit_amount > 0 AND base_credit >= 0 AND base_debit = 0)
        )
);

CREATE INDEX ix_journal_entry_lines_account_currency
    ON ledger.journal_entry_lines (ledger_account_id, currency);
CREATE INDEX ix_journal_entry_lines_entry
    ON ledger.journal_entry_lines (journal_entry_id);
```

> **为什么 `base_debit >= 0` 而不是严格 `> 0`？** 极小外币金额按本位币舍入后可能为 `0.00`，但原币仍必须严格单边 `> 0`。凭证级平衡由 §3.3 触发器保证 `SUM(base_debit) = SUM(base_credit)`；注意两张 0 本位币行构成的凭证是合法情况（双边 `base` 同为 0 时和相等），不额外要求「至少一侧 > 0」。

### 3.3 数据库级守卫（Constraint Triggers）

除应用层 Accounting Engine 校验外，在 PostgreSQL 增加以下 `DEFERRABLE INITIALLY DEFERRED` 约束触发器，彻底杜绝绕过 Service 的不平、跨家庭、事后篡改凭证：

```sql
-- 1. 凭证级借贷平衡 + 行数下限（挂 lines 上，提交前校验）
CREATE OR REPLACE FUNCTION ledger.check_journal_entry_balanced()
RETURNS TRIGGER AS $$
DECLARE
    v_entry_id UUID;
    v_line_count INT;
    v_sum_debit NUMERIC(24, 8);
    v_sum_credit NUMERIC(24, 8);
BEGIN
    v_entry_id := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
    SELECT COUNT(*), COALESCE(SUM(base_debit), 0), COALESCE(SUM(base_credit), 0)
      INTO v_line_count, v_sum_debit, v_sum_credit
      FROM ledger.journal_entry_lines
     WHERE journal_entry_id = v_entry_id;

    IF v_line_count < 2 THEN
        RAISE EXCEPTION 'Journal entry % must have at least 2 lines (got %)',
            v_entry_id, v_line_count;
    END IF;
    IF v_sum_debit <> v_sum_credit THEN
        RAISE EXCEPTION 'Journal entry % is unbalanced: base_debit=% <> base_credit=%',
            v_entry_id, v_sum_debit, v_sum_credit;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_journal_entry_lines_balanced
    AFTER INSERT OR UPDATE OR DELETE ON ledger.journal_entry_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ledger.check_journal_entry_balanced();

-- 2. 空凭证拦截（挂 entries 上：只插凭证头不插行的绕过路径）
CREATE OR REPLACE FUNCTION ledger.check_journal_entry_has_lines()
RETURNS TRIGGER AS $$
DECLARE
    v_line_count INT;
BEGIN
    SELECT COUNT(*) INTO v_line_count
      FROM ledger.journal_entry_lines
     WHERE journal_entry_id = NEW.id;
    IF v_line_count < 2 THEN
        RAISE EXCEPTION 'Journal entry % must have at least 2 lines (got %)',
            NEW.id, v_line_count;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_journal_entries_has_lines
    AFTER INSERT ON ledger.journal_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ledger.check_journal_entry_has_lines();

-- 3. 已过账分录行不可变（铁律 3 的 DB 强制；冲正走反向凭证，不修改原行）
CREATE OR REPLACE FUNCTION ledger.forbid_line_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'journal_entry_lines are immutable (entry %); use a reversal entry',
        COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_entry_lines_immutable
    BEFORE UPDATE OR DELETE ON ledger.journal_entry_lines
    FOR EACH ROW EXECUTE FUNCTION ledger.forbid_line_mutation();

-- 4. 跨家庭科目隔离（铁律 6 的 DB 强制）
CREATE OR REPLACE FUNCTION ledger.check_line_same_household()
RETURNS TRIGGER AS $$
DECLARE
    v_entry_household UUID;
    v_account_household UUID;
BEGIN
    SELECT household_id INTO v_entry_household
      FROM ledger.journal_entries WHERE id = NEW.journal_entry_id;
    SELECT household_id INTO v_account_household
      FROM ledger.ledger_accounts WHERE id = NEW.ledger_account_id;
    IF v_entry_household IS DISTINCT FROM v_account_household THEN
        RAISE EXCEPTION 'Ledger account % (household %) cannot post to entry % (household %)',
            NEW.ledger_account_id, v_account_household, NEW.journal_entry_id, v_entry_household;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_journal_entry_lines_household
    AFTER INSERT ON ledger.journal_entry_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ledger.check_line_same_household();
```

> 触发器 3（不可变）与回填迁移的兼容：回填脚本一次性插入历史凭证（只 INSERT，不 UPDATE/DELETE），不受影响。

### 3.4 `entry_no` 生成策略

- 使用 PostgreSQL `SEQUENCE ledger.journal_entry_no_seq`（全局单调递增），避免 `MAX+1` 的并发冲突；唯一性由 `UNIQUE (household_id, entry_no)` 兜底。
- 格式：普通凭证 `JE-YYYYMMDD-<seq>`，冲正凭证 `REV-YYYYMMDD-<seq>`（日期取凭证 `entry_date` 当天，序号取自同一序列）。
- 引擎在过账事务内 `nextval()` 取号；不保证 household 内严格连续（无业务意义），只保证唯一且可排序。

---

## 4. 现有业务表与科目表的映射策略

采用**「保留业务壳 + 1:1 绑定科目」**策略，最大化兼容既有 REST API 与前端代码：

### 4.1 业务表新增外键列

| 现有表 | 新增列 | 约束与说明 |
| -- | -- | -- |
| `core.accounts` | `ledger_account_id UUID NOT NULL UNIQUE` | FK → `ledger.ledger_accounts(id)`；创建账户时自动创建对应科目 |
| `finance.categories` | `ledger_account_id UUID NOT NULL UNIQUE` | FK → `ledger.ledger_accounts(id)`；创建分类时自动创建对应科目（同步 `parent_id`） |
| `finance.loans` | `ledger_account_id UUID NOT NULL UNIQUE` | FK → `ledger.ledger_accounts(id)`；固定 `account_class = 'liability'` |
| `finance.transactions` | `journal_entry_id UUID NULL UNIQUE` | FK → `ledger.journal_entries(id)`；`draft` 为 NULL，`confirmed`/`reversed` 非空。**两个例外**：① 历史衍生行（`transfer_id IS NOT NULL`）回填后保持 NULL（其损益已合并进转账凭证）；② `opening_balance = 0` 的开账行无凭证（CHECK 禁止 0 金额分录行），保持 NULL |
| `finance.transfers` | `journal_entry_id UUID NULL UNIQUE` | FK → `ledger.journal_entries(id)`；`draft` 为 NULL，`confirmed`/`reversed` 非空 |
| `finance.loan_repayments`（Phase 4 新增） | `journal_entry_id UUID NOT NULL UNIQUE` | 记录每次贷款还款的本金/利息拆分单据 |

> 注：Phase 1 迁移 `0010_ledger_core` 先把 `ledger_account_id` 建为可空列，完成历史回填后再在收紧迁移中改为 `NOT NULL`。

> **业务壳字段保留声明**：`finance.investments.realized_pnl` 等业务字段保留（如同 `transactions.amount` 保留），由引擎在过账时与 `investment_realized_gain/loss` 分录同步维护；前端 [InvestmentsTab.tsx](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/web/src/components/assets/InvestmentsTab.tsx) 与既有测试原样可用。

### 4.2 账户类型 → 科目分类映射

| `core.accounts.account_type` | `ledger_accounts.account_class` | `normal_balance` | 科目编码前缀 |
| -- | -- | -- | -- |
| `bank` / `cash` / `wallet` / `other` | `asset` | `debit` | `1001-*` |
| `investment` | `asset` | `debit` | `1101-*` |
| `credit` | `liability` | `credit` | `2001-*` |

> **信用卡余额符号约定**：在总账层，`credit` 属于 `liability`（`normal_balance = 'credit'`），欠款 500 元在总账中表示为**贷方余额 +500**（负债 +500）。为了向后兼容现有 API（`/accounts/{id}/balances`、`/statistics/account-balances`）的习惯（欠款显示 `-500`，溢缴款显示 `+100`），对外返回账户余额时按资产视角输出 `debit - credit`；资产负债表则按标准会计视角输出正数负债。
>
> **信用卡正余额（溢缴款）的报表口径**：净资产口径下溢缴款计入 `cash` 类（与现有 `assets/service.py` 对齐，净资产总额不变）；标准资产负债表按科目 `account_class` 归类，溢缴款呈现为「负负债」（资产/负债总额各偏移该金额，恒等式仍成立）。两种口径的差异在 `GET /reports/balance-sheet` 的响应注释中说明，不额外拆科目。

### 4.3 家庭系统内置科目（`is_system = TRUE`）

在 `POST /setup` 创建家庭时（以及历史迁移时）自动为每个家庭初始化以下系统科目，通过 `system_role` 唯一寻址（不依赖中文名称匹配）：

| `system_role` | 科目编码 | 名称 | `account_class` | 用途 |
| -- | -- | -- | -- | -- |
| `opening_balance_equity` | `3001` | 期初余额权益 | `equity` | 所有账户/贷款/存量投资开账余额的对冲科目 |
| `loan_writeoff_equity` | `3002` | 贷款核销权益 | `equity` | `loan_settle` 减免剩余本金的对冲科目（不污染损益表） |
| `uncategorized_income` | `4999` | 未分类收入 | `income` | `category_id IS NULL` 的收入流水落账科目 |
| `uncategorized_expense` | `5999` | 未分类支出 | `expense` | `category_id IS NULL` 的支出流水落账科目 |
| `transfer_fee_expense` | `5101` | 金融手续费 | `expense` | 转账手续费（替代现有 `_fee_category` 兜底） |
| `loan_interest_expense` | `5102` | 贷款利息支出 | `expense` | 贷款还款中的利息部分 |
| `investment_realized_gain` | `4101` | 投资已实现收益 | `income` | 投资赎回盈利 / 股票卖出盈利 |
| `investment_realized_loss` | `5103` | 投资已实现亏损 | `expense` | 投资赎回亏损 / 股票卖出亏损 |
| `fx_gain` | `4102` | 汇兑收益 | `income` | 跨币种转账点差、外币重估收益 |
| `fx_loss` | `5104` | 汇兑损失 | `expense` | 跨币种转账点差、外币重估损失（含外币贷款还清时的本位币残差，见 §5） |

每个家庭共 **10 个系统科目**。

> **v2 修复一：`fx_gain_loss` 拆分。** v1 用单一 `system_role = 'fx_gain_loss'` 对应 `4102/5104` 两个编码和 `income/expense` 两个类别，违反 `UNIQUE (household_id, system_role)` 与单值 `account_class` CHECK。v2 拆为 `fx_gain` / `fx_loss` 两条。
>
> **v2 修复二：系统科目与内置 Category 合一。** setup 时 [categories/defaults.py](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/categories/defaults.py) 已创建「金融手续费」「投资收益」「投资亏损」三个内置 Category。为避免每个家庭出现**两套同名损益科目**（一套来自 Category 1:1 绑定、一套来自 §4.3 系统科目），规定这三个 Category **不单独建科目，而是直接绑定到同名系统科目**（`transfer_fee_expense` / `investment_realized_gain` / `investment_realized_loss`）。「贷款还款」内置分类照常 1:1 建科目（无对应系统科目，Phase 4 后由 `loan_interest_expense` 取代其统计角色）。
>
> **`category_statistics` 口径配套**（§6.3）：切读后仅 `uncategorized_income` / `uncategorized_expense` 映射为 `category_id = NULL, category_name = "未分类"`；其余无 Category 的系统损益科目（如 `loan_interest_expense`、`fx_gain`）按科目名展示。手工记在「金融手续费」分类的流水与系统手续费分录因此聚合在同一科目下，不会拆成两条同名项。

### 4.4 Category 与 Account 的生命周期映射

| 操作 | 规则 |
| -- | -- |
| 分类/账户改名 | 同步更新绑定科目的 `name`（`code` 不变） |
| 分类/账户停用（`is_active = FALSE`） | 同步 `ledger_accounts.is_active = FALSE`；**科目不删**，历史分录保留，试算平衡不受影响 |
| 分类/账户物理删除（现有：无引用时允许，见 [categories/service.py:200](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/categories/service.py#L200)、[accounts/service.py:158](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/accounts/service.py#L158)） | 前置校验 `journal_entry_lines` 引用数为 0，联动删除对应空科目；有分录引用则拒绝删除（返回 409） |
| 分类切换 `category_type`（`income ↔ expense`，现有允许） | **已有分录行时禁止**（409，防止历史损益归类漂移）；无分录行时同步改科目 `account_class` / `normal_balance` |

---

## 5. Accounting Engine 过账规则矩阵

所有业务操作由 `app/modules/ledger/engine.py` 统一翻译为分录并落库：

| 业务场景 | 借方（Debit） | 贷方（Credit） | 本位币平衡说明 |
| -- | -- | -- | -- |
| **普通收入**（1000 CNY 入银行） | 银行存款 `1000` | 对应收入分类科目 `1000`（无分类则 `uncategorized_income`） | `base_debit = base_credit = base_amount` |
| **普通支出**（50 CNY 餐饮，银行卡） | 餐饮费用 `50` | 银行存款 `50` | 同上 |
| **信用卡消费**（500 CNY 购物） | 购物费用 `500` | 信用卡负债 `500` | 费用增加（借）、负债增加（贷） |
| **信用卡还款**（500 CNY，银行→信用卡） | 信用卡负债 `500` | 银行存款 `500` | 负债减少（借）、资产减少（贷），**不计支出** |
| **开账余额（正数，任意账户类型）** | 该账户科目 `10000` | 期初余额权益 `10000` | 资产 +10000，权益 +10000。**借贷方向严格按 `amount` 符号判定，与 `account_type` 无关**（非信用卡账户也允许负开账余额，见 [test_accounts.py:124](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/test_accounts.py#L124)） |
| **开账余额（负数）** | 期初余额权益 `abs(2000)` | 该账户科目 `abs(2000)` | 权益 -2000；资产账户负余额或信用卡欠款均成立 |
| **开账余额 = 0** | （不生成凭证） | （不生成凭证） | 冲正旧开账凭证后 `journal_entry_id = NULL`（CHECK 禁止 0 金额分录行） |
| **同币种转账（无手续费）**（A→B 1000） | B 账户 `1000` | A 账户 `1000` | 2 行 |
| **转账（含手续费）——固定 4 行分录**（A→B 1000，费 5） | B 账户 `1000`（本金）<br>金融手续费 `5`（`currency = fee_currency`） | A 账户 `1000`（本金）<br>A 账户 `5`（`currency = fee_currency`） | 本金 2 行 `base = base_amount`；手续费 2 行 `base = fee_base_amount`。**无论 `fee_currency` 是本位币、from 币、to 币还是第三币种，统一拆 4 行**（[transfers/service.py:229-251](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/transfers/service.py#L229) 支持 4 种场景，手续费一律从 from 账户按 fee 币扣减）；不合并单行，保证账户原币明细与账单可对账 |
| **跨币种转账（购汇）**（7200 CNY → 1000 USD） | 美元账户 `1000 USD`（`base=7200`） | 人民币账户 `7200 CNY`（`base=7200`） | 原币不同，但 `base_debit = base_credit = 7200` |
| **跨币种转账（外币→外币）**（1000 USD → 7750 HKD） | 港币账户 `7750 HKD`（`base=base_amount`） | 美元账户 `1000 USD`（`base=base_amount`） | 以用户提供的 `base_exchange_rate` 固化 `base_amount` |
| **投资入金**（现金→投资账户 5000） | 投资账户 `5000` | 现金账户 `5000` | 资产内部形态转换 |
| **投资赎回（盈利）**（本金 5000，回笼 5300） | 现金账户 `5300` | 投资账户 `5000`<br>投资已实现收益 `300` | **单张凭证 3 行闭环**，取代原“先写衍生 pnl 再转账”两步法 |
| **投资赎回（亏损）**（本金 5000，回笼 4800） | 现金账户 `4800`<br>投资已实现亏损 `200` | 投资账户 `5000` | 同上，单张凭证原子完成 |
| **贷款建账（期初存量）**（剩余本金 300000） | 期初余额权益 `300000` | 房贷负债 `300000` | 负债 +300000，权益 -300000 |
| **贷款放款（新借入）**（借入 100000 入银行） | 银行存款 `100000` | 贷款负债 `100000` | 资产 +100000，负债 +100000，**不计收入** |
| **贷款还款（本息拆分）**（还本 3000 + 息 1200） | 贷款负债 `3000`<br>贷款利息支出 `1200` | 银行存款 `4200` | 本金冲减负债，仅利息计入费用 |
| **贷款结清（`loan_settle`）** | 两种情况：① 负债科目余额已为 0 → 仅改 `status='settled'`，不生成凭证；② 仍有剩余本金 → 借：贷款负债 `剩余本金` / 贷：`loan_writeoff_equity` | | 核销冲权益，**不污染损益表**（settle 是债务减免/台账收口，不是收入或支出） |
| **凭证冲正（任意业务）** | 原凭证所有贷方行原额转借方 | 原凭证所有借方行原额转贷方 | 原凭证标 `reversed`，新凭证 `reverses_entry_id` 指向原凭证，`source_type = 'reversal'` |

### 修改 `opening_balance` 的处理

当前 `PUT /accounts/{id}/opening-balance` 允许用户多次更新初始余额，且实现为**原地覆写同一行 `Transaction`**（ID 不变，见 [test_accounts.py:128](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/test_accounts.py#L128)）。复式化后：

- 每次更新开账余额时，先自动冲正旧的 `opening_balance` 凭证，再过账新的 `opening_balance` 凭证（保持凭证绝对不可变，审计链完整）；新值为 0 时只冲正不过账（`journal_entry_id = NULL`）。
- 保持「同一 Transaction 行原地覆写」的对外行为不变（事务内将 `transaction.journal_entry_id` 指向新凭证）。

### 修改已确认交易的 `category_id`

现有 `PUT /transactions/{id}` 允许对 `confirmed` 交易就地修改/清空 `category_id`（`_update_confirmed_metadata`，不产生冲正单据，[transactions/service.py:390](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/transactions/service.py#L390)）。`category_id` 决定分录行的损益科目，为不违反铁律 3：

- 修改 `category_id`（或 description 变更涉及的 memo）时，由引擎在**同一事务内自动冲正旧凭证 + 按新分类重过账新凭证**，`transaction.journal_entry_id` 指向新凭证。
- 保持 `transaction.id`、状态和对外 API 100% 兼容。

### 外币贷款的汇率口径（Phase 4 实现细则）

`finance.loans.currency` 可异于家庭本位币，但表上无汇率列。规定：

- **建账/回填时**：以建账日汇率将 `principal` 折算为本位币记入负债分录行（`exchange_rate` 固化在该行）。
- **还本时**：按**建账日历史汇率**冲减本位币负债（保持本金摊销线性，不引入逐期重估）。
- **结清时**：原币负债归零后，本位币负债科目可能残留非零汇兑差额（源于还款日实际扣款汇率与历史汇率的差），一次性结转 `fx_gain` / `fx_loss`，保证科目余额清零。
- Phase 4 迁移为 `finance.loans` 增补 `base_amount` / `exchange_rate` 列固化建账口径（与 `transactions.base_amount` 同规范）。

---

## 6. 核心查询与报表口径

### 6.1 账户原币账面余额（替代 `accounts/service.py` 现有 `UNION ALL`）

```sql
SELECT
    a.id AS account_id,
    l.currency,
    COALESCE(SUM(l.debit_amount - l.credit_amount), 0) AS book_balance
FROM core.accounts a
JOIN ledger.journal_entry_lines l
    ON l.ledger_account_id = a.ledger_account_id
JOIN ledger.journal_entries j
    ON j.id = l.journal_entry_id
WHERE a.household_id = :household_id
  AND j.status IN ('posted', 'reversed')
GROUP BY a.id, l.currency;
```

> 说明：包含 `posted` 与 `reversed` 两态，因为冲正凭证与原凭证在同一张表中自动抵消，与 HomeAtlas 现有余额聚合语义完全一致。

### 6.2 全账试算平衡（Trial Balance）与 `as_of` 语义

```sql
SELECT
    la.id,
    la.code,
    la.name,
    la.account_class,
    la.normal_balance,
    COALESCE(SUM(l.base_debit), 0) AS total_base_debit,
    COALESCE(SUM(l.base_credit), 0) AS total_base_credit,
    CASE
        WHEN la.normal_balance = 'debit'
        THEN COALESCE(SUM(l.base_debit - l.base_credit), 0)
        ELSE COALESCE(SUM(l.base_credit - l.base_debit), 0)
    END AS normal_side_balance
FROM ledger.ledger_accounts la
LEFT JOIN ledger.journal_entry_lines l
    ON l.ledger_account_id = la.id
LEFT JOIN ledger.journal_entries j
    ON j.id = l.journal_entry_id
   AND j.status IN ('posted', 'reversed')
WHERE la.household_id = :household_id
GROUP BY la.id, la.code, la.name, la.account_class, la.normal_balance
ORDER BY la.code;
```

恒等校验：所有科目的 `SUM(total_base_debit) == SUM(total_base_credit)`。

**`as_of` 时点语义**：按 `entry_date <= :as_of` 汇总 `status IN ('posted', 'reversed')`。**冲正凭证的 `entry_date` 取冲正单据的 `occurred_at`**（现有 `POST /transactions/{id}/reverse` 与 `POST /transfers/{id}/reverse` 均允许用户传入冲正日期，默认 `now()`，见 [transactions/service.py:621](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/transactions/service.py#L621)、[transfers/service.py:669](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/app/modules/transfers/service.py#L669)）。效果：冲正日之前的时点报表呈现历史真实状态；冲正日及之后原凭证与冲正凭证自动抵消。

### 6.3 收支统计（`statistics/service.py`）

- 只聚合 `la.account_class IN ('income', 'expense')` 且 `j.status = 'posted'` 且 `j.reverses_entry_id IS NULL` 的分录行（与现有 `status = 'confirmed' AND reverses_transaction_id IS NULL` 语义等价：原单标 `reversed` 被排除、冲正凭证被排除，净效果为零）。
- 天然排除转账本金、信用卡还款、贷款还本金；转账手续费、贷款利息、投资已实现盈亏自动归入损益表。
- `category_statistics` 的分类映射规则见 §4.3（`uncategorized_*` → "未分类"；其余系统损益科目按科目名展示）。

### 6.4 净资产与资产负债表（`assets/service.py`）

- **账面净资产（Book Net Worth）**：按汇率表折算各资产/负债科目原币余额，`Σ Asset - Σ Liability`。
- **市值净资产（Market Net Worth）**：`账面净资产 + Σ active 投资 (current_value - principal)`，与 [asset-design.md](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/docs/asset-design.md) §5.2 公式无缝对齐。

---

## 7. API 与错误码规划（`/api/v1`）

### 7.1 新增端点

| 模块 | 端点 | 说明 |
| -- | -- | -- |
| Ledger | `GET /ledger/accounts` | 查看科目表（按 `account_class` 筛选，含实时本位币余额） |
| Ledger | `GET /ledger/entries` | 分页查询凭证列表（按日期、`source_type`、`ledger_account_id` 筛选） |
| Ledger | `GET /ledger/entries/{id}` | 查看单张凭证及全部借贷分录明细 |
| Ledger | `GET /ledger/trial-balance?as_of=` | 试算平衡表与平衡校验结果（`is_balanced: bool`） |
| Reports | `GET /reports/balance-sheet?as_of=` | 标准资产负债表（资产 / 负债 / 权益 + 当期净收益） |
| Loans | `POST /loans/{id}/repayments` | 贷款本息拆分还款（`from_account_id, principal_amount, interest_amount, payment_date, description`） |
| Loans | `POST /loans/{id}/repayments/{repayment_id}/reverse` | 冲正单笔贷款还款 |

### 7.2 既有端点兼容策略

> **v2 措辞收窄**：以下「兼容」均指**请求/响应 Schema 兼容**。`GET /transactions` 的**行为**在 Phase 3 停插衍生行后会改变（不再出现 `transfer_id IS NOT NULL` 的手续费/赎回损益行），受影响的测试改造归入 Phase 3（见 §9）。

- `POST/PUT/DELETE /transactions`、`POST /transactions/{id}/reverse`：请求/响应体 Schema 兼容，响应新增可选只读字段 `journal_entry_id`。
- `POST/PUT/DELETE /transfers`、`POST /transfers/{id}/reverse`：请求/响应体 Schema 兼容，响应新增 `journal_entry_id`。（注：v1 曾担心的 `fee_transaction_id` 并不在 transfers 响应 Schema 中——它只出现在 `system.audit_logs.after_data`，无测试/前端引用，故移除衍生行不影响响应契约，只影响 audit `after_data` 内容。）
- `PUT /accounts/{id}/opening-balance`、`POST /accounts/{id}/repay`、`POST /investments/{id}/redeem`：Schema 兼容。
- `PUT /loans/{id}`：收窄为不可直接手改 `remaining_principal`（Phase 4 切换后，`remaining_principal` 由负债科目余额推导）。
- `DELETE /loans/{id}`：**新增守卫**——贷款已有分录（建账/还款凭证）时拒绝删除（409）；无分录时允许删并联动清理空科目。替代现有直接物理删除 `active` 贷款的行为（否则会留悬空负债或触发 `ON DELETE RESTRICT`）。
- `PUT /households/{id}` 的 `base_currency` 修改锁：前置条件从「`transactions + transfers` 计数为 0」扩展为「另加 `ledger.journal_entries` 计数为 0」（防止贷款建账/手工凭证存在时换本位币导致全账折算失义）。

### 7.3 新增错误码

| 错误码 | HTTP | 触发条件 |
| -- | -- | -- |
| `JOURNAL_ENTRY_UNBALANCED` | 500/422 | 凭证本位币借贷不平（防御性校验） |
| `JOURNAL_ENTRY_INSUFFICIENT_LINES` | 422 | 分录行数少于 2 |
| `JOURNAL_ENTRY_NOT_FOUND` | 404 | 凭证不存在或跨家庭 |
| `JOURNAL_ENTRY_ALREADY_REVERSED` | 409 | 重复冲正同一凭证 |
| `LEDGER_ACCOUNT_NOT_FOUND` | 404 | 科目不存在或跨家庭 |
| `LEDGER_ACCOUNT_HAS_JOURNAL_LINES` | 409 | 删除/切换类型时科目已有分录引用 |
| `LOAN_REPAYMENT_EXCEEDS_REMAINING` | 422 | 还款本金超过贷款当前剩余本金 |
| `LOAN_HAS_LEDGER_ENTRIES` | 409 | 删除已有分录的贷款 |

### 7.4 审计分层策略

| 凭证来源 | 审计规则 |
| -- | -- |
| 引擎直出类（`manual`、`fx_reval`、`loan_settle`、`opening_balance` 更新触发的冲正+重过账） | 必写 `system.audit_logs`（`entity_type = 'journal_entry'`，action `journal_entry.post` / `journal_entry.reverse`） |
| 业务单据触发的过账/冲正（`transaction`、`transfer`、`loan_repay`、`investment_redeem`） | 复用业务审计：在既有 `transaction.confirm` / `transfer.confirm` 等 audit 记录的 `after_data` 中追加 `journal_entry_id`；不单独写 `journal_entry.*` 审计（避免双份噪音） |
| 批量导入（`imports`） | 沿用现状：仅批次级 `import.execute` / `import.confirm` 审计 + `after_data` 汇总凭证 ID 列表，不逐行写审计 |

现有测试查询 `AuditLog` 均带 `entity_type` / `entity_id` / `action` 过滤，新增 `entity_type = 'journal_entry'` 不会破坏既有断言。

---

## 8. 历史数据回填与零风险切换策略

为避免“大爆炸”式重构导致旧数据对不上账，采用 **双写 → 校验 → 切读 → 清理** 四步法：

### 8.1 回填脚本（Phase 2b 末尾执行）

回填在 **2a + 2b 全部双写改造完成后**一次性执行（避免窗口期新数据漏过账），按以下顺序：

1. **系统科目初始化**：为每个 `household` 创建 10 个系统科目（§4.3），并将 setup 内置的「金融手续费」「投资收益」「投资亏损」三个 Category 绑定到同名系统科目（§4.3 修复二）。
2. **科目生成与绑定**：为每个 `core.accounts`、`finance.categories`（除上述三个）、`finance.loans` 生成对应 `ledger_accounts` 并回填 `ledger_account_id`。
3. **历史单据回填（两阶段，防冲正失步）**：
   - **阶段一（原始单据）**：按 `created_at` 顺序回填 `reverses_*_id IS NULL` 且 `status IN ('confirmed', 'reversed')` 的单据（**显式跳过 `draft`**）：
     1. `finance.transactions`（排除 `transfer_id IS NOT NULL` 的衍生手续费/投资损益行，避免与转账重复记账；这些行的 `journal_entry_id` 保持 NULL）→ 生成 `posted` 凭证；
     2. `finance.transfers`（含其关联衍生手续费/赎回损益，按 §5 的 4 行/3 行规则合并进同一张凭证）→ 生成 `posted` 凭证。
   - **阶段二（冲正单据）**：对 `reverses_transaction_id IS NOT NULL` 的反向交易行与 `reverses_transfer_id IS NOT NULL` 的冲正转账（注意：冲正 Transfer 的 `fee = 0`，其手续费/损益冲销依赖衍生行反向交易）：
     - 生成严格镜像冲正凭证（`source_type = 'reversal'`、`reverses_entry_id = 原凭证.id`、`entry_date = 冲正单据.occurred_at`）；
     - 将原凭证标 `status = 'reversed'`；
     - **若不做此阶段**：原流水与冲正流水都会以 `posted + reverses_entry_id IS NULL` 落账，余额虽抵消，但 §6.3 统计口径会把两笔都计入收支（虚增收支）；衍生行被排除而原转账凭证未标 `reversed` 时，余额断言直接失败。
4. **贷款存量**：**不在本迁移回填**，推迟到 Phase 4 与贷款复式写入同批上线（§8.3），避免 Phase 2~3 窗口期贷款增/改/结清/删除与账本失步。
5. **迁移末段强制断言**（任一失败即回滚迁移）：
   - 全库每个家庭 `SUM(base_debit) == SUM(base_credit)`；
   - 每个 `(account_id, currency)` 的新分录余额 == 旧 `transactions + transfers` 聚合余额，差额必须为 `0`。

### 8.2 双写校验期（Phase 2a/2b）

- 写入路径同时维护业务单据与 `ledger.journal_entries`（**继续保留衍生行写入**，旧读路径尚未切换）；
- 集成测试套件按批次启用钩子：2a 批次仅对 transactions/opening_balance/imports 相关用例、2b 批次全量用例，每个用例结束后断言全账试算平衡 + 新旧余额查询完全一致。

### 8.3 切读与清理（Phase 3~4）

- **Phase 3**：`accounts`、`statistics`、`assets` 切读 `ledger.journal_entry_lines`；新增 `GET /reports/balance-sheet`；随后移除衍生行写入与「衍生 `transactions` 行」兼容代码（决策点 2 选 A：手续费只在转账列表、凭证、统计报表中展示）。**同步改造测试**：`test_transfers.py` 中 4 处断言 `/transactions` 出现衍生行的用例、`test_investments.py` 依赖衍生亏损行错误消息的用例。
- **Phase 4**：`0012_loan_repayments` 迁移中回填贷款存量（`status = 'active'` 且 `remaining_principal > 0` → 借：期初余额权益 / 贷：贷款负债），同时上线贷款复式写入与 `DELETE /loans` 守卫，二者同批生效。

---

## 9. 分期实施计划

| 阶段 | 迁移编号 | 核心内容 | 主要涉及模块 | 验收标准 |
| -- | -- | -- | -- | -- |
| **Phase 1：账本底座与引擎** | `0010_ledger_core` | 新建 `ledger` schema 三表 + 4 个守卫触发器 + `entry_no` 序列；新增 `app/modules/ledger/`（models/schemas/engine/service/router）；`setup` 自动建 10 个系统科目并绑定三个内置 Category；提供 `/ledger/accounts`、`/ledger/entries`、`/ledger/trial-balance` | `app/modules/ledger/`、`setup/`、`accounts/`、`categories/`、`loans/` | 单元测试覆盖引擎校验、触发器拦截不平/跨家庭/篡改分录、冲正闭环 |
| **Phase 2a：交易侧双写** | — | `transactions`（create 确认 + `PUT` status 转换两条确认路径）、`opening_balance`（含更新即冲正重过账、0 值例外）、`imports`（`_execute_row` 直接落 confirmed 行的路径）接入引擎 | `transactions/`、`accounts/flows.py`、`imports/` | 2a 范围测试全绿 + 该范围用例后试算平衡与新旧余额一致钩子通过 |
| **Phase 2b：转账与投资双写 + 回填** | `0011_ledger_backfill` | `transfers`（create + `PUT` 确认）、信用卡 `repay`、`investments`（fund/redeem/联动冲正）接入引擎；执行 §8.1 历史回填（不含贷款） | `transfers/`、`accounts/flows.py`、`investments/flows.py` | 现有测试全绿（衍生行仍在写）+ **全量**用例后试算平衡与新旧余额 100% 一致 |
| **Phase 3：读路径切换与报表** | — | `accounts` 余额、`statistics` 全部 6 个接口、`assets` 净资产切读 `ledger.journal_entry_lines`；新增 `GET /reports/balance-sheet`；停插衍生行 + 改造 `test_transfers.py` 4 处、`test_investments.py` 守卫顺序断言 + `test_statistics.py` 两处直接插库造数改为走 Service/API | `accounts/service.py`、`statistics/service.py`、`assets/service.py`、`ledger/reports.py`、`tests/` | 统计与净资产回归测试全绿；去除 `UNION ALL` 余额拼接 |
| **Phase 4：贷款复式闭环** | `0012_loan_repayments` | 新增 `finance.loan_repayments`（含本位币固化列）；`POST /loans` 支持 `disburse_to_account_id`（新借入）或期初存量；本息拆分还款与冲正端点；`remaining_principal` 改由负债科目余额推导；**贷款存量回填**（借：期初权益 / 贷：贷款负债）；`DELETE /loans` 守卫与 `base_currency` 锁扩展 | `loans/`、`assets/service.py`、`households/service.py` | 还本不进支出统计、仅利息进支出、冲正自动恢复剩余本金、回填后资产负债表负债侧与旧 `remaining_principal` 一致 |
| **Phase 5：前端适配** | — | `LoansTab` 升级为本息拆分还款弹窗；交易/转账详情支持展开「会计凭证分录」抽屉；`AssetsPage` 增加标准资产负债表与试算平衡指示器 | `apps/web/src/components/assets/LoansTab.tsx`、`TransactionsPage.tsx`、`TransfersPage.tsx`、`AssetsPage.tsx` | 前端类型检查与手工端到端核账通过 |
| **Phase 6（可选）：证券交易现金闭环 & 汇兑重估** | `0013_trade_ledger_posting` | 将 `finance.trades` 的买/卖/手续费接入证券现金科目与证券成本科目分录；新增外币期末汇兑重估凭证端点 | `investments/trades.py`、`ledger/` | 买卖股票自动扣增券商现金、结转已实现盈亏入损益表 |

### 9.1 测试基建改造清单（Phase 1 / Phase 3 随批落地）

| 位置 | 改造 |
| -- | -- |
| [tests/conftest.py:136](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/conftest.py#L136) `clean_db` | `TRUNCATE TABLE` 列表补入 `ledger.journal_entry_lines`、`ledger.journal_entries`、`ledger.ledger_accounts`（注意外键顺序，先子后父） |
| [tests/conftest.py:165](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/conftest.py#L165) `create_household` fixture | 绕过 `POST /setup` 直接插库，需同步初始化 10 个系统科目与三个内置 Category 绑定，否则多家庭隔离测试在 Phase 3 切读后失败 |
| [test_statistics.py:385](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/test_statistics.py#L385)、`680` 两处直接 `session.add(Transfer/Transaction)` 造数 | Phase 3 切读后改为走 Service/API 造数（否则账本无凭证，统计为空） |
| [test_transfers.py:134](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/test_transfers.py#L134)、`207`、`421`、`743` | Phase 3 停插衍生行后改为断言凭证/转账口径 |
| [test_investments.py:611](/Users/catwen/Documents/code/github.com/catwenlabs/HomeAtlas/apps/api/tests/test_investments.py#L611) | 赎回亏损守卫（依赖先写衍生亏损行的错误消息含金额 `5500`）随单凭证化调整断言 |

---

## 10. 设计决策（评审后全部收敛）

| # | 决策点 | 结论 |
| -- | -- | -- |
| 1 | 账户类型切换（`bank ↔ credit`） | **允许**：切换仅改绑定科目的 `account_class` / `normal_balance`，`code` 不变；分录行不动，试算平衡不破；欠款状态下 `credit → bank` 被现有 `NEGATIVE_BALANCE_NOT_ALLOWED` 守卫挡住。溢缴款报表口径见 §4.2 注 |
| 2 | 转账手续费展示 | **选 A**：手续费作为转账凭证分录行，只在「转账列表 + 凭证 + 统计报表」展示，不再往 `finance.transactions` 插衍生行。前端 `TransactionsPage` 仅以 `!transfer_id` 禁用衍生行操作按钮，无破坏。落地时点：**Phase 3 切读后**，同步改造 §9.1 所列测试 |
| 3 | 跨币种转账点差 | Phase 1~3 保持简洁口径：`from_amount × exchange_rate ≠ to_amount` 的点差隐含在固化 `base_amount` 中，不产生额外汇兑差额行；Phase 6 再按需引入独立汇兑损益重估。分录行 `exchange_rate` 方向恒为「1 原币 = X 本位币」（§2 铁律 4） |
| 4 | 贷款存量迁移口径 | 按 `remaining_principal` 开账（借：期初权益 / 贷：贷款负债），回填时机在 **Phase 4**（§8.3）。**已知口径代价（明示）**：迁移后历史损益表中贷款还款全额（含本金）仍留在支出侧、无法回溯拆分本息——这是口径分界线，不是错误；Phase 4 上线后的还款才按本息拆分记账 |
| 5 | 冲正凭证 `entry_date` | 取冲正单据的 `occurred_at`（用户可传，默认 `now()`）；`as_of` 按 `entry_date <= as_of` 汇总 `posted + reversed`（§6.2） |
| 6 | `entry_no` | PG SEQUENCE 全局取号，`JE-YYYYMMDD-<seq>` / `REV-YYYYMMDD-<seq>`（§3.4） |
| 7 | 系统科目 vs 内置 Category | 三个内置损益 Category 与同名系统科目 1:1 合一（§4.3 修复二）；其余 Category 照常 1:1 建科目 |
| 8 | 分录行不可变的实现层级 | DB 触发器直接拒绝 UPDATE/DELETE（§3.3），不停留在注释；冲正/改分类一律走「冲正 + 重过账」 |
