import { ArrowLeftRight } from "lucide-react";

import {
  durationPresetLabel,
  type CapitalDayCountConvention,
  type CapitalNode,
  type DepositDayCountConvention,
  type DepositDurationPreset,
  type DepositNode,
  type ExchangeNode,
  type FeeSide,
  type FeeType,
  type OperationNode,
  type Scenario,
  type ScenarioExecutionResult,
} from "../../lib/capital-strategy";
import { Badge, Button, Card, CardHeader, Field, Input, Select, Textarea } from "../ui";

interface NodeInspectorProps {
  scenario: Scenario;
  execution: ScenarioExecutionResult;
  selectedNodeId: string | null;
  locked?: boolean;
  currencyOptions: Array<{ code: string; name: string }>;
  onUpdateCapital: (patch: Partial<Omit<CapitalNode, "id" | "type">>) => void;
  onUpdateNode: (nodeId: string, patch: Partial<OperationNode>) => void;
}

const DURATION_PRESETS: DepositDurationPreset[] = [
  "7D",
  "14D",
  "1M",
  "3M",
  "6M",
  "1Y",
  "CUSTOM_DAYS",
  "CUSTOM_DATE",
];

function optionsWithValue(
  options: Array<{ code: string; name: string }>,
  currentCode: string,
): Array<{ code: string; name: string }> {
  if (!currentCode || options.some((c) => c.code === currentCode)) {
    return options;
  }
  return [{ code: currentCode, name: currentCode }, ...options];
}

export function NodeInspector({
  scenario,
  execution,
  selectedNodeId,
  locked = false,
  currencyOptions,
  onUpdateCapital,
  onUpdateNode,
}: NodeInspectorProps) {
  const isCapital = !selectedNodeId || selectedNodeId === scenario.capital.id;
  const selectedOp = isCapital
    ? null
    : scenario.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const nodeResult = execution.nodeResults.find(
    (r) => r.nodeId === (selectedOp ? selectedOp.id : scenario.capital.id),
  );

  if (isCapital || !selectedOp) {
    const cap = scenario.capital;
    return (
      <Card>
        <CardHeader
          title="初始本金配置"
          description="所有资金成本均按年化利率按天计费，默认 0% 无成本"
          action={locked ? <Badge tone="amber">已锁定（只读）</Badge> : undefined}
        />
        <fieldset disabled={locked} className="space-y-4 p-5 disabled:opacity-75">
          <Field label="节点名称">
            <Input
              value={cap.name}
              onChange={(e) => onUpdateCapital({ name: e.target.value })}
              placeholder="例如：自有人民币本金、消费贷本金"
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="本金金额">
              <Input
                type="text"
                inputMode="decimal"
                value={cap.amount}
                onChange={(e) => onUpdateCapital({ amount: e.target.value })}
                placeholder="100000"
              />
            </Field>
            <Field label="本金币种">
              <Select
                value={cap.currency}
                onChange={(e) => onUpdateCapital({ currency: e.target.value })}
              >
                {optionsWithValue(currencyOptions, cap.currency).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="年化资金成本率 (%)" hint="0 表示无资金成本；>0 按实际占用天数计息">
              <Input
                type="text"
                inputMode="decimal"
                value={cap.annualCostRatePercent}
                onChange={(e) => onUpdateCapital({ annualCostRatePercent: e.target.value })}
                placeholder="0"
              />
            </Field>
            <Field label="成本计息基数">
              <Select
                value={cap.dayCountConvention}
                onChange={(e) =>
                  onUpdateCapital({
                    dayCountConvention: e.target.value as CapitalDayCountConvention,
                  })
                }
              >
                <option value="ACT_365">按天 ACT/365（默认）</option>
                <option value="ACT_360">按天 ACT/360</option>
              </Select>
            </Field>
          </div>

          <Field label="资金起始占用日期">
            <Input
              type="date"
              value={cap.startDate}
              onChange={(e) => onUpdateCapital({ startDate: e.target.value })}
            />
          </Field>

          <Field label="备注">
            <Textarea
              value={cap.note ?? ""}
              onChange={(e) => onUpdateCapital({ note: e.target.value })}
              placeholder="可选：资金来源或说明"
            />
          </Field>
        </fieldset>
      </Card>
    );
  }

  if (selectedOp.type === "EXCHANGE") {
    const node: ExchangeNode = selectedOp;
    const toggleDirection = () => {
      onUpdateNode(node.id, {
        rateDirection:
          node.rateDirection === "SOURCE_TO_TARGET"
            ? "TARGET_TO_SOURCE"
            : "SOURCE_TO_TARGET",
      });
    };

    const rateLabel =
      node.rateDirection === "SOURCE_TO_TARGET"
        ? `1 ${node.sourceCurrency} = ? ${node.targetCurrency}`
        : `1 ${node.targetCurrency} = ? ${node.sourceCurrency}`;

    return (
      <Card>
        <CardHeader
          title="货币兑换配置"
          description={nodeResult ? `执行日期：${nodeResult.startDate}` : undefined}
          action={locked ? <Badge tone="amber">已锁定（只读）</Badge> : undefined}
        />
        <fieldset disabled={locked} className="space-y-4 p-5 disabled:opacity-75">
          <div className="grid grid-cols-2 gap-3">
            <Field label="节点名称">
              <Input
                value={node.name}
                onChange={(e) => onUpdateNode(node.id, { name: e.target.value })}
                placeholder="例如：跨境支付通换汇"
              />
            </Field>
            <Field label="银行 / 渠道">
              <Input
                value={node.bankName ?? ""}
                onChange={(e) => onUpdateNode(node.id, { bankName: e.target.value })}
                placeholder="例如：跨境支付通、汇丰香港"
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="输入币种">
              <Select
                value={node.sourceCurrency}
                onChange={(e) => onUpdateNode(node.id, { sourceCurrency: e.target.value })}
              >
                {optionsWithValue(currencyOptions, node.sourceCurrency).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="输出币种">
              <Select
                value={node.targetCurrency}
                onChange={(e) => onUpdateNode(node.id, { targetCurrency: e.target.value })}
              >
                {optionsWithValue(currencyOptions, node.targetCurrency).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field
            label={`兑换金额（${node.sourceCurrency}）`}
            hint="留空表示使用当前全部可用余额"
          >
            <Input
              type="text"
              inputMode="decimal"
              value={node.inputAmount ?? ""}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  inputAmount: e.target.value.trim() === "" ? null : e.target.value,
                })
              }
              placeholder="全部可用余额"
            />
          </Field>

          <Field label={`兑换汇率（${rateLabel}）`}>
            <div className="flex gap-2">
              <Input
                type="text"
                inputMode="decimal"
                value={node.rate}
                onChange={(e) => onUpdateNode(node.id, { rate: e.target.value })}
                placeholder="例如：1.173769 或 7.8684"
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0 px-3 text-xs"
                onClick={toggleDirection}
                title="切换报价方向"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                切方向
              </Button>
            </div>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="手续费类型">
              <Select
                value={node.feeType}
                onChange={(e) =>
                  onUpdateNode(node.id, { feeType: e.target.value as FeeType })
                }
              >
                <option value="NONE">无手续费</option>
                <option value="FIXED">固定金额</option>
                <option value="PERCENTAGE">按比例 (%)</option>
              </Select>
            </Field>
            {node.feeType !== "NONE" ? (
              <Field label="扣费侧">
                <Select
                  value={node.feeSide}
                  onChange={(e) =>
                    onUpdateNode(node.id, { feeSide: e.target.value as FeeSide })
                  }
                >
                  <option value="SOURCE">从输入币种扣除 ({node.sourceCurrency})</option>
                  <option value="TARGET">从输出币种扣除 ({node.targetCurrency})</option>
                </Select>
              </Field>
            ) : null}
          </div>

          {node.feeType !== "NONE" ? (
            <Field
              label={
                node.feeType === "FIXED"
                  ? `手续费金额（${node.feeSide === "SOURCE" ? node.sourceCurrency : node.targetCurrency}）`
                  : "手续费比例 (%)"
              }
            >
              <Input
                type="text"
                inputMode="decimal"
                value={node.feeValue}
                onChange={(e) => onUpdateNode(node.id, { feeValue: e.target.value })}
                placeholder="0"
              />
            </Field>
          ) : null}

          <DateChainFields node={node} onUpdateNode={onUpdateNode} />

          <Field label="备注">
            <Textarea
              value={node.note ?? ""}
              onChange={(e) => onUpdateNode(node.id, { note: e.target.value })}
              placeholder="可选：汇率来源或渠道备注"
            />
          </Field>
        </fieldset>
      </Card>
    );
  }

  // DEPOSIT node
  const node: DepositNode = selectedOp;
  return (
    <Card>
      <CardHeader
        title="定期存款配置"
        description={
          nodeResult
            ? `计息区间：${nodeResult.startDate} → ${nodeResult.endDate}（${nodeResult.durationDays} 天）`
            : undefined
        }
        action={locked ? <Badge tone="amber">已锁定（只读）</Badge> : undefined}
      />
      <fieldset disabled={locked} className="space-y-4 p-5 disabled:opacity-75">
        <div className="grid grid-cols-2 gap-3">
          <Field label="存款名称">
            <Input
              value={node.name}
              onChange={(e) => onUpdateNode(node.id, { name: e.target.value })}
              placeholder="例如：美元 7 天新资金定存"
            />
          </Field>
          <Field label="银行 / 机构">
            <Input
              value={node.bankName ?? ""}
              onChange={(e) => onUpdateNode(node.id, { bankName: e.target.value })}
              placeholder="例如：汇丰香港、中银香港"
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="存款币种">
            <Select
              value={node.currency}
              onChange={(e) => onUpdateNode(node.id, { currency: e.target.value })}
            >
              {optionsWithValue(currencyOptions, node.currency).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="年化存款利率 (%)">
            <Input
              type="text"
              inputMode="decimal"
              value={node.annualRatePercent}
              onChange={(e) => onUpdateNode(node.id, { annualRatePercent: e.target.value })}
              placeholder="4.8"
            />
          </Field>
        </div>

        <Field
          label={`存入金额（${node.currency}）`}
          hint="留空表示全部可用余额（串联前序定期时自动本息滚存）"
        >
          <Input
            type="text"
            inputMode="decimal"
            value={node.principalAmount ?? ""}
            onChange={(e) =>
              onUpdateNode(node.id, {
                principalAmount: e.target.value.trim() === "" ? null : e.target.value,
              })
            }
            placeholder="全部可用余额"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="存款期限">
            <Select
              value={node.durationPreset}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  durationPreset: e.target.value as DepositDurationPreset,
                })
              }
            >
              {DURATION_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {durationPresetLabel(preset)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="计息方式">
            <Select
              value={node.dayCountConvention}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  dayCountConvention: e.target.value as DepositDayCountConvention,
                })
              }
            >
              <option value="ACT_365">按天 ACT/365</option>
              <option value="ACT_360">按天 ACT/360</option>
              <option value="MONTHLY_12">按月 / 12</option>
            </Select>
          </Field>
        </div>

        {node.durationPreset === "CUSTOM_DAYS" ? (
          <Field label="自定义天数">
            <Input
              type="number"
              min={1}
              value={node.customDays ?? 30}
              onChange={(e) =>
                onUpdateNode(node.id, { customDays: Number(e.target.value) || 0 })
              }
            />
          </Field>
        ) : null}

        {node.durationPreset === "CUSTOM_DATE" ? (
          <Field label="指定到期日期">
            <Input
              type="date"
              value={node.customMaturityDate ?? ""}
              onChange={(e) =>
                onUpdateNode(node.id, { customMaturityDate: e.target.value })
              }
            />
          </Field>
        ) : null}

        <DateChainFields node={node} onUpdateNode={onUpdateNode} />

        <Field label="备注">
          <Textarea
            value={node.note ?? ""}
            onChange={(e) => onUpdateNode(node.id, { note: e.target.value })}
            placeholder="可选：银行产品规则备注"
          />
        </Field>
      </fieldset>
    </Card>
  );
}

function DateChainFields({
  node,
  onUpdateNode,
}: {
  node: OperationNode;
  onUpdateNode: (nodeId: string, patch: Partial<OperationNode>) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 rounded-xl border border-ink/8 bg-canvas/50 p-3">
      <Field label="时间衔接方式">
        <Select
          value={node.dateMode}
          onChange={(e) =>
            onUpdateNode(node.id, {
              dateMode: e.target.value as OperationNode["dateMode"],
            })
          }
        >
          <option value="AUTO_CHAIN">紧接上一节点（自动顺延）</option>
          <option value="FIXED">指定固定日期</option>
        </Select>
      </Field>
      {node.dateMode === "AUTO_CHAIN" ? (
        <Field label="间隔天数" hint="0 表示当天衔接">
          <Input
            type="number"
            min={0}
            value={node.offsetDays}
            onChange={(e) =>
              onUpdateNode(node.id, {
                offsetDays: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
              })
            }
          />
        </Field>
      ) : (
        <Field label="执行 / 起息日期" hint="不可早于前序到期日">
          <Input
            type="date"
            value={node.fixedDate ?? ""}
            onChange={(e) => onUpdateNode(node.id, { fixedDate: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
}
