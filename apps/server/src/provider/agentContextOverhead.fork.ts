import { forkPullRequestWatchByteDelta } from "@t3tools/provider-core/server/RuntimeInstructions.fork";

// Exact bytes the fork's instructions and MCP tools add (agentContextBudget.json stays upstream's).
const forkContextOverhead = {
  claudeSystemAppendBytes: 1505,
  codexAdditionalContextBytes: 1503,
  mcpToolListJsonBytes: 4929,
};

export function subtractForkContextOverhead(measured: typeof forkContextOverhead): void {
  const prWatchDelta = forkPullRequestWatchByteDelta();
  measured.claudeSystemAppendBytes -= forkContextOverhead.claudeSystemAppendBytes + prWatchDelta;
  measured.codexAdditionalContextBytes -=
    forkContextOverhead.codexAdditionalContextBytes + prWatchDelta;
  measured.mcpToolListJsonBytes -= forkContextOverhead.mcpToolListJsonBytes;
}
