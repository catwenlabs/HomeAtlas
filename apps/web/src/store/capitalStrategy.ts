import { create } from "zustand";
import { persist } from "zustand/middleware";

import {
  createBlankScenario,
  createDefaultExampleStrategy,
  createDepositNode,
  createExchangeNode,
  makeId,
  todayIso,
  type CapitalNode,
  type OperationNode,
  type Scenario,
  type Strategy,
} from "../lib/capital-strategy";

interface CapitalStrategyState {
  strategies: Strategy[];
  activeStrategyId: string;
  activeScenarioId: string;
  selectedNodeId: string | null;

  selectStrategy: (strategyId: string) => void;
  createStrategy: (name: string, description?: string) => void;
  addServerStrategy: (strategy: Strategy) => void;
  updateStrategy: (strategyId: string, patch: Partial<Pick<Strategy, "name" | "description">>) => void;
  deleteStrategy: (strategyId: string) => void;

  selectScenario: (scenarioId: string) => void;
  createScenario: (name?: string) => void;
  duplicateScenario: (scenarioId: string) => void;
  updateScenario: (
    scenarioId: string,
    patch: Partial<
      Pick<Scenario, "name" | "note" | "enabled" | "locked" | "valuationDateMode" | "fixedValuationDate">
    >,
  ) => void;
  reorderScenario: (fromId: string, toId: string) => void;
  deleteScenario: (scenarioId: string) => void;

  selectNode: (nodeId: string | null) => void;
  updateCapital: (patch: Partial<Omit<CapitalNode, "id" | "type">>) => void;
  addNode: (type: "EXCHANGE" | "DEPOSIT") => void;
  updateNode: (nodeId: string, patch: Partial<OperationNode>) => void;
  duplicateNode: (nodeId: string) => void;
  deleteNode: (nodeId: string) => void;
  moveNode: (nodeId: string, direction: "up" | "down") => void;

  importStrategies: (incoming: Strategy[]) => void;
  hydrateFromServer: (serverStrategies: Strategy[]) => void;
  replaceStrategyId: (oldId: string, newId: string) => void;
  resetToExample: () => void;
}

function inferLastCurrency(scenario: Scenario): string {
  for (let i = scenario.nodes.length - 1; i >= 0; i--) {
    const node = scenario.nodes[i];
    if (!node.enabled) continue;
    if (node.type === "EXCHANGE") return node.targetCurrency;
    if (node.type === "DEPOSIT") return node.currency;
  }
  return scenario.capital.currency;
}

function mutateActiveScenario(
  state: CapitalStrategyState,
  updater: (scenario: Scenario) => Scenario,
): Partial<CapitalStrategyState> {
  const now = new Date().toISOString();
  const strategies = state.strategies.map((strategy) => {
    if (strategy.id !== state.activeStrategyId) return strategy;
    return {
      ...strategy,
      updatedAt: now,
      scenarios: strategy.scenarios.map((scenario) => {
        if (scenario.id !== state.activeScenarioId) return scenario;
        if (scenario.locked) return scenario;
        return updater(scenario);
      }),
    };
  });
  return { strategies };
}

const initialExample = createDefaultExampleStrategy();

export const useCapitalStrategyStore = create<CapitalStrategyState>()(
  persist(
    (set, get) => ({
      strategies: [initialExample],
      activeStrategyId: initialExample.id,
      activeScenarioId: initialExample.scenarios[0].id,
      selectedNodeId: initialExample.scenarios[0].capital.id,

      selectStrategy: (strategyId) => {
        const target = get().strategies.find((s) => s.id === strategyId);
        if (!target) return;
        const firstScenario = target.scenarios[0];
        set({
          activeStrategyId: target.id,
          activeScenarioId: firstScenario?.id ?? "",
          selectedNodeId: firstScenario?.capital.id ?? null,
        });
      },

      createStrategy: (name, description = "") => {
        const now = new Date().toISOString();
        const scenario = createBlankScenario("方案 A", todayIso());
        const strategy: Strategy = {
          id: makeId("str"),
          name: name.trim() || "未命名策略",
          description: description.trim(),
          createdAt: now,
          updatedAt: now,
          scenarios: [scenario],
        };
        set((state) => ({
          strategies: [strategy, ...state.strategies],
          activeStrategyId: strategy.id,
          activeScenarioId: scenario.id,
          selectedNodeId: scenario.capital.id,
        }));
      },

      addServerStrategy: (strategy) => {
        const firstScenario = strategy.scenarios[0];
        set((state) => ({
          strategies: [strategy, ...state.strategies.filter((s) => s.id !== strategy.id)],
          activeStrategyId: strategy.id,
          activeScenarioId: firstScenario?.id ?? "",
          selectedNodeId: firstScenario?.capital.id ?? null,
        }));
      },

      updateStrategy: (strategyId, patch) => {
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) =>
            s.id === strategyId ? { ...s, ...patch, updatedAt: now } : s,
          ),
        }));
      },

      deleteStrategy: (strategyId) => {
        set((state) => {
          const remaining = state.strategies.filter((s) => s.id !== strategyId);
          if (remaining.length === 0) {
            const fallback = createDefaultExampleStrategy();
            return {
              strategies: [fallback],
              activeStrategyId: fallback.id,
              activeScenarioId: fallback.scenarios[0].id,
              selectedNodeId: fallback.scenarios[0].capital.id,
            };
          }
          const next =
            state.activeStrategyId === strategyId
              ? remaining[0]
              : remaining.find((s) => s.id === state.activeStrategyId) ?? remaining[0];
          const firstScenario = next.scenarios[0];
          return {
            strategies: remaining,
            activeStrategyId: next.id,
            activeScenarioId: firstScenario?.id ?? "",
            selectedNodeId: firstScenario?.capital.id ?? null,
          };
        });
      },

      selectScenario: (scenarioId) => {
        const strategy = get().strategies.find((s) => s.id === get().activeStrategyId);
        const scenario = strategy?.scenarios.find((sc) => sc.id === scenarioId);
        if (!scenario) return;
        set({
          activeScenarioId: scenario.id,
          selectedNodeId: scenario.capital.id,
        });
      },

      createScenario: (name) => {
        const strategy = get().strategies.find((s) => s.id === get().activeStrategyId);
        if (!strategy) return;
        const nextIndex = strategy.scenarios.length + 1;
        const scenario = createBlankScenario(name?.trim() || `方案 ${String.fromCharCode(64 + nextIndex)}`);
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) =>
            s.id === strategy.id
              ? { ...s, updatedAt: now, scenarios: [...s.scenarios, scenario] }
              : s,
          ),
          activeScenarioId: scenario.id,
          selectedNodeId: scenario.capital.id,
        }));
      },

      duplicateScenario: (scenarioId) => {
        const strategy = get().strategies.find((s) => s.id === get().activeStrategyId);
        const source = strategy?.scenarios.find((sc) => sc.id === scenarioId);
        if (!strategy || !source) return;
        const cloned: Scenario = {
          ...source,
          id: makeId("scn"),
          name: `${source.name} (副本)`,
          locked: false,
          capital: { ...source.capital, id: makeId("cap") },
          nodes: source.nodes.map((node) => ({ ...node, id: makeId("node") })),
        };
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) =>
            s.id === strategy.id
              ? { ...s, updatedAt: now, scenarios: [...s.scenarios, cloned] }
              : s,
          ),
          activeScenarioId: cloned.id,
          selectedNodeId: cloned.capital.id,
        }));
      },

      updateScenario: (scenarioId, patch) => {
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) => {
            if (s.id !== state.activeStrategyId) return s;
            return {
              ...s,
              updatedAt: now,
              scenarios: s.scenarios.map((sc) => {
                if (sc.id !== scenarioId) return sc;
                // Only allow changing `locked` itself when a scenario is currently locked.
                if (sc.locked && patch.locked === undefined) return sc;
                return { ...sc, ...patch };
              }),
            };
          }),
        }));
      },

      reorderScenario: (fromId, toId) => {
        if (fromId === toId) return;
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) => {
            if (s.id !== state.activeStrategyId) return s;
            const fromIdx = s.scenarios.findIndex((sc) => sc.id === fromId);
            const toIdx = s.scenarios.findIndex((sc) => sc.id === toId);
            if (fromIdx < 0 || toIdx < 0) return s;
            const next = [...s.scenarios];
            const [moved] = next.splice(fromIdx, 1);
            next.splice(toIdx, 0, moved);
            return { ...s, updatedAt: now, scenarios: next };
          }),
        }));
      },

      deleteScenario: (scenarioId) => {
        const strategy = get().strategies.find((s) => s.id === get().activeStrategyId);
        const target = strategy?.scenarios.find((sc) => sc.id === scenarioId);
        if (!strategy || strategy.scenarios.length <= 1 || target?.locked) return;
        const remaining = strategy.scenarios.filter((sc) => sc.id !== scenarioId);
        const nextScenario =
          get().activeScenarioId === scenarioId
            ? remaining[0]
            : remaining.find((sc) => sc.id === get().activeScenarioId) ?? remaining[0];
        const now = new Date().toISOString();
        set((state) => ({
          strategies: state.strategies.map((s) =>
            s.id === strategy.id ? { ...s, updatedAt: now, scenarios: remaining } : s,
          ),
          activeScenarioId: nextScenario.id,
          selectedNodeId: nextScenario.capital.id,
        }));
      },

      selectNode: (nodeId) => set({ selectedNodeId: nodeId }),

      updateCapital: (patch) => {
        set((state) =>
          mutateActiveScenario(state, (scenario) => ({
            ...scenario,
            capital: { ...scenario.capital, ...patch },
          })),
        );
      },

      addNode: (type) => {
        const state = get();
        const strategy = state.strategies.find((s) => s.id === state.activeStrategyId);
        const scenario = strategy?.scenarios.find((sc) => sc.id === state.activeScenarioId);
        if (!scenario || scenario.locked) return;

        const lastCurrency = inferLastCurrency(scenario);
        const newNode =
          type === "EXCHANGE"
            ? createExchangeNode(lastCurrency)
            : createDepositNode(lastCurrency);

        set((curr) => ({
          ...mutateActiveScenario(curr, (sc) => ({
            ...sc,
            nodes: [...sc.nodes, newNode],
          })),
          selectedNodeId: newNode.id,
        }));
      },

      updateNode: (nodeId, patch) => {
        set((state) =>
          mutateActiveScenario(state, (scenario) => ({
            ...scenario,
            nodes: scenario.nodes.map((node) =>
              node.id === nodeId ? ({ ...node, ...patch } as OperationNode) : node,
            ),
          })),
        );
      },

      duplicateNode: (nodeId) => {
        let createdId: string | null = null;
        set((state) => {
          const updated = mutateActiveScenario(state, (scenario) => {
            const idx = scenario.nodes.findIndex((n) => n.id === nodeId);
            if (idx < 0) return scenario;
            const src = scenario.nodes[idx];
            const copy: OperationNode = {
              ...src,
              id: makeId("node"),
              name: `${src.name} (副本)`,
            };
            createdId = copy.id;
            const nextNodes = [...scenario.nodes];
            nextNodes.splice(idx + 1, 0, copy);
            return { ...scenario, nodes: nextNodes };
          });
          return { ...updated, selectedNodeId: createdId ?? state.selectedNodeId };
        });
      },

      deleteNode: (nodeId) => {
        set((state) => {
          let fallbackSelected: string | null = state.selectedNodeId;
          const updated = mutateActiveScenario(state, (scenario) => {
            const nextNodes = scenario.nodes.filter((n) => n.id !== nodeId);
            if (state.selectedNodeId === nodeId) {
              fallbackSelected = nextNodes[nextNodes.length - 1]?.id ?? scenario.capital.id;
            }
            return { ...scenario, nodes: nextNodes };
          });
          return { ...updated, selectedNodeId: fallbackSelected };
        });
      },

      moveNode: (nodeId, direction) => {
        set((state) =>
          mutateActiveScenario(state, (scenario) => {
            const idx = scenario.nodes.findIndex((n) => n.id === nodeId);
            if (idx < 0) return scenario;
            const targetIdx = direction === "up" ? idx - 1 : idx + 1;
            if (targetIdx < 0 || targetIdx >= scenario.nodes.length) return scenario;
            const nextNodes = [...scenario.nodes];
            const [item] = nextNodes.splice(idx, 1);
            nextNodes.splice(targetIdx, 0, item);
            return { ...scenario, nodes: nextNodes };
          }),
        );
      },

      importStrategies: (incoming) => {
        if (incoming.length === 0) return;
        const first = incoming[0];
        const firstScenario = first.scenarios[0];
        set((state) => ({
          strategies: [...incoming, ...state.strategies],
          activeStrategyId: first.id,
          activeScenarioId: firstScenario?.id ?? "",
          selectedNodeId: firstScenario?.capital.id ?? null,
        }));
      },

      hydrateFromServer: (serverStrategies) => {
        if (serverStrategies.length === 0) return;
        set((state) => {
          const existingActive = serverStrategies.find((s) => s.id === state.activeStrategyId);
          const nextStrategy = existingActive ?? serverStrategies[0];
          const existingScenario = nextStrategy.scenarios.find(
            (sc) => sc.id === state.activeScenarioId,
          );
          const nextScenario = existingScenario ?? nextStrategy.scenarios[0];
          return {
            strategies: serverStrategies,
            activeStrategyId: nextStrategy.id,
            activeScenarioId: nextScenario?.id ?? "",
            selectedNodeId: nextScenario?.capital.id ?? null,
          };
        });
      },

      replaceStrategyId: (oldId, newId) => {
        set((state) => ({
          strategies: state.strategies.map((s) =>
            s.id === oldId ? { ...s, id: newId } : s,
          ),
          activeStrategyId:
            state.activeStrategyId === oldId ? newId : state.activeStrategyId,
        }));
      },

      resetToExample: () => {
        const example = createDefaultExampleStrategy();
        set({
          strategies: [example],
          activeStrategyId: example.id,
          activeScenarioId: example.scenarios[0].id,
          selectedNodeId: example.scenarios[0].capital.id,
        });
      },
    }),
    {
      name: "homeatlas-capital-strategy-v1",
      version: 1,
    },
  ),
);
