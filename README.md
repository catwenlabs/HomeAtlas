<div align="center">

# 🏠 HomeAtlas

### Your self-hosted family finance & net-worth hub.

自托管的家庭财务数据中心 —— 收支记账、多币种资金、投资持股、贷款负债与每日净资产趋势，全部数据留在自己的服务器上。

[![CI](https://github.com/catwenlabs/HomeAtlas/actions/workflows/ci.yml/badge.svg)](https://github.com/catwenlabs/HomeAtlas/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

</div>

---

HomeAtlas 是一个面向单家庭（可多成员）的自托管记账与资产负债应用。它不只是记流水：账户余额完全由流水推导，支持多币种与跨币种转账、信用卡透支、CSV/Excel 账单导入、投资持仓与股票行情估值、贷款负债，最终汇总为**每日净资产快照**——现金 + 投资账户余额 + 投资浮盈 − 负债，一目了然。

## Why HomeAtlas?

- 📐 **余额由流水推导** — 任何资金变动都有迹可循，不允许直接篡改账户余额。
- 🧾 **只冲正不删改** — 已确认记录只能冲正回滚，每一步关键操作均写入审计日志。
- 💎 **全程 Decimal 精度** — 金额按币种精度 half-even 取整，杜绝浮点数失真。
- 📈 **全资产视角** — 串联收支、多币种、A股/港股/美股持仓估值与贷款负债，自动生成每日净资产快照。
- 🐳 **私有化易部署** — 模块化单体 + Docker Compose，一台 NAS 或 VPS 即可长期稳定运行。

## Features

- **收支记账**：草稿 → 确认 → 冲正状态机；两级分类、备注、外部流水号、关键词与多维筛选；负余额拒绝（信用卡账户除外）。
- **多币种与转账**：同币种 / 跨币种 / 同账户换汇；`to_amount` 为入账权威值，汇率为记录值；手续费自动生成衍生支出并计入统计；一切可冲正回滚。
- **数据导入**：CSV / XLSX 上传 → 字段映射（四种金额方向模式）→ 预览与去重（精确指纹 + 可选模糊）→ 行级修正 → 人工确认生成流水；支持模板下载与批量操作。
- **统计分析**：收支 / 分类 / 月度 / 年度 / 现金流（按家庭时区分组、本位币聚合），转账本金不计收支、手续费恰计一次。
- **投资与逐笔交易**：每笔投资挂在托管投资账户上；证券仓位由 append-only 交易账本（买 / 卖 + 费用）回放推导，加权成本、已实现盈亏与碎股数量（8 位小数）实时计算不落库；一键拉取 A股 / 港股 / 美股行情自动估值。
- **贷款管理**：轻量模型（本金 / 利率 / 还款日），日利息与负债端自动并入净资产。
- **净资产总览**：实时 Summary 与每日快照（幂等 upsert）、趋势序列、月度聚合、闲置 / 理财中 / 已到期分桶、到期提醒与未映射现金对账诊断。
- **认证与审计**：JWT 登录与家庭多成员管理；首次部署初始化向导；全部关键操作记录变更前后快照。

## Quick Start

前置条件：Docker（含 Compose v2）。

```sh
git clone https://github.com/catwenlabs/HomeAtlas.git
cd HomeAtlas/deploy

cp .env.example .env
# 编辑 .env，至少设置：
#   POSTGRES_PASSWORD=强密码
#   JWT_SECRET_KEY=至少 32 字节的随机串

docker compose up -d                                   # postgres + api + web
docker compose run --rm api alembic upgrade head       # 建表（不会写入任何用户数据）
```

验证服务健康：

```sh
curl http://127.0.0.1:8000/health    # {"status":"ok"}
```

打开 [`http://127.0.0.1:8080`](http://127.0.0.1:8080)，按首次部署向导创建管理员、确认家庭信息、勾选币种与分类即可使用；API 交互文档位于 [`http://127.0.0.1:8000/docs`](http://127.0.0.1:8000/docs)。

> [!IMPORTANT]
> 数据库迁移为显式命令，不在容器启动时自动执行；每次升级版本后请执行一次 `docker compose run --rm api alembic upgrade head`。

## How It Works

```mermaid
flowchart LR
    Input["记账 · 转账 · CSV/XLSX 导入 · 行情拉取"] --> API["FastAPI 模块化单体<br/>(Decimal 账本 · 冲正状态机 · 审计)"]
    API --> DB[("PostgreSQL 17<br/>core · finance · system")]
    DB --> Snap["每日净资产快照 & 统计聚合"]
    Snap --> Web["React 19 Web UI & Swagger API"]
```

## Tech Stack

| 层 | 选型 |
| --- | --- |
| **后端** | Python 3.12 · FastAPI · SQLAlchemy 2 (async) · Alembic · Pydantic v2 |
| **数据库** | PostgreSQL 17（schema: `core` / `finance` / `system`） |
| **前端** | React 19 · TypeScript · Vite · Tailwind CSS · TanStack Router / Query |
| **部署** | Docker Compose（postgres + api + web/nginx）；CI 自动发布镜像至 GHCR |
| **质量** | pytest（覆盖率 ≥ 80% 强制）· ruff · mypy strict |

## Configuration

必填项见 Quick Start。常用可选项（完整列表见 [`deploy/.env.example`](deploy/.env.example)）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `API_BIND` | `127.0.0.1:8000` | API 端口绑定（仅本机；局域网访问改为内网 IP） |
| `WEB_BIND` | `127.0.0.1:8080` | Web 前端端口绑定 |
| `QUOTE_PROVIDER` | `tencent` | 行情源（`tencent` 免 Key 覆盖 A股/港股/美股；`fake` 离线确定性价格） |
| `QUOTE_PROXY_URL` | 空 | 访问美股行情的 HTTP 代理（按需） |
| `IMPORT_MAX_FILE_MB` / `IMPORT_MAX_ROWS` | `10` / `20000` | 导入单文件大小与行数上限 |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `10080`（7 天） | JWT 有效期 |

## API

统一前缀 `/api/v1`，统一响应 envelope，除 `setup/*`、`auth/login` 与健康探针外全部需要 `Authorization: Bearer <token>`（家庭作用域由 Token 派生）。覆盖模块：

`Setup` · `Auth` · `Users` · `Households` · `Accounts` · `Currencies` · `Categories` · `Transactions` · `Transfers` · `Imports` · `Statistics` · `Exchange Rates` · `Assets` · `Investments` · `Holdings` · `Tags` · `Loans` · `Market Quotes`

## Local Development

```sh
make dev          # 一键环境：dev postgres (127.0.0.1:54321) + uvicorn --reload + Vite
make test         # pytest + 覆盖率（CI 门槛 80%）
make lint         # ruff check + format --check
make typecheck    # mypy strict
make web-build    # tsc --noEmit + vite build
```

## Documentation

| 文档 | 内容 |
| --- | --- |
| [架构设计](docs/architecture.md) | 系统架构与请求流 |
| [数据库设计](docs/database.md) | Schema、约束与迁移策略 |
| [API 清单](docs/api.md) | 端点清单与 curl 调用示例 |
| [开发路线图](docs/development-roadmap.md) | 阶段计划与项目当前状态 |
| [规格说明书](docs/specification.md) | 完整规格说明书（v1.5） |
| [投资与资产设计](docs/asset-design.md) | 投资 / 资产 / 负债模型设计 |
| [数据导入设计](docs/import-design.md) | 账单导入与去重机制设计 |

---

<div align="center">

Built with Python, FastAPI, React and PostgreSQL.

</div>
