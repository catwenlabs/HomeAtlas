import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BadgeDollarSign,
  ChevronDown,
  CircleDollarSign,
  Pencil,
  Plus,
  RefreshCw,
  StickyNote,
  Trash2,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { ApiError } from "../../api/client";
import { investmentsApi, investmentTagsApi, marketApi } from "../../api/endpoints";
import type { Investment } from "../../api/types";
import {
  amount,
  cn,
  decimalInput,
  formatDate,
  formatQuantity,
  money,
  pnlClass,
  pnlPercent,
  signedAmount,
  signedPercent,
} from "../../lib/utils";
import { Badge, Card, EmptyState, ErrorBanner, Spinner } from "../ui";
import { HoldingRemarkModal, type HoldingRemarkTarget } from "./HoldingRemarkModal";
import { FundModal, InvestmentFormModal, RedeemModal } from "./InvestmentModals";

const TYPE_LABELS: Record<string, string> = {
  fixed: "定期",
  daily: "活期",
  fund: "基金",
  cash: "现金",
  stock: "股票",
  bond: "债券",
  other: "其他",
};

type StatusFilter = "" | "active" | "matured" | "redeemed";

export function InvestmentsTab({ initialExpandedId }: { initialExpandedId?: string }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Investment | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(() => {
    if (initialExpandedId) return initialExpandedId;
    try {
      return localStorage.getItem("homeatlas.investments.expanded");
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!initialExpandedId) return;
    setExpandedId(initialExpandedId);
    try {
      localStorage.setItem("homeatlas.investments.expanded", initialExpandedId);
    } catch {
      /* private mode etc. */
    }
  }, [initialExpandedId]);

  const list = useQuery({
    queryKey: ["investments", "tab", status],
    queryFn: () => investmentsApi.list(status ? { status } : {}),
  });
  const tags = useQuery({
    queryKey: ["investment-tags"],
    queryFn: investmentTagsApi.list,
    staleTime: 60 * 1000,
  });
  const items = list.data?.items ?? [];

  const remove = useMutation({
    mutationFn: investmentsApi.remove,
    onSuccess: invalidateInvestments,
  });

  function invalidateInvestments() {
    queryClient.invalidateQueries({ queryKey: ["investments"] });
    queryClient.invalidateQueries({ queryKey: ["assets"] });
  }

  const tagNames = new Map((tags.data?.items ?? []).map((tag) => [tag.id, tag.name]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["", "全部"],
            ["active", "在投"],
            ["matured", "已到期"],
            ["redeemed", "已赎回"],
          ] as [StatusFilter, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setStatus(value)}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-sm transition",
              status === value
                ? "border-primary-500 bg-primary-50 text-primary-700"
                : "border-base-content/15 bg-base-100 text-base-content/70 hover:border-base-content/30",
            )}
          >
            {label}
          </button>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          className="inline-flex items-center gap-2 rounded-xl bg-primary-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-primary-700"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
        >
          <Plus className="h-4 w-4" />
          登记投资
        </button>
      </div>

      {remove.isError ? <ErrorBanner message={errorMessage(remove.error)} /> : null}

      {list.isLoading ? (
        <Spinner />
      ) : list.isError ? (
        <ErrorBanner message={errorMessage(list.error)} />
      ) : items.length === 0 ? (
        <EmptyState
          title="还没有投资"
          description="先在「账户」页创建投资账户，再用转账入金或期初建仓登记第一笔。"
        />
      ) : (
        <div className="space-y-3">
          {items.map((investment) => (
            <InvestmentRow
              key={investment.id}
              investment={investment}
              tagNames={tagNames}
              expanded={expandedId === investment.id}
              onToggle={() =>
                setExpandedId((current) => {
                  const next = current === investment.id ? null : investment.id;
                  try {
                    if (next) localStorage.setItem("homeatlas.investments.expanded", next);
                    else localStorage.removeItem("homeatlas.investments.expanded");
                  } catch {
                    /* private mode etc. */
                  }
                  return next;
                })
              }
              onEdit={() => {
                setEditing(investment);
                setFormOpen(true);
              }}
              onDelete={() => {
                if (
                  window.confirm(
                    `删除投资「${investment.name}」？需先冲正全部关联转账，否则会被拒绝。`,
                  )
                ) {
                  remove.mutate(investment.id);
                }
              }}
              onMutated={invalidateInvestments}
            />
          ))}
        </div>
      )}

      <InvestmentFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        investment={editing}
      />
    </div>
  );
}

// useQueryClient is called via the hook at the top of InvestmentsTab and
// threaded down through onMutated.

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "操作失败，请稍后重试";
}

interface InvestmentRowProps {
  investment: Investment;
  tagNames: Map<string, string>;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onMutated: () => void;
}

function InvestmentRow({
  investment,
  tagNames,
  expanded,
  onToggle,
  onEdit,
  onDelete,
  onMutated,
}: InvestmentRowProps) {
  const [fundOpen, setFundOpen] = useState(false);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [remarkTarget, setRemarkTarget] = useState<HoldingRemarkTarget | null>(null);
  const [valueDraft, setValueDraft] = useState<string>("");
  const [actionError, setActionError] = useState<string | null>(null);

  const holdings = useQuery({
    queryKey: ["investments", "holdings", investment.id],
    queryFn: () => investmentsApi.holdings(investment.id),
    enabled: expanded && (investment.investment_type === "stock" || investment.investment_type === "fund"),
  });
  const positions = useQuery({
    queryKey: ["investments", "positions", investment.id],
    queryFn: () => investmentsApi.positions(investment.id),
    enabled: expanded && (investment.investment_type === "stock" || investment.investment_type === "fund"),
  });
  const tradesList = useQuery({
    queryKey: ["investments", "trades", investment.id],
    queryFn: () => investmentsApi.trades(investment.id),
    enabled: expanded && (investment.investment_type === "stock" || investment.investment_type === "fund"),
  });

  const symbols = (holdings.data?.items ?? []).map((item) => `${item.market}:${item.symbol}`);
  const quotes = useQuery({
    queryKey: ["market", "quotes", symbols.join(",")],
    queryFn: () => marketApi.quotes(symbols),
    enabled: symbols.length > 0 && expanded,
    staleTime: 30 * 1000,
  });
  const quoteBySymbol = new Map(
    (quotes.data?.items ?? []).map((quote) => [`${quote.market}:${quote.symbol}`, quote]),
  );

  const setValue = useMutation({
    mutationFn: (current_value: string) => investmentsApi.setValue(investment.id, current_value),
    onSuccess: onMutated,
    onError: (error) => setActionError(errorMessage(error)),
  });
  const refresh = useMutation({
    mutationFn: () => investmentsApi.refreshValue(investment.id),
    onSuccess: onMutated,
    onError: (error) => setActionError(errorMessage(error)),
  });

  const pnl =
    investment.status === "active"
      ? Number(investment.current_value) - Number(investment.principal)
      : Number(investment.realized_pnl ?? 0);
  const pnlRate = pnlPercent(
    investment.status === "active"
      ? investment.current_value
      : Number(investment.principal) + pnl,
    investment.principal,
  );

  return (
    <Card className="p-0">
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-3 p-4 text-left"
        onClick={onToggle}
      >
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-slate-400 transition-transform",
            expanded && "rotate-180",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-slate-900">{investment.name}</p>
            <Badge>{TYPE_LABELS[investment.investment_type] ?? investment.investment_type}</Badge>
            {investment.matured ? <Badge tone="amber">已到期</Badge> : null}
            {investment.status === "redeemed" ? <Badge tone="slate">已赎回</Badge> : null}
            {investment.tag_ids.map((id) =>
              tagNames.get(id) ? <Badge key={id} tone="blue">{tagNames.get(id)}</Badge> : null,
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            本金 {money(investment.principal, investment.currency)}
            {investment.end_date ? ` · 到期 ${formatDate(investment.end_date)}` : ""}
          </p>
        </div>
        <div className="text-right">
          <p className="font-semibold text-slate-900">
            {money(investment.current_value, investment.currency)}
          </p>
          <p className={cn("mt-0.5 text-sm font-medium", pnlClass(pnl))}>
            {investment.status === "active" ? "浮动盈亏" : "已实现"} {signedAmount(pnl)}
            {pnlRate === null ? "" : ` (${signedPercent(pnlRate)})`}
          </p>
        </div>
      </button>

      {expanded ? (
        <div className="border-t border-slate-100 p-4">
          {actionError ? <ErrorBanner message={actionError} /> : null}

          {investment.status === "active" ? (
            <>
              <div className="mb-3 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-xs sm:flex sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-1 sm:bg-transparent sm:p-0 sm:text-sm">
                <div className="flex flex-col sm:block">
                  <span className="text-slate-500">本金 </span>
                  <span className="mt-0.5 font-medium tabular-nums text-slate-900 sm:mt-0">
                    {money(investment.principal, investment.currency)}
                  </span>
                </div>
                <div className="flex flex-col sm:block">
                  <span className="text-slate-500">当前市值 </span>
                  <span className="mt-0.5 font-medium tabular-nums text-slate-900 sm:mt-0">
                    {money(investment.current_value, investment.currency)}
                  </span>
                </div>
                <div className="flex flex-col sm:block">
                  <span className="text-slate-500">浮动盈亏 </span>
                  <span className="mt-0.5 tabular-nums sm:mt-0">
                    <span className={cn("font-semibold", pnlClass(pnl))}>
                      {signedAmount(pnl)}
                    </span>{" "}
                    <span className={cn("block font-medium sm:inline", pnlClass(pnl))}>
                      {pnlRate === null ? "" : `(${signedPercent(pnlRate)})`}
                    </span>
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
                <label className="col-span-2 text-xs font-medium text-slate-600 sm:col-span-1">
                  当前估值
                  <div className="mt-1 flex gap-2">
                    <input
                      className="block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-36 sm:text-sm"
                      inputMode="decimal"
                      defaultValue={decimalInput(investment.current_value)}
                      onChange={(event) => setValueDraft(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-outline btn-sm h-10 shrink-0 rounded-xl border-base-content/15 bg-base-100 px-3 text-sm font-normal text-base-content/80 hover:border-base-content/30 hover:bg-base-200"
                      disabled={setValue.isPending || !valueDraft}
                      onClick={() => valueDraft && setValue.mutate(valueDraft)}
                    >
                      <Pencil className="mr-1 inline h-3.5 w-3.5" />
                      保存估值
                    </button>
                  </div>
                </label>
                {investment.investment_type === "stock" || investment.investment_type === "fund" ? (
                  <button
                    type="button"
                    className="col-span-2 inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-primary-200 bg-primary-50 px-3 py-2 text-sm font-medium text-primary-700 transition hover:bg-primary-100 disabled:opacity-50 sm:col-span-1"
                    disabled={refresh.isPending}
                    onClick={() => {
                      setActionError(null);
                      refresh.mutate();
                    }}
                  >
                    <RefreshCw className={cn("h-3.5 w-3.5", refresh.isPending && "animate-spin")} />
                    {refresh.isPending ? "刷新中…" : "按行情刷新市值"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-outline btn-sm h-10 rounded-xl border-base-content/15 bg-base-100 px-3 text-sm font-normal text-base-content/80 hover:border-base-content/30 hover:bg-base-200"
                  onClick={() => setFundOpen(true)}
                >
                  <CircleDollarSign className="mr-1 inline h-3.5 w-3.5" />
                  追加入金
                </button>
                <button
                  type="button"
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 transition hover:bg-red-100"
                  onClick={() => setRedeemOpen(true)}
                >
                  <BadgeDollarSign className="mr-1 inline h-3.5 w-3.5" />
                  全额赎回
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm h-10 rounded-xl border-base-content/15 bg-base-100 px-3 text-sm font-normal text-base-content/80 hover:border-base-content/30 hover:bg-base-200"
                  onClick={onEdit}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm h-10 rounded-xl border-base-content/15 bg-base-100 px-3 text-sm font-normal text-error hover:border-error/40 hover:bg-error/10"
                  onClick={onDelete}
                >
                  <Trash2 className="mr-1 inline h-3.5 w-3.5" />
                  删除
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
              <span>
                已实现损益{" "}
                <strong className={pnlClass(pnl)}>
                  {signedAmount(pnl)} {investment.currency}
                </strong>{" "}
                {pnlRate === null ? null : (
                  <span className={cn("font-medium", pnlClass(pnl))}>
                    ({signedPercent(pnlRate)})
                  </span>
                )}
              </span>
              {investment.pre_redeem_value ? (
                <span>· 赎回前估值 {money(investment.pre_redeem_value, investment.currency)}</span>
              ) : null}
            </div>
          )}

          {refresh.isSuccess && refresh.data ? (
            <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
              <p className="font-medium text-emerald-800">
                市值已更新：{money(refresh.data.previous_value, investment.currency)} →{" "}
                {money(refresh.data.current_value, investment.currency)}
              </p>
              <ul className="mt-1 space-y-0.5 text-xs text-emerald-700">
                {refresh.data.items.map((item) => (
                  <li key={`${item.market}:${item.symbol}`}>
                    {item.symbol}（{item.name}）× {Number(item.quantity).toLocaleString("zh-CN")}{" "}
                    @ {amount(item.price)} = {money(item.subtotal, investment.currency)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {holdings.isLoading ? (
            <Spinner label="加载持股…" />
          ) : (holdings.data?.items.length ?? 0) > 0 ? (
            <div className="mt-4">
              <p className="text-sm font-semibold text-slate-900">
                持股明细 · 持仓成本 {money(holdings.data?.holdings_cost, investment.currency)}
              </p>
              {/* Mobile holding cards */}
              <div className="mt-2.5 space-y-2.5 md:hidden">
                {(holdings.data?.items ?? []).map((holding) => {
                  const quote = quoteBySymbol.get(`${holding.market}:${holding.symbol}`);
                  const marketValue = quote
                    ? Number(holding.quantity) * Number(quote.price)
                    : null;
                  const cost = Number(holding.quantity) * Number(holding.cost_price);
                  const holdingPnl = marketValue === null ? null : marketValue - cost;
                  const openRemarkEditor = () =>
                    setRemarkTarget({
                      investmentId: investment.id,
                      market: holding.market,
                      symbol: holding.symbol,
                      name: quote?.name,
                      remark: holding.remark,
                    });
                  return (
                    <div
                      key={holding.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-sm font-semibold text-slate-900">
                              {holding.symbol}
                            </span>
                            <Badge className="px-1.5 py-0 text-[10px]">{holding.market}</Badge>
                            {quote?.session === "pre" ? (
                              <span className="rounded border border-sky-200 bg-sky-50 px-1 py-0.5 text-[10px] font-medium leading-none text-sky-700">
                                盘前
                              </span>
                            ) : quote?.session === "post" ? (
                              <span className="rounded border border-indigo-200 bg-indigo-50 px-1 py-0.5 text-[10px] font-medium leading-none text-indigo-700">
                                盘后
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {formatQuantity(holding.quantity)} 股 · 成本 {amount(holding.cost_price)}
                            {quote ? ` · 现价 ${amount(quote.price)}` : ""}
                          </p>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <p className="text-sm font-semibold text-slate-900">
                            {marketValue === null ? "—" : amount(marketValue)}
                          </p>
                          <p
                            className={cn(
                              "text-xs font-medium",
                              holdingPnl === null ? "text-slate-400" : pnlClass(holdingPnl),
                            )}
                          >
                            {holdingPnl === null
                              ? "—"
                              : `${signedAmount(holdingPnl)} (${signedPercent(pnlPercent(marketValue as number, cost))})`}
                          </p>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400">
                          持仓成本 {amount(cost)}
                        </span>
                        <button
                          type="button"
                          onClick={openRemarkEditor}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition",
                            holding.remark
                              ? "border-amber-200 bg-amber-50 text-amber-800"
                              : "border-base-content/15 bg-base-100 text-base-content/60",
                          )}
                        >
                          <StickyNote className="h-3 w-3" />
                          {holding.remark ? "编辑备注" : "添加备注"}
                        </button>
                      </div>

                      {holding.remark ? (
                        <button
                          type="button"
                          onClick={openRemarkEditor}
                          className="mt-2 flex w-full items-start gap-1.5 rounded-lg border border-amber-200/70 bg-amber-50/70 px-2.5 py-2 text-left text-xs text-amber-950/85"
                        >
                          <StickyNote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                          <span className="min-w-0 break-words whitespace-pre-wrap leading-relaxed">
                            {holding.remark}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* Desktop holding table */}
              <div className="mt-2 hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-xs text-slate-500">
                      <th className="py-2 pr-4">市场</th>
                      <th className="py-2 pr-4">代码</th>
                      <th className="py-2 pr-4">数量</th>
                      <th className="py-2 pr-4">成本价</th>
                      <th className="py-2 pr-4">现价</th>
                      <th className="py-2 pr-4">市值</th>
                      <th className="py-2 pr-4">浮动盈亏</th>
                      <th className="py-2 pr-4">盈亏率</th>
                      <th className="py-2 text-right">备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(holdings.data?.items ?? []).map((holding) => {
                      const quote = quoteBySymbol.get(`${holding.market}:${holding.symbol}`);
                      const marketValue = quote
                        ? Number(holding.quantity) * Number(quote.price)
                        : null;
                      const cost = Number(holding.quantity) * Number(holding.cost_price);
                      const holdingPnl = marketValue === null ? null : marketValue - cost;
                      const openRemarkEditor = () =>
                        setRemarkTarget({
                          investmentId: investment.id,
                          market: holding.market,
                          symbol: holding.symbol,
                          name: quote?.name,
                          remark: holding.remark,
                        });
                      return (
                        <Fragment key={holding.id}>
                          <tr
                            className={cn(
                              holding.remark ? "border-b-0" : "border-b border-slate-50",
                            )}
                          >
                            <td className="py-2 pr-4 text-slate-500">{holding.market}</td>
                            <td className="py-2 pr-4 font-mono text-slate-800">{holding.symbol}</td>
                            <td className="py-2 pr-4">{formatQuantity(holding.quantity)}</td>
                            <td className="py-2 pr-4">{amount(holding.cost_price)}</td>
                            <td className="py-2 pr-4">
                              {quote ? (
                                <div
                                  className="inline-flex flex-col"
                                  title={[
                                    quote.session === "pre"
                                      ? "盘前价"
                                      : quote.session === "post"
                                        ? "盘后价"
                                        : "盘中价",
                                    quote.session &&
                                    quote.session !== "regular" &&
                                    quote.regular_price
                                      ? `盘中 ${amount(quote.regular_price)}`
                                      : null,
                                    `更新于 ${new Date(quote.quoted_at).toLocaleTimeString("zh-CN")}`,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    <span>{amount(quote.price)}</span>
                                    {quote.session === "pre" ? (
                                      <span className="rounded border border-sky-200 bg-sky-50 px-1 py-0.5 text-[10px] font-medium leading-none text-sky-700">
                                        盘前
                                      </span>
                                    ) : quote.session === "post" ? (
                                      <span className="rounded border border-indigo-200 bg-indigo-50 px-1 py-0.5 text-[10px] font-medium leading-none text-indigo-700">
                                        盘后
                                      </span>
                                    ) : null}
                                  </span>
                                  {quote.session &&
                                  quote.session !== "regular" &&
                                  quote.regular_price ? (
                                    <span className="text-[11px] text-slate-400">
                                      盘中 {amount(quote.regular_price)}
                                    </span>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2 pr-4">
                              {marketValue === null ? (
                                <span className="text-slate-400">—</span>
                              ) : (
                                amount(marketValue)
                              )}
                            </td>
                            <td
                              className={cn(
                                "py-2 pr-4",
                                holdingPnl === null ? "text-slate-400" : pnlClass(holdingPnl),
                              )}
                            >
                              {holdingPnl === null ? "—" : signedAmount(holdingPnl)}
                            </td>
                            <td
                              className={cn(
                                "py-2 pr-4",
                                holdingPnl === null ? "text-slate-400" : pnlClass(holdingPnl),
                              )}
                            >
                              {holdingPnl === null
                                ? "—"
                                : signedPercent(pnlPercent(marketValue as number, cost))}
                            </td>
                            <td className="py-2 text-right">
                              <button
                                type="button"
                                onClick={openRemarkEditor}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition",
                                  holding.remark
                                    ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                                    : "border-base-content/15 bg-base-100 text-base-content/60 hover:border-base-content/30 hover:text-base-content",
                                )}
                              >
                                <StickyNote className="h-3 w-3" />
                                {holding.remark ? "编辑备注" : "添加备注"}
                              </button>
                            </td>
                          </tr>
                          {holding.remark ? (
                            <tr className="border-b border-slate-100 bg-amber-50/40">
                              <td colSpan={9} className="px-3 py-2">
                                <button
                                  type="button"
                                  onClick={openRemarkEditor}
                                  className="flex w-full items-start gap-2 text-left text-xs text-amber-950/85 transition hover:text-amber-950"
                                >
                                  <StickyNote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                                  <span className="whitespace-pre-wrap leading-relaxed">
                                    {holding.remark}
                                  </span>
                                </button>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {(positions.data?.items ?? []).some((p) => p.closed) ? (
            <p className="mt-2 text-xs text-slate-500">
              已清仓：
              {(positions.data?.items ?? [])
                .filter((p) => p.closed)
                .map((p) => (
                  <span key={`${p.market}:${p.symbol}`} className="mr-3">
                    {p.symbol}{" "}
                    <span className={pnlClass(Number(p.realized_pnl))}>
                      {signedAmount(Number(p.realized_pnl))}
                    </span>
                  </span>
                ))}
            </p>
          ) : null}

          <TradeForm investmentId={investment.id} onSaved={onMutated} />

          {(holdings.data?.items.length ?? 0) === 0 &&
          (tradesList.data?.items.length ?? 0) === 0 ? (
            <p className="mt-2 text-xs text-slate-400">此投资还没有成交记录。</p>
          ) : null}
        </div>
      ) : null}

      <FundModal investment={fundOpen ? investment : null} onClose={() => setFundOpen(false)} />
      <RedeemModal investment={redeemOpen ? investment : null} onClose={() => setRedeemOpen(false)} />
      <HoldingRemarkModal target={remarkTarget} onClose={() => setRemarkTarget(null)} />
    </Card>
  );
}

function TradeForm({ investmentId, onSaved }: { investmentId: string; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const tradesList = useQuery({
    queryKey: ["investments", "trades", investmentId],
    queryFn: () => investmentsApi.trades(investmentId),
    enabled: showHistory,
  });
  return (
    <div className="mt-3">
      <form
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          const form = event.currentTarget;
          const data = new FormData(form);
          const tradeDate = String(data.get("trade_date") ?? "").trim();
          const fee = String(data.get("fee") ?? "").trim();
          investmentsApi
            .addTrade(investmentId, {
              side: String(data.get("side") ?? "buy") as "buy",
              market: String(data.get("market") ?? "SH") as "SH",
              symbol: String(data.get("symbol") ?? "").toUpperCase(),
              quantity: String(data.get("quantity") ?? ""),
              price: String(data.get("price") ?? ""),
              ...(fee ? { fee } : {}),
              ...(tradeDate ? { trade_date: tradeDate } : {}),
            })
            .then(() => {
              form.reset();
              onSaved();
            })
            .catch((err) => setError(err instanceof ApiError ? err.message : "记录失败"));
        }}
      >
        <label className="text-xs font-medium text-slate-600">
          方向
          <select
            name="side"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-2.5 text-base sm:w-auto sm:text-sm"
            defaultValue="buy"
          >
            <option value="buy">买入</option>
            <option value="sell">卖出</option>
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          市场
          <select
            name="market"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-2.5 text-base sm:w-auto sm:text-sm"
            defaultValue="SH"
          >
            <option value="SH">沪 SH</option>
            <option value="SZ">深 SZ</option>
            <option value="HK">港 HK</option>
            <option value="US">美 US</option>
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          代码
          <input
            name="symbol"
            required
            maxLength={20}
            placeholder="600519"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-28 sm:text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          数量
          <input
            name="quantity"
            required
            inputMode="decimal"
            placeholder="100"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-24 sm:text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          成交价
          <input
            name="price"
            required
            inputMode="decimal"
            placeholder="1700"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-28 sm:text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          费用
          <input
            name="fee"
            inputMode="decimal"
            placeholder="0"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-20 sm:text-sm"
          />
        </label>
        <label className="col-span-2 text-xs font-medium text-slate-600 sm:col-span-1">
          日期
          <input
            name="trade_date"
            type="date"
            className="mt-1 block h-10 w-full rounded-xl border border-slate-200 px-3 text-base sm:w-auto sm:text-sm"
          />
        </label>
        <button
          type="submit"
          className="btn btn-outline btn-sm h-10 rounded-xl border-base-content/15 bg-base-100 px-3.5 text-sm font-medium text-base-content/80 hover:border-base-content/30 hover:bg-base-200"
        >
          记录成交
        </button>
        <button
          type="button"
          className="h-10 rounded-xl px-2 text-xs text-slate-500 transition hover:text-slate-700"
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? "收起成交记录" : "成交记录"}
        </button>
        {error ? <span className="col-span-2 text-xs text-red-600">{error}</span> : null}
      </form>
      {showHistory ? (
        tradesList.isLoading ? (
          <Spinner label="加载成交记录…" />
        ) : (tradesList.data?.items.length ?? 0) === 0 ? (
          <p className="mt-2 text-xs text-slate-400">暂无成交记录。</p>
        ) : (
          <ul className="mt-2 space-y-1 text-xs text-slate-600">
            {(tradesList.data?.items ?? []).map((trade) => (
              <li key={trade.id} className="flex items-center gap-2">
                <span>{trade.trade_date}</span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 font-medium",
                    trade.side === "buy"
                      ? "bg-red-50 text-red-600"
                      : "bg-emerald-50 text-emerald-600",
                  )}
                >
                  {trade.side === "buy" ? "买入" : "卖出"}
                </span>
                <span className="font-mono text-slate-800">{trade.symbol}</span>
                <span>
                  {Number(trade.quantity).toLocaleString()} @ {amount(trade.price)}
                  {Number(trade.fee) > 0 ? ` · 费用 ${amount(trade.fee)}` : ""}
                </span>
                {trade.source !== "manual" ? (
                  <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-400">
                    {trade.source}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="ml-auto text-slate-300 transition hover:text-red-600"
                  onClick={() => {
                    if (window.confirm(`删除这笔 ${trade.symbol} 成交？删除后持仓将重新计算。`)) {
                      investmentsApi
                        .removeTrade(investmentId, trade.id)
                        .then(onSaved)
                        .catch((err) => setError(err instanceof ApiError ? err.message : "删除失败"));
                    }
                  }}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}
