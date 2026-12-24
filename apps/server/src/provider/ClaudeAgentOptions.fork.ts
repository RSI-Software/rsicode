import type { AgentInfo as ClaudeAgentInfo } from "@anthropic-ai/claude-agent-sdk";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities, getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { buildSelectOptionDescriptor } from "@t3tools/provider-core/server/snapshotProbe";

// The SDK supplies Claude agents. Keep their normalization and presentation
// separate from upstream's provider initialization, auth and usage probes.
export function parseClaudeInitializationAgents(
  agents: ReadonlyArray<ClaudeAgentInfo> | undefined,
): ReadonlyArray<ClaudeAgentInfo> {
  const agentsByName = new Map<string, ClaudeAgentInfo>();
  for (const agent of agents ?? []) {
    const name = agent.name.trim();
    const description = agent.description.trim();
    if (!name || !description) continue;
    const key = name.toLowerCase();
    if (agentsByName.has(key)) continue;
    const model = agent.model?.trim();
    agentsByName.set(key, { name, description, ...(model ? { model } : {}) });
  }
  return [...agentsByName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

// The probe's `agents` field. An init reply naming no agents omits it, so an
// agentless probe keeps upstream's capability shape.
export function claudeInitializationAgentsField(
  agents: ReadonlyArray<ClaudeAgentInfo> | undefined,
): { readonly agents?: ReadonlyArray<ClaudeAgentInfo> } {
  const parsed = parseClaudeInitializationAgents(agents);
  return parsed.length > 0 ? { agents: parsed } : {};
}

export function withClaudeAgentOptions(
  models: ReadonlyArray<ServerProviderModel>,
  agents: ReadonlyArray<ClaudeAgentInfo>,
): ReadonlyArray<ServerProviderModel> {
  if (agents.length === 0) return models;
  const agentDescriptor = buildSelectOptionDescriptor({
    id: "agent",
    label: "Agent",
    description: "Run this thread as a Claude custom agent.",
    options: [
      {
        value: "default",
        label: "Default",
        description: "Use Claude without a custom main-thread agent.",
        isDefault: true,
      },
      ...agents.map((agent) => ({
        value: agent.name,
        label: agent.name,
        description: agent.description,
      })),
    ],
  });
  return models.map((model) => ({
    ...model,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        ...(model.capabilities?.optionDescriptors ?? []),
        { ...agentDescriptor, customAgentFork: true },
      ],
    }),
  }));
}

export function claudeAgentModelsFieldFork(
  models: ReadonlyArray<ServerProviderModel>,
  agents: ReadonlyArray<ClaudeAgentInfo> = [],
): { readonly models?: ReadonlyArray<ServerProviderModel> } {
  return { models: withClaudeAgentOptions(models, agents) };
}

/**
 * Applies the thread's agent selection in place to the launch args a query is
 * built from: a selected agent overrides a configured `--agent` and "default"
 * clears it. Without a selection the configured args stay as they are.
 */
export function applyClaudeAgentLaunchArg(
  extraArgs: Record<string, string | null>,
  modelSelection: ModelSelection,
): void {
  const selectedAgent = getModelSelectionStringOptionValue(modelSelection, "agent");
  if (selectedAgent === undefined) return;
  delete extraArgs.agent;
  if (selectedAgent !== "default") extraArgs.agent = selectedAgent;
}

export function canApplyClaudeAgentSelectionLiveFork(
  live: { readonly queryIdentity: string; readonly agentFork?: string },
  next: { readonly queryIdentity: string; readonly agentFork?: string },
): boolean {
  return live.agentFork === next.agentFork;
}

// Agent changes require a new process; live model/effort changes keep the agent unchanged.
export function applyClaudeAgentQueryIdentity(
  compiled: { queryIdentity: string; agentFork?: string },
  modelSelection: ModelSelection,
): void {
  const agent = getModelSelectionStringOptionValue(modelSelection, "agent");
  if (agent !== undefined) {
    // Upstream clears queryIdentity after a failed live update; the running agent is unchanged.
    compiled.agentFork = agent;
    compiled.queryIdentity = JSON.stringify([compiled.queryIdentity, { agent }]);
  }
}
