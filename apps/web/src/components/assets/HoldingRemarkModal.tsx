import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ApiError } from "../../api/client";
import { investmentsApi } from "../../api/endpoints";
import type { Holding } from "../../api/types";
import { Badge, Button, ErrorBanner, Field, Modal, Textarea } from "../ui";

const MAX_REMARK_LENGTH = 2000;

export interface HoldingRemarkTarget {
  investmentId: string;
  market: Holding["market"];
  symbol: string;
  name?: string;
  remark: string | null;
}

interface HoldingRemarkModalProps {
  target: HoldingRemarkTarget | null;
  onClose: () => void;
}

export function HoldingRemarkModal({ target, onClose }: HoldingRemarkModalProps) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(target?.remark ?? "");
    setError(null);
  }, [target]);

  const save = useMutation({
    mutationFn: (remark: string | null) =>
      investmentsApi.setHoldingRemark(
        target!.investmentId,
        target!.market,
        target!.symbol,
        remark,
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["investments", "holdings"] });
      queryClient.invalidateQueries({ queryKey: ["investments", "positions"] });
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "保存备注失败，请稍后重试"),
  });

  const title = target
    ? `持股备注 · ${target.name ? `${target.name} (${target.symbol})` : target.symbol}`
    : "持股备注";

  return (
    <Modal open={target !== null} onClose={onClose} title={title}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          const trimmed = draft.trim();
          save.mutate(trimmed === "" ? null : trimmed);
        }}
      >
        {target ? (
          <div className="flex items-center gap-2 text-xs text-ink/55">
            <Badge>{target.market}</Badge>
            <span className="font-mono text-ink/80">{target.symbol}</span>
            <span>· 可记录加仓条件、目标价、止盈止损计划等（支持多行）</span>
          </div>
        ) : null}

        <Field
          label="操作计划 / 备注"
          hint={`${draft.length} / ${MAX_REMARK_LENGTH} 字`}
        >
          <Textarea
            rows={5}
            maxLength={MAX_REMARK_LENGTH}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={"例如：\n跌破 1400 加仓 100 股\n跌破 1250 再加仓 200 股\n目标价 1800 分批止盈"}
            autoFocus
          />
        </Field>

        {error ? <ErrorBanner message={error} /> : null}

        <div className="flex items-center justify-between gap-2">
          {target?.remark ? (
            <Button
              type="button"
              variant="danger"
              disabled={save.isPending}
              onClick={() => {
                setError(null);
                save.mutate(null);
              }}
            >
              清空备注
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              取消
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "保存中…" : "保存备注"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
