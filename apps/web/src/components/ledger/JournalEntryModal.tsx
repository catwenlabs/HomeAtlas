import { useQuery } from "@tanstack/react-query";

import { ledgerApi } from "../../api/endpoints";
import { errorMessage, formatDate, money } from "../../lib/utils";
import { Badge, ErrorBanner, Modal, Spinner } from "../ui";

const SOURCE_LABELS: Record<string, string> = {
  transaction: "收支交易",
  transfer: "账户转账",
  opening_balance: "期初建账",
  loan_disburse: "贷款放款",
  loan_repay: "贷款还款",
  loan_settle: "贷款核销结清",
  investment_redeem: "投资赎回",
  trade: "证券交易",
  fx_reval: "汇兑重估",
  reversal: "凭证冲正",
  manual: "手工凭证",
};

export function JournalEntryModal({
  entryId,
  onClose,
}: {
  entryId: string | null;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["ledger", "entry", entryId],
    queryFn: () => ledgerApi.entry(entryId!),
    enabled: entryId !== null,
  });

  const entry = query.data;
  const totalBaseDebit =
    entry?.lines.reduce((acc, line) => acc + Number(line.base_debit), 0) ?? 0;
  const totalBaseCredit =
    entry?.lines.reduce((acc, line) => acc + Number(line.base_credit), 0) ?? 0;

  return (
    <Modal open={entryId !== null} onClose={onClose} title="会计凭证分录">
      {query.isLoading ? (
        <Spinner />
      ) : query.isError ? (
        <ErrorBanner message={errorMessage(query.error)} />
      ) : entry ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-4 py-3 text-xs">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-ink">{entry.entry_no}</span>
                <Badge tone={entry.status === "posted" ? "green" : "slate"}>
                  {entry.status === "posted" ? "已过账" : "已冲正"}
                </Badge>
                <Badge tone="blue">{SOURCE_LABELS[entry.source_type] ?? entry.source_type}</Badge>
              </div>
              {entry.description ? <p className="text-ink/60">{entry.description}</p> : null}
            </div>
            <div className="text-right text-ink/55">
              <p>记账日：{formatDate(entry.entry_date)}</p>
              <p>本位币：{entry.base_currency}</p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-ink/10">
            <table className="w-full min-w-[540px] text-left text-xs">
              <thead>
                <tr className="border-b border-ink/8 bg-ink/[0.02] text-ink/50">
                  <th className="px-3 py-2 font-medium">科目</th>
                  <th className="px-3 py-2 font-medium">原币借 / 贷</th>
                  <th className="px-3 py-2 text-right font-medium">汇率</th>
                  <th className="px-3 py-2 text-right font-medium">
                    本位币借方 ({entry.base_currency})
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    本位币贷方 ({entry.base_currency})
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/6">
                {entry.lines.map((line) => {
                  const isDebit = Number(line.debit_amount) > 0;
                  return (
                    <tr key={line.id}>
                      <td className="px-3 py-2">
                        <p className="font-medium text-ink">
                          <span className="mr-1.5 font-mono text-ink/50">
                            {line.ledger_account_code}
                          </span>
                          {line.ledger_account_name}
                        </p>
                        {line.memo ? <p className="text-[11px] text-ink/45">{line.memo}</p> : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-ink/75">
                        {isDebit
                          ? `借 ${money(line.debit_amount, line.currency)}`
                          : `贷 ${money(line.credit_amount, line.currency)}`}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-ink/55">
                        {Number(line.exchange_rate).toFixed(4)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium text-primary-700">
                        {Number(line.base_debit) > 0
                          ? money(line.base_debit, entry.base_currency)
                          : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium text-ink/80">
                        {Number(line.base_credit) > 0
                          ? money(line.base_credit, entry.base_currency)
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-ink/10 bg-ink/[0.02] font-semibold text-ink">
                  <td colSpan={3} className="px-3 py-2 text-right">
                    本位币合计（借贷必相等）
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {money(totalBaseDebit, entry.base_currency)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {money(totalBaseCredit, entry.base_currency)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
