import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Banknote,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import { ApiError } from "../../api/client";
import {
  accountsApi,
  currenciesApi,
  loansApi,
  type LoanInput,
  type LoanRepaymentInput,
} from "../../api/endpoints";
import type { Loan } from "../../api/types";
import { decimalInput, formatDate, money, todayInput } from "../../lib/utils";
import { useAuth } from "../../store/auth";
import { JournalEntryModal } from "../ledger/JournalEntryModal";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
} from "../ui";

export function LoansTab() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"" | "active" | "settled">("");
  const [editing, setEditing] = useState<Loan | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [repaying, setRepaying] = useState<Loan | null>(null);
  const [settling, setSettling] = useState<Loan | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["loans", "tab", status],
    queryFn: () => loansApi.list(status ? { status } : {}),
  });
  const items = list.data?.items ?? [];

  const remove = useMutation({
    mutationFn: loansApi.remove,
    onSuccess: invalidate,
    onError: (error) => setActionError(errorText(error)),
  });

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ["loans"] });
    queryClient.invalidateQueries({ queryKey: ["assets"] });
    queryClient.invalidateQueries({ queryKey: ["accounts"] });
    queryClient.invalidateQueries({ queryKey: ["ledger"] });
    queryClient.invalidateQueries({ queryKey: ["reports"] });
    queryClient.invalidateQueries({ queryKey: ["statistics"] });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["", "全部"],
            ["active", "未结清"],
            ["settled", "已结清"],
          ] as ["" | "active" | "settled", string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setStatus(value)}
            className={`rounded-full border px-3.5 py-1.5 text-sm transition ${
              status === value
                ? "border-primary-500 bg-primary-50 text-primary-700"
                : "border-base-content/15 bg-base-100 text-base-content/70 hover:border-base-content/30"
            }`}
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
          登记贷款
        </button>
      </div>

      {actionError ? <ErrorBanner message={actionError} /> : null}

      {list.isLoading ? (
        <Spinner />
      ) : list.isError ? (
        <ErrorBanner message={errorText(list.error)} />
      ) : items.length === 0 ? (
        <EmptyState title="没有贷款" description="登记房贷、车贷等负债后，会自动计入净资产与日利息。" />
      ) : (
        <div className="space-y-3">
          {items.map((loan) => {
            const isExpanded = expandedId === loan.id;
            return (
              <Card key={loan.id} className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-slate-900">{loan.name}</p>
                      {loan.institution ? <Badge>{loan.institution}</Badge> : null}
                      {loan.status === "settled" ? (
                        <Badge tone="slate">已结清</Badge>
                      ) : (
                        <Badge tone="red">未结清</Badge>
                      )}
                      {loan.repayment_type === "monthly_interest" ? (
                        <Badge>月付息</Badge>
                      ) : (
                        <Badge>到期还本</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      放款 {money(loan.principal, loan.currency)} · 年化{" "}
                      {(Number(loan.annual_rate) * 100).toFixed(2)}% · 起始{" "}
                      {formatDate(loan.start_date)}
                      {loan.due_day ? ` · 每月 ${loan.due_day} 日还款` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold text-slate-900">
                      {money(loan.remaining_principal, loan.currency)}
                    </p>
                    <p className="text-xs text-slate-500">
                      {loan.status === "active"
                        ? `日利息 ${money(loan.daily_interest ?? 0, loan.currency)}`
                        : loan.settled_date
                          ? `结清于 ${formatDate(loan.settled_date)}`
                          : "已结清"}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title="还款记录"
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-slate-600 transition hover:bg-slate-100"
                      onClick={() => setExpandedId(isExpanded ? null : loan.id)}
                    >
                      还款记录
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {loan.status === "active" ? (
                      <>
                        <button
                          type="button"
                          title="还本付息"
                          className="inline-flex items-center gap-1 rounded-lg bg-primary-50 px-2.5 py-1.5 text-xs font-medium text-primary-700 transition hover:bg-primary-100"
                          onClick={() => setRepaying(loan)}
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          还款
                        </button>
                        <button
                          type="button"
                          title="标记结清"
                          className="rounded-lg p-2 text-emerald-600 transition hover:bg-emerald-50"
                          onClick={() => setSettling(loan)}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="编辑"
                          className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100"
                          onClick={() => {
                            setEditing(loan);
                            setFormOpen(true);
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="删除"
                          className="rounded-lg p-2 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                          onClick={() => {
                            if (window.confirm(`删除贷款「${loan.name}」？`)) remove.mutate(loan.id);
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
                {isExpanded ? (
                  <LoanRepaymentsPanel
                    loan={loan}
                    onInspectEntry={setEntryId}
                    onChanged={invalidate}
                  />
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      <LoanFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        loan={editing}
        onSaved={invalidate}
      />
      <RepayLoanModal loan={repaying} onClose={() => setRepaying(null)} onSaved={invalidate} />
      <SettleModal loan={settling} onClose={() => setSettling(null)} onSaved={invalidate} />
      <JournalEntryModal entryId={entryId} onClose={() => setEntryId(null)} />
    </div>
  );
}

function LoanRepaymentsPanel({
  loan,
  onInspectEntry,
  onChanged,
}: {
  loan: Loan;
  onInspectEntry: (entryId: string) => void;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const repayments = useQuery({
    queryKey: ["loans", "repayments", loan.id],
    queryFn: () => loansApi.repayments(loan.id),
  });
  const reverse = useMutation({
    mutationFn: (repaymentId: string) => loansApi.reverseRepayment(loan.id, repaymentId),
    onSuccess: onChanged,
    onError: (err) => setError(errorText(err)),
  });

  return (
    <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-xs">
      {error ? <ErrorBanner message={error} /> : null}
      {repayments.isLoading ? (
        <Spinner />
      ) : repayments.isError ? (
        <ErrorBanner message={errorText(repayments.error)} />
      ) : (repayments.data?.items.length ?? 0) === 0 ? (
        <p className="text-slate-500">暂无还款记录；点击右上角「还款」可按本金与利息拆分记账。</p>
      ) : (
        <>
          <div className="space-y-2 md:hidden">
            {repayments.data?.items.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-base-content/10 bg-base-100 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-slate-800">
                        {formatDate(item.payment_date)}
                      </span>
                      <Badge tone={item.status === "posted" ? "green" : "slate"}>
                        {item.status === "posted" ? "已记账" : "已冲正"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      本金 {money(item.principal_amount, item.currency)} · 利息{" "}
                      <span className="text-red-600">
                        {money(item.interest_amount, item.currency)}
                      </span>
                    </p>
                    {item.description ? (
                      <p className="mt-0.5 text-[11px] text-slate-400">{item.description}</p>
                    ) : null}
                  </div>
                  <p className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
                    {money(item.total_amount, item.currency)}
                  </p>
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-slate-600"
                    onClick={() => onInspectEntry(item.journal_entry_id)}
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    凭证
                  </button>
                  {item.status === "posted" && loan.status === "active" ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-red-600"
                      onClick={() => {
                        if (
                          window.confirm("确认冲正这笔还款？将自动恢复贷款剩余本金与付款账户余额。")
                        ) {
                          reverse.mutate(item.id);
                        }
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      冲正
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[520px] text-left">
            <thead>
              <tr className="border-b border-slate-200/80 text-slate-500">
                <th className="py-1.5 font-medium">还款日期</th>
                <th className="py-1.5 text-right font-medium">偿还本金</th>
                <th className="py-1.5 text-right font-medium">利息支出</th>
                <th className="py-1.5 text-right font-medium">合计扣款</th>
                <th className="py-1.5 font-medium">状态 / 备注</th>
                <th className="py-1.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60">
              {repayments.data?.items.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 text-slate-700">{formatDate(item.payment_date)}</td>
                  <td className="py-2 text-right font-medium text-slate-900">
                    {money(item.principal_amount, item.currency)}
                  </td>
                  <td className="py-2 text-right text-red-600">
                    {money(item.interest_amount, item.currency)}
                  </td>
                  <td className="py-2 text-right font-semibold text-slate-900">
                    {money(item.total_amount, item.currency)}
                  </td>
                  <td className="py-2">
                    <div className="flex items-center gap-1.5">
                      <Badge tone={item.status === "posted" ? "green" : "slate"}>
                        {item.status === "posted" ? "已记账" : "已冲正"}
                      </Badge>
                      {item.description ? (
                        <span className="max-w-44 truncate text-slate-500">{item.description}</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="py-2 text-right">
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        title="查看凭证"
                        className="rounded p-1 text-base-content/55 hover:bg-base-200 hover:text-base-content"
                        onClick={() => onInspectEntry(item.journal_entry_id)}
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                      </button>
                      {item.status === "posted" && loan.status === "active" ? (
                        <button
                          type="button"
                          title="冲正还款"
                          className="rounded p-1 text-base-content/55 hover:bg-base-200 hover:text-error"
                          onClick={() => {
                            if (window.confirm("确认冲正这笔还款？将自动恢复贷款剩余本金与付款账户余额。")) {
                              reverse.mutate(item.id);
                            }
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

function LoanFormModal({
  open,
  onClose,
  loan,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  loan: Loan | null;
  onSaved: () => void;
}) {
  const household = useAuth((state) => state.household);
  const [error, setError] = useState<string | null>(null);
  const [disburseAccountId, setDisburseAccountId] = useState("");
  const [selectedCurrency, setSelectedCurrency] = useState("CNY");

  const currencies = useQuery({
    queryKey: ["currencies"],
    queryFn: () => currenciesApi.list(),
    staleTime: 5 * 60 * 1000,
  });
  const accounts = useQuery({
    queryKey: ["accounts", "options"],
    queryFn: () => accountsApi.list({ page_size: 100, is_active: true }),
    staleTime: 60 * 1000,
  });
  const save = useMutation({
    mutationFn: (payload: LoanInput) =>
      loan
        ? loansApi.update(loan.id, {
            name: payload.name,
            institution: payload.institution,
            annual_rate: payload.annual_rate,
            end_date: payload.end_date,
            due_day: payload.due_day,
            repayment_type: payload.repayment_type,
            linked_account_id: payload.linked_account_id,
            remark: payload.remark,
          })
        : loansApi.create(payload),
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: (err) => setError(errorText(err)),
  });

  const activeCurrency = loan?.currency ?? selectedCurrency;
  const needsRate = !loan && household && activeCurrency !== household.base_currency;

  return (
    <Modal open={open} onClose={onClose} title={loan ? "编辑贷款" : "登记贷款"}>
      <form
        key={loan?.id ?? "new"}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          const data = new FormData(event.currentTarget);
          const remaining = String(data.get("remaining_principal") ?? "");
          const rate = String(data.get("exchange_rate") ?? "");
          const payload: LoanInput = {
            name: String(data.get("name") ?? ""),
            institution: String(data.get("institution") ?? "") || null,
            principal: String(data.get("principal") ?? ""),
            currency: String(data.get("currency") ?? "CNY"),
            annual_rate: String(data.get("annual_rate") ?? "0"),
            start_date: String(data.get("start_date") ?? todayInput()),
            end_date: (data.get("end_date") as string) || null,
            due_day: Number(data.get("due_day") ?? "") || null,
            repayment_type: String(
              data.get("repayment_type") ?? "monthly_interest",
            ) as Loan["repayment_type"],
            linked_account_id: String(data.get("linked_account_id") ?? "") || null,
            remark: String(data.get("remark") ?? "") || null,
          };
          if (!loan) {
            if (disburseAccountId) payload.disburse_to_account_id = disburseAccountId;
            else if (remaining) payload.remaining_principal = remaining;
            if (rate) payload.exchange_rate = rate;
          }
          save.mutate(payload);
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="名称">
            <Input name="name" required defaultValue={loan?.name ?? ""} maxLength={100} />
          </Field>
          <Field label="机构（可选）">
            <Input name="institution" defaultValue={loan?.institution ?? ""} maxLength={100} />
          </Field>
          <Field label="放款本金">
            <Input
              name="principal"
              required
              disabled={loan !== null}
              inputMode="decimal"
              defaultValue={loan ? decimalInput(loan.principal) : ""}
            />
          </Field>
          <Field
            label="剩余本金"
            hint={
              loan
                ? "由还款台账自动推导，请通过「还款」变更"
                : disburseAccountId
                  ? "新放款自动等于放款本金"
                  : "登记存量贷款时可小于放款额"
            }
          >
            <Input
              name="remaining_principal"
              inputMode="decimal"
              disabled={loan !== null || Boolean(disburseAccountId)}
              placeholder="默认等于放款本金"
              value={loan ? decimalInput(loan.remaining_principal) : undefined}
              defaultValue={loan ? undefined : ""}
            />
          </Field>
          <Field label="币种">
            <Select
              name="currency"
              disabled={loan !== null}
              value={activeCurrency}
              onChange={(event) => setSelectedCurrency(event.target.value)}
            >
              {(currencies.data?.items ?? []).map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code} {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="年利率（如 0.039）">
            <Input
              name="annual_rate"
              required
              inputMode="decimal"
              defaultValue={loan?.annual_rate ?? ""}
            />
          </Field>
          {!loan ? (
            <Field
              label="放款入账账户（新借入贷款可选）"
              hint="选择后将本金直接记入该账户余额"
            >
              <Select
                name="disburse_to_account_id"
                value={disburseAccountId}
                onChange={(event) => setDisburseAccountId(event.target.value)}
              >
                <option value="">期初存量（不入现金账户）</option>
                {(accounts.data?.items ?? []).map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currency}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {needsRate ? (
            <Field label={`折算汇率 (1 ${activeCurrency} = ? ${household?.base_currency ?? "CNY"})`}>
              <Input name="exchange_rate" inputMode="decimal" placeholder="留空按汇率表查询" />
            </Field>
          ) : null}
          <Field label="起借日">
            <Input
              name="start_date"
              type="date"
              required
              disabled={loan !== null}
              defaultValue={loan?.start_date?.slice(0, 10) ?? todayInput()}
            />
          </Field>
          <Field label="到期日（可选）">
            <Input name="end_date" type="date" defaultValue={loan?.end_date?.slice(0, 10) ?? ""} />
          </Field>
          <Field label="还款日（每月几号，可选）">
            <Input name="due_day" type="number" min={1} max={31} defaultValue={loan?.due_day ?? ""} />
          </Field>
          <Field label="还款方式">
            <Select name="repayment_type" defaultValue={loan?.repayment_type ?? "monthly_interest"}>
              <option value="monthly_interest">按月付息</option>
              <option value="one_time">到期一次性还本付息</option>
            </Select>
          </Field>
          <Field label="默认扣款账户（可选）">
            <Select name="linked_account_id" defaultValue={loan?.linked_account_id ?? ""}>
              <option value="">不关联</option>
              {(accounts.data?.items ?? []).map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {error ? <ErrorBanner message={error} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "保存中…" : "保存"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RepayLoanModal({
  loan,
  onClose,
  onSaved,
}: {
  loan: Loan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const household = useAuth((state) => state.household);
  const [fromAccountId, setFromAccountId] = useState("");
  const [principalAmount, setPrincipalAmount] = useState("");
  const [interestAmount, setInterestAmount] = useState("0");
  const [paymentDate, setPaymentDate] = useState(todayInput());
  const [exchangeRate, setExchangeRate] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  const accounts = useQuery({
    queryKey: ["accounts", "options"],
    queryFn: () => accountsApi.list({ page_size: 100, is_active: true }),
    enabled: loan !== null,
  });

  const repay = useMutation({
    mutationFn: (payload: LoanRepaymentInput) => loansApi.repay(loan!.id, payload),
    onSuccess: () => {
      setPrincipalAmount("");
      setInterestAmount("0");
      setDescription("");
      setExchangeRate("");
      onSaved();
      onClose();
    },
    onError: (err) => setError(errorText(err)),
  });

  const defaultAccountId =
    fromAccountId || loan?.linked_account_id || accounts.data?.items[0]?.id || "";
  const totalPayment = Number(principalAmount || 0) + Number(interestAmount || 0);
  const needsRate = loan && household && loan.currency !== household.base_currency;

  return (
    <Modal open={loan !== null} onClose={onClose} title={`还本付息 · ${loan?.name ?? ""}`}>
      {loan ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            const payload: LoanRepaymentInput = {
              from_account_id: defaultAccountId,
              principal_amount: principalAmount || "0",
              interest_amount: interestAmount || "0",
              payment_date: paymentDate,
              description: description.trim() || null,
            };
            if (exchangeRate) payload.exchange_rate = exchangeRate;
            repay.mutate(payload);
          }}
        >
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
            当前剩余本金：
            <strong className="ml-1 text-slate-900">
              {money(loan.remaining_principal, loan.currency)}
            </strong>
            （偿还本金冲减负债，仅利息计入费用统计）
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="扣款账户">
              <Select
                required
                value={defaultAccountId}
                onChange={(event) => setFromAccountId(event.target.value)}
              >
                {(accounts.data?.items ?? []).map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currency}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="还款日期">
              <Input
                type="date"
                required
                value={paymentDate}
                onChange={(event) => setPaymentDate(event.target.value)}
              />
            </Field>
            <Field label={`偿还本金 (${loan.currency})`}>
              <Input
                inputMode="decimal"
                placeholder="0.00"
                value={principalAmount}
                onChange={(event) => setPrincipalAmount(event.target.value)}
              />
            </Field>
            <Field label={`偿还利息 (${loan.currency})`}>
              <Input
                inputMode="decimal"
                placeholder="0.00"
                value={interestAmount}
                onChange={(event) => setInterestAmount(event.target.value)}
              />
            </Field>
            {needsRate ? (
              <Field label={`还款汇率 (1 ${loan.currency} = ? ${household?.base_currency})`}>
                <Input
                  inputMode="decimal"
                  placeholder="留空按汇率表查询"
                  value={exchangeRate}
                  onChange={(event) => setExchangeRate(event.target.value)}
                />
              </Field>
            ) : null}
            <Field label="备注（可选）">
              <Input
                value={description}
                maxLength={255}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
          </div>
          <p className="text-right text-sm font-medium text-slate-700">
            合计扣款：{money(totalPayment, loan.currency)}
          </p>
          {error ? <ErrorBanner message={error} /> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              disabled={!defaultAccountId || totalPayment <= 0 || repay.isPending}
            >
              {repay.isPending ? "记账中…" : "确认还款"}
            </Button>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

function SettleModal({
  loan,
  onClose,
  onSaved,
}: {
  loan: Loan | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const settle = useMutation({
    mutationFn: (settled_date: string) => loansApi.settle(loan!.id, settled_date),
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: (err) => setError(errorText(err)),
  });
  return (
    <Modal open={loan !== null} onClose={onClose} title={`标记结清 · ${loan?.name ?? ""}`}>
      <p className="text-sm text-slate-600">
        若仍有剩余本金，将生成一笔贷款核销凭证冲减负债至零（记入权益，不计入当期支出）；该操作不可逆。
      </p>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          const data = new FormData(event.currentTarget);
          settle.mutate(String(data.get("settled_date") ?? todayInput()));
        }}
      >
        <Field label="结清日期">
          <Input name="settled_date" type="date" required defaultValue={todayInput()} />
        </Field>
        {error ? <ErrorBanner message={error} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={settle.isPending}>
            {settle.isPending ? "处理中…" : "确认结清"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "操作失败，请稍后重试";
}
