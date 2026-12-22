#!/usr/bin/env node

// The Linear side of the fork sync: its attention, refold, and decision issues.
//   settled        prints an agent job that settled without a push, for the sync input key
//   refold <tag>   files the refold issue after a stable cut, unless one is open
// The mirror job runs this before any install: import nothing that needs node_modules.

import { realRunner, runRequire, type CommandRunner } from "./lib/fork-sync-git.ts";

const API_URL = "https://api.linear.app/graphql";
/** A personal API key: rsi-agent runs a label only for an active member, never for an app. */
export const LINEAR_KEY_ENV = "RSI_SYNC_LINEAR_KEY";
const TEAM = "RSI";
const FILED_STATE = "Triage";
const CLOSED_STATE = "Done";

/** Starts rsi-agent's `.rsi-agent/workflows/fork-sync.md`, which consumes it as the job starts. */
export const AGENT_LABEL = "rsi:fork-sync";
export const ATTENTION_TITLES = ["rsi sync blocked", "rsi sync failed"];
/** Filed after each stable cut; only a landing closes it. */
export const REFOLD_TITLES = ["rsi refold"];

/** rsi-agent's one status comment per issue. Linear shows HTML comments as text, so markers are link definitions. */
const AGENT_STATUS_MARKER = "[//]: # (rsi:fork-sync)";

export interface AgentStatus {
  /** `running`, `queued`, or how the job settled: `pushed`, `unchanged`, `blocked`, `refused`, … */
  readonly state: string;
  readonly updatedAt: string;
}

export interface LinearIssue {
  readonly identifier: string;
  readonly number: number;
  readonly description: string;
  readonly labels: ReadonlyArray<string>;
  readonly agent: AgentStatus | null;
}

/**
 * The heading holds the run's state and the summary names how a write settled:
 * "fork-sync on RSI-1: blocked to `sync/resolution`: …". Linear may turn the issue key into a link.
 */
export const agentState = (body: string): string => {
  const heading = /^#+ .*·\s*\S+\s+(queued|running|done|failed)\b/m.exec(body)?.[1];
  if (heading === "queued" || heading === "running") return heading;
  return (
    /^fork-sync on .+?: (\w+)(?: `[0-9a-f]+`)? to `/m.exec(body)?.[1] ?? heading ?? "unreadable"
  );
};

export type Linear = ReturnType<typeof linearClient>;

/** `repository` is the `repo` label that files, finds, and routes the issues. */
export const linearClient = (runner: CommandRunner, root: string, repository: string) => {
  const query = <T>(text: string, variables: Record<string, unknown>): T => {
    const key = process.env[LINEAR_KEY_ENV];
    if (!key) throw new Error(`Linear: ${LINEAR_KEY_ENV} is not set`);
    // The driver is synchronous, so curl sends it; the key travels on stdin, never in argv.
    const quote = (value: string) => `"${value.replace(/[\\"]/g, "\\$&")}"`;
    const out = runRequire(
      runner,
      "curl",
      ["-q", "--silent", "--show-error", "--max-time", "30", "--config", "-", API_URL],
      {
        cwd: root,
        input: [
          `header = ${quote(`Authorization: ${key}`)}`,
          'header = "Content-Type: application/json"',
          `data = ${quote(JSON.stringify({ query: text, variables }))}`,
        ].join("\n"),
      },
    );
    let answer: { data?: T; errors?: ReadonlyArray<{ message: string }> };
    try {
      answer = JSON.parse(out);
    } catch {
      throw new Error("Linear answered without JSON");
    }
    if (answer.errors?.length || !answer.data)
      throw new Error(`Linear: ${answer.errors?.map(({ message }) => message).join("; ")}`);
    return answer.data;
  };
  const mutate = <T>(text: string, variables: Record<string, unknown>): T => {
    const [result] = Object.values(
      query<Record<string, T & { success: boolean }>>(text, variables),
    );
    if (!result?.success) throw new Error(`Linear refused: ${text.split("{")[1]!.trim()}`);
    return result;
  };
  const stateId = (name: string) => {
    const { workflowStates } = query<{ workflowStates: { nodes: Array<{ id: string }> } }>(
      `query State($team: String!, $name: String!) { workflowStates(filter: { team: { key: { eq: $team } }, name: { eq: $name } }) { nodes { id } } }`,
      { team: TEAM, name },
    );
    const id = workflowStates.nodes[0]?.id;
    if (id === undefined) throw new Error(`Linear: team ${TEAM} has no ${name} state`);
    return id;
  };
  const labelId = (name: string) => {
    const { issueLabels } = query<{
      issueLabels: { nodes: Array<{ id: string; team: { key: string } | null }> };
    }>(
      `query Label($name: String!) { issueLabels(filter: { name: { eq: $name } }) { nodes { id team { key } } } }`,
      { name },
    );
    const id = issueLabels.nodes.find(({ team }) => team === null || team.key === TEAM)?.id;
    if (id === undefined) throw new Error(`Linear: no ${name} label`);
    return id;
  };
  const update = (id: string, input: Record<string, unknown>): void => {
    mutate(
      `mutation Update($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
      { id, input },
    );
  };
  const comment = (issueId: string, body: string): string =>
    mutate<{ comment: { id: string } }>(
      `mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }`,
      { input: { issueId, body } },
    ).comment.id;

  return {
    /** Open issues whose title starts with one of `titles`, newest first. */
    open: (titles: ReadonlyArray<string>): ReadonlyArray<LinearIssue> =>
      query<{
        issues: {
          nodes: Array<{
            identifier: string;
            number: number;
            description: string | null;
            labels: { nodes: Array<{ name: string }> };
            comments: { nodes: Array<{ body: string; updatedAt: string }> };
          }>;
        };
      }>(
        `query Open($filter: IssueFilter!, $marker: String!) { issues(first: 50, filter: $filter) { nodes { identifier number description labels { nodes { name } } comments(first: 1, filter: { body: { startsWith: $marker }, user: { app: { eq: true } } }) { nodes { body updatedAt } } } } }`,
        {
          filter: {
            team: { key: { eq: TEAM } },
            labels: { some: { name: { eq: repository } } },
            state: { type: { nin: ["completed", "canceled", "duplicate"] } },
            or: titles.map((title) => ({ title: { startsWith: title } })),
          },
          marker: AGENT_STATUS_MARKER,
        },
      )
        .issues.nodes.map(({ labels, comments, description, ...issue }) => ({
          ...issue,
          description: description ?? "",
          labels: labels.nodes.map(({ name }) => name),
          agent:
            comments.nodes[0] === undefined
              ? null
              : {
                  state: agentState(comments.nodes[0].body),
                  updatedAt: comments.nodes[0].updatedAt,
                },
        }))
        .toSorted((left, right) => right.number - left.number),
    /** The agent label goes on after filing, so rsi-agent sees it added to an issue the `repo` label already routes. */
    create: (title: string, description: string, agent: boolean): string => {
      const { teams } = query<{ teams: { nodes: Array<{ id: string }> } }>(
        `query Team($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }`,
        { key: TEAM },
      );
      const { identifier } = mutate<{ issue: { identifier: string } }>(
        `mutation File($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier } } }`,
        {
          input: {
            teamId: teams.nodes[0]?.id,
            stateId: stateId(FILED_STATE),
            labelIds: [labelId(repository)],
            title,
            description,
          },
        },
      ).issue;
      if (agent) update(identifier, { addedLabelIds: [labelId(AGENT_LABEL)] });
      return identifier;
    },
    /**
     * Rewrite the title and description in place. `readd` drops a label still on the issue
     * first: only a real label change fires a webhook.
     */
    edit: (
      issue: string,
      title: string,
      description: string,
      relabel: "add" | "readd" | null,
    ): void => {
      const label = relabel === null ? [] : [labelId(AGENT_LABEL)];
      if (relabel === "readd") update(issue, { removedLabelIds: label });
      update(issue, {
        title,
        description,
        ...(relabel === null ? {} : { addedLabelIds: label }),
      });
    },
    close: (issue: string, reason: string): void => {
      comment(issue, reason);
      update(issue, { stateId: stateId(CLOSED_STATE) });
    },
    /** This key's own comment opening with `marker`. */
    ownComment: (issue: string, marker: string): string | null =>
      query<{ issue: { comments: { nodes: Array<{ id: string }> } } }>(
        `query Own($issue: String!, $marker: String!) { issue(id: $issue) { comments(first: 1, filter: { body: { startsWith: $marker }, user: { isMe: { eq: true } } }) { nodes { id } } } }`,
        { issue, marker },
      ).issue.comments.nodes[0]?.id ?? null,
    comment,
    editComment: (id: string, body: string): void => {
      mutate(
        `mutation EditComment($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }`,
        { id, input: { body } },
      );
    },
  };
};

/**
 * Jobs whose result can earn the driver's one retry. A push reruns the sync by itself, and a
 * blocked job waits for a human.
 */
export const settledJobs = (issues: ReadonlyArray<LinearIssue>): ReadonlyArray<string> =>
  issues.flatMap(({ identifier, agent }) =>
    agent === null || ["queued", "running", "pushed", "blocked"].includes(agent.state)
      ? []
      : [`${identifier} ${agent.state} ${agent.updatedAt}`],
  );

export const fileRefold = (linear: Linear, tag: string): string => {
  const open = linear.open(REFOLD_TITLES)[0];
  if (open !== undefined) return `${open.identifier} is already open`;
  return `filed ${linear.create(
    `rsi refold (${tag})`,
    `Stable \`${tag}\` is cut, so fold the \`rsi\` stack now: follow the fork-sync skill's Fold section with \`--refold\`, since the trunk already has its upstream tag. Fold what earns it; when nothing does, hand off nothing.`,
    true,
  )}`;
};

if (import.meta.main) {
  const [command, tag] = process.argv.slice(2);
  try {
    const linear = linearClient(realRunner, process.cwd(), process.env.GITHUB_REPOSITORY ?? "");
    if (command === "settled")
      process.stdout.write(settledJobs(linear.open(ATTENTION_TITLES)).join(", "));
    else if (command === "refold" && tag) process.stdout.write(`${fileRefold(linear, tag)}\n`);
    else throw new Error("usage: fork-sync-linear.ts settled | refold <tag>");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
