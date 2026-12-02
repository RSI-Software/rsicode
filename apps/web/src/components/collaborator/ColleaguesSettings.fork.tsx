// Fork-only (colleague-collab): Settings → Sharing & access lists the colleagues saved on the
// chosen server, once each, with what they read (team projects and threads shared with them),
// and invites one by a colleague-only link. Removing one ends their access on both servers;
// their devices stay listed under Authorized clients until then.
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText, connectionStatusText } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthClientSession,
  AuthSettingsWriteScope,
  type ColleagueInviteLinkResultFork,
  CollaboratorNameFork,
  type EnvironmentId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowSecond } from "~/hooks/useNowSecond";
import {
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "~/hooks/useSettings";
import { authEnvironment } from "~/state/auth";
import { type EnvironmentPresentation, useEnvironment } from "~/state/environments";
import { useProjects, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentPresentation } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import {
  readPreparedConnection,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatElapsedDurationLabel } from "~/timestampFormat";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { formatAccessTimestamp } from "../settings/ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../settings/itemRows";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { GitHubAccountRowFork } from "./GitHubAccountRow.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import {
  chooseColleagueHomeFork,
  chosenColleagueHomeAtomFork,
  colleagueAttachFailuresAtomFork,
  colleagueHomeAtomFork,
  colleagueKeepersAtomFork,
  colleagueSaversAtomFork,
  colleaguesAtom,
  colleaguesServedFork,
} from "~/state/colleagues.fork";
import { offersColleagueHomeFork } from "./colleagueHome.logic.fork";
import {
  type ColleagueMachineFork,
  type ColleaguePersonFork,
  colleaguePeopleFork,
} from "./colleaguePeople.logic.fork";
import {
  colleagueListStatusFork,
  colleagueSectionHiddenFork,
  colleaguesNotAttachedFork,
} from "./colleaguesSettings.logic.fork";

const removeColleagueCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "remove colleague",
  tag: WS_METHODS.colleagueRemoveFork,
});
const inviteLinkCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:invite-link",
  tag: WS_METHODS.colleagueInviteLinkFork,
});

const isCollaboratorName = Schema.is(CollaboratorNameFork);

type InviteState =
  | { readonly status: "closed" }
  | { readonly status: "open"; readonly error?: string }
  | { readonly status: "creating" }
  | ({ readonly status: "created" } & ColleagueInviteLinkResultFork);

/** The name colleagues see for this server's owner; unset, the server's git user.name stands in. */
function DisplayNameRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canEdit = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const saved = useEnvironmentSettings(props.environmentId, (settings) => settings.displayNameFork);
  const fallback = useServerConfigs().get(props.environmentId)?.displayNameDefaultFork;
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved ?? "";
  const trimmed = value.trim();
  // Settings cap the name at 64 characters; a rejected name stays in the field to fix.
  const valid = trimmed === "" || (trimmed.length <= 64 && isCollaboratorName(trimmed));
  const commit = () => {
    if (draft === null || !valid) return;
    setDraft(null);
    if (trimmed !== (saved ?? "")) updateSettings({ displayNameFork: trimmed });
  };
  return (
    <SettingsRow
      title={gt("Display name")}
      description={gt("What colleagues see you as. Empty, it is your git user.name.")}
      control={
        <Input
          className="w-48"
          aria-label={gt("Display name")}
          placeholder={fallback ?? gt("Your name")}
          disabled={!canEdit}
          aria-invalid={!valid}
          value={value}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      }
    >
      {trimmed === "" && fallback === undefined ? (
        <p role="status" className="pt-2 text-warning text-xs">
          {gt("Colleagues see your machine's name until you set one.")}
        </p>
      ) : null}
    </SettingsRow>
  );
}

/** A link that saves the host and its opener as each other's colleagues and shares no thread. */
function InviteColleagueRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canInvite = useAtomValue(inviteLinkCommand.permissionAtom(props.environmentId));
  const createLink = useAtomCommand(inviteLinkCommand, { reportFailure: false });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(gt("colleague invite link")),
  });
  const [name, setName] = useState("");
  const [state, setState] = useState<InviteState>({ status: "closed" });
  const trimmedName = name.trim();
  if (!canInvite) return null;
  const create = async () => {
    setState({ status: "creating" });
    const linkBaseUrl = readPreparedConnection(props.environmentId)?.httpBaseUrl;
    const result = await createLink({
      environmentId: props.environmentId,
      input: { name: trimmedName, ...(linkBaseUrl === undefined ? {} : { linkBaseUrl }) },
    });
    if (result._tag === "Success") {
      setName("");
      return setState({ status: "created", ...result.value });
    }
    if (isAtomCommandInterrupted(result)) return setState({ status: "open" });
    setState({
      status: "open",
      error:
        collaboratorErrorTextFork(squashAtomCommandFailure(result)) ??
        gt("Could not create a colleague invite."),
    });
  };
  return (
    <SettingsRow
      title={gt("Invite colleague")}
      description={gt("A link that saves you as each other's colleagues. It shares no thread.")}
      control={
        // After a link is made, the same button starts the next invite.
        state.status === "closed" || state.status === "created" ? (
          <Button size="sm" variant="outline" onClick={() => setState({ status: "open" })}>
            {gt("Invite colleague")}
          </Button>
        ) : undefined
      }
    >
      {state.status === "closed" ? null : state.status === "created" ? (
        <div className="flex flex-col gap-2 pt-2">
          <div className="flex items-center gap-2">
            <Input
              readOnly
              aria-label={gt("Colleague invite link")}
              value={state.pairingUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button size="sm" variant="outline" onClick={() => copyToClipboard(state.pairingUrl)}>
              {isCopied ? <CheckIcon /> : <CopyIcon />}
              {isCopied ? gt("Copied") : gt("Copy")}
            </Button>
          </div>
          {state.localOnly ? (
            <p role="status" className="text-warning text-xs">
              {gt("No public address found, so this link works only on your network.")}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-2 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (isCollaboratorName(trimmedName) && state.status === "open") void create();
          }}
        >
          <div className="flex items-center gap-2">
            <Input
              autoFocus
              aria-label={gt("Colleague name")}
              placeholder={gt("Name")}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={!isCollaboratorName(trimmedName) || state.status === "creating"}
            >
              {gt("Create link")}
            </Button>
          </div>
          {state.status === "open" && state.error ? (
            <p role="alert" className="text-destructive text-xs">
              {state.error}
            </p>
          ) : null}
        </form>
      )}
    </SettingsRow>
  );
}

// The shell keeps a loaded thread's title live; the title read covers archived and unloaded ones.
function SharedThreadTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string | undefined;
  readonly settled: boolean;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const title = shell?.title ?? props.title;
  return <li className="truncate">{title ?? (props.settled ? gt("Untitled thread") : null)}</li>;
}

type LinkTone = "live" | "pending" | "down" | "idle";
interface LinkStatus {
  readonly tone: LinkTone;
  readonly label: string;
  readonly tooltip?: string | undefined;
}
const TONE_DOT: Record<LinkTone, string> = {
  live: "bg-success",
  pending: "bg-warning",
  down: "bg-destructive",
  idle: "bg-muted-foreground/30",
};

function LinkStatusItem(props: { readonly direction: string; readonly status: LinkStatus }) {
  const { status } = props;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ConnectionStatusDot
        {...(status.tooltip === undefined ? {} : { tooltipText: status.tooltip })}
        dotClassName={TONE_DOT[status.tone]}
        pingClassName={status.tone === "pending" ? "bg-warning/60" : null}
      />
      <span className="min-w-0 wrap-anywhere">{props.direction}</span>
      <span className={status.tone === "down" ? "text-destructive" : "text-foreground"}>
        {status.label}
      </span>
    </span>
  );
}

/** Their app on this server: any of their sessions here connected now, else the latest. */
function useInboundStatus(
  sessions: ReadonlyArray<AuthClientSession> | null,
  subject: string,
): LinkStatus | null {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowSecond();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (sessions === null) return null;
  const theirs = sessions.filter((session) => session.subject === subject);
  const live = theirs.find((session) => session.connected);
  if (live !== undefined)
    return {
      tone: "live",
      label: gt("Connected"),
      tooltip:
        live.lastConnectedAt === null
          ? undefined
          : gt("Connected for {duration}", {
              duration: formatElapsedDurationLabel(
                DateTime.formatIso(live.lastConnectedAt),
                nowMs,
                m,
              ),
            }),
    };
  const last = theirs
    .map((session) => session.lastConnectedAt)
    .filter((at) => at !== null)
    .map(DateTime.formatIso)
    .toSorted()
    .at(-1);
  return {
    tone: "idle",
    label: gt("Not connected"),
    tooltip:
      last === undefined
        ? undefined
        : gt("Last connected at {time}", { time: formatAccessTimestamp(last, timestampFormat) }),
  };
}

/** Short labels as Saved environments shows them; the reason waits in the tooltip. */
function outboundLink(
  { entry, connection }: EnvironmentPresentation,
  gt: ReturnType<typeof useGT>,
): Pick<LinkStatus, "tone" | "label"> {
  if (!entry.enabled && connection.phase !== "unsupported")
    return { tone: "idle", label: gt("Off", { $context: "environment switched off" }) };
  switch (connection.phase) {
    case "connected":
      return { tone: "live", label: gt("Connected") };
    case "connecting":
      return { tone: "pending", label: gt("Connecting") };
    case "reconnecting":
      return connection.awaitingApproval === true
        ? { tone: "pending", label: gt("Waiting for approval") }
        : { tone: connection.error === null ? "pending" : "down", label: gt("Reconnecting") };
    case "error":
      return { tone: "down", label: gt("Connection failed") };
    case "unsupported":
      return { tone: "down", label: gt("Client not supported") };
    case "offline":
      return { tone: "idle", label: gt("Offline") };
    case "available":
      return { tone: "idle", label: gt("Not connected") };
  }
}

/** Why this app does not attach the colleagues saved on `environmentId`, or null when it does. */
function useNotAttachedReason(environmentId: EnvironmentId): LinkStatus | null {
  const gt = useGT();
  const reason = colleaguesNotAttachedFork({
    keeps: useAtomValue(colleagueKeepersAtomFork).get(environmentId),
    writeDenied: useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope),
  });
  if (reason === null) return null;
  if (reason === "checking") return { tone: "pending", label: gt("Checking") };
  return {
    tone: "idle",
    label: gt("Not connected"),
    tooltip:
      reason === "write-denied"
        ? gt("Connecting to colleagues needs full access to this machine.")
        : gt("This app cannot reach this machine or read its colleagues."),
  };
}

/** This app to their server: its catalog connection once attached, else why it is not. */
function useOutboundStatus(
  environmentId: EnvironmentId,
  notAttached: LinkStatus | null,
): LinkStatus {
  const gt = useGT();
  const m = useMessages();
  const environment = useEnvironment(environmentId);
  const failures = useAtomValue(colleagueAttachFailuresAtomFork);
  if (environment === null) {
    if (failures.has(environmentId))
      return {
        tone: "down",
        label: gt("Connection failed"),
        tooltip:
          collaboratorErrorTextFork(failures.get(environmentId), m) ??
          gt("Their machine did not answer."),
      };
    return notAttached ?? { tone: "pending", label: gt("Connecting") };
  }
  const { connection } = environment;
  return {
    ...outboundLink(environment, gt),
    tooltip:
      connection.phase === "unsupported"
        ? (connectionErrorText(connection, m) ?? connectionStatusText(connection, m))
        : environment.entry.enabled
          ? connectionStatusText(connection, m)
          : undefined,
  };
}

/** This app to one machine of theirs, named by its machine once they have more than one. */
function MachineStatus(props: {
  readonly machine: ColleagueMachineFork;
  readonly name: string;
  readonly named: boolean;
  readonly notAttached: LinkStatus | null;
}) {
  const gt = useGT();
  const status = useOutboundStatus(props.machine.environmentId, props.notAttached);
  // The catalog's own label: `useEnvironment` swaps in the colleague's name for every machine.
  const label =
    useEnvironmentPresentation(props.machine.environmentId).presentation?.entry.target.label ??
    hostOf(props.machine.url);
  const direction = props.named
    ? gt("You → {name} ({machine})", { name: props.name, machine: label })
    : gt("You → {name}", { name: props.name });
  return <LinkStatusItem direction={direction} status={status} />;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function ColleagueRow(props: {
  readonly environmentId: EnvironmentId;
  readonly person: ColleaguePersonFork;
  readonly teamProjects: ReadonlyArray<string>;
  readonly sessions: ReadonlyArray<AuthClientSession> | null;
  readonly canRemove: boolean;
  readonly notAttached: LinkStatus | null;
  readonly reachable: boolean;
}) {
  const gt = useGT();
  const { person } = props;
  // Shares and removal key on the subject; one server lists every machine of a person under it.
  const colleague = {
    subject: person.machines[0]!.subject,
    name: person.name,
    githubLogin: person.githubLogin,
    threadIds: [...new Set(person.machines.flatMap((machine) => machine.threadIds))],
  };
  const inbound = useInboundStatus(props.sessions, colleague.subject);
  const removeColleague = useAtomCommand(removeColleagueCommand);
  const titles = useEnvironmentQuery(
    colleague.threadIds.length === 0
      ? null
      : orchestrationEnvironment.threadTitles({
          environmentId: props.environmentId,
          input: { threadIds: colleague.threadIds },
        }),
  );
  const remove = async () => {
    const confirmed = await requestConfirmDialog(
      gt(
        "Remove {name} from this machine?\nThey lose every thread it shares with them, on every machine of theirs, and each one is asked to forget it. Your other machines that saved {name} keep sharing until you remove them there too.",
        { name: colleague.name },
      ),
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    const result = await removeColleague({
      environmentId: props.environmentId,
      input: { subject: colleague.subject },
    });
    if (result._tag === "Failure") return;
    toastManager.add(
      result.value.endedThere
        ? {
            type: "success",
            title: gt("Removed {name}", { name: colleague.name }),
            description: gt("Their machines that answered forgot you too."),
          }
        : {
            type: "warning",
            title: gt("Removed here; no machine of {name}'s confirmed", { name: colleague.name }),
            description: gt("Their access here has ended. Their machines may still list you."),
          },
    );
  };
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="flex items-center gap-2 text-sm font-medium text-foreground wrap-anywhere">
            <PersonAvatarFork name={colleague.name} githubLogin={colleague.githubLogin} size={20} />
            {colleague.name}
          </h3>
          {props.reachable ? (
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {inbound === null ? null : (
                <LinkStatusItem
                  direction={gt("{name} → you", { name: colleague.name })}
                  status={inbound}
                />
              )}
              {person.machines.map((machine) => (
                <MachineStatus
                  key={machine.environmentId}
                  machine={machine}
                  name={person.name}
                  named={person.machines.length > 1}
                  notAttached={props.notAttached}
                />
              ))}
            </p>
          ) : null}
          <div className="text-xs text-muted-foreground">
            {colleague.threadIds.length === 0 && props.teamProjects.length === 0 ? (
              <p>{gt("Nothing shared with them")}</p>
            ) : null}
            {props.teamProjects.length === 0 ? null : (
              <p>
                {gt("Reads all threads in team projects: {projects}", {
                  projects: props.teamProjects.join(", "),
                })}
              </p>
            )}
            {colleague.threadIds.length === 0 ? null : (
              <ul aria-label={gt("Threads shared with {name}", { name: colleague.name })}>
                {colleague.threadIds.map((threadId) => (
                  <SharedThreadTitle
                    key={threadId}
                    environmentId={props.environmentId}
                    threadId={threadId}
                    title={titles.data?.[threadId]}
                    settled={titles.isSuccess || titles.error !== null}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
        {props.canRemove ? (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            <Button size="xs" variant="destructive-outline" onClick={() => void remove()}>
              {gt("Remove", { $context: "verb, removes a saved colleague" })}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Why the list cannot show now: its machine is off or unreachable, or its read failed. */
function ColleagueListNotice(props: { readonly role: "status" | "alert"; readonly text: string }) {
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <p
        role={props.role}
        className={
          props.role === "alert" ? "text-destructive text-xs" : "text-muted-foreground text-xs"
        }
      >
        {props.text}
      </p>
    </div>
  );
}

/** Saves new colleagues on this machine from now on; the reverse is the same row elsewhere. */
function ColleagueHomeRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const home = useAtomValue(colleagueHomeAtomFork);
  const chosen = useAtomValue(chosenColleagueHomeAtomFork);
  const saves = useAtomValue(colleagueSaversAtomFork).get(props.environmentId);
  if (
    saves !== "yes" ||
    !offersColleagueHomeFork({ home, chosen, environmentId: props.environmentId })
  )
    return null;
  return (
    <SettingsRow
      title={gt("Save new colleagues here")}
      description={gt("New colleagues are saved on one of your machines.")}
      control={
        <Button
          size="xs"
          variant="outline"
          onClick={() => chooseColleagueHomeFork(props.environmentId)}
        >
          {gt("Use this machine")}
        </Button>
      }
    />
  );
}

/** Says why no colleague settings show while none of my machines keeps colleagues, or that they load. */
export function NoColleagueHomeNoticeFork() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const home = useAtomValue(colleagueHomeAtomFork);
  if (home.kind !== "none" && home.kind !== "loading") return null;
  return (
    <SettingsSection {...searchableSetting("colleagues")}>
      <ColleagueListNotice
        role="status"
        text={
          home.kind === "loading"
            ? gt("Loading colleagues…")
            : gt(
                "No machine of yours that keeps colleagues is connected. Connect one with full access.",
              )
        }
      />
    </SettingsSection>
  );
}

export function ColleaguesSettingsFork(props: {
  readonly environmentId: EnvironmentId;
  readonly canRemove: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const configs = useServerConfigs();
  const served = colleaguesServedFork(configs, props.environmentId);
  const environment = useEnvironment(props.environmentId);
  const canRead = useEnvironmentScope(props.environmentId, AuthAccessReadScope);
  const readDenied = useEnvironmentScopeDenied(props.environmentId, AuthAccessReadScope);
  const reads = served && canRead;
  const list = useEnvironmentQuery(reads ? colleaguesAtom(props.environmentId) : null);
  // Every saved colleague reads every thread of a team project here, archived ones included.
  const teamProjects = useProjects()
    .filter((project) => project.environmentId === props.environmentId && project.teamFork)
    .map((project) => project.title);
  const access = useEnvironmentQuery(
    reads
      ? authEnvironment.accessChanges({ environmentId: props.environmentId, input: null })
      : null,
  );
  const notAttached = useNotAttachedReason(props.environmentId);
  const status = colleagueListStatusFork({
    phase: environment?.connection.phase,
    loaded: list.data !== null,
    failed: list.error !== null,
  });
  // A machine with no config yet shows why: still loading, or not reachable.
  const hidden = colleagueSectionHiddenFork({
    readDenied,
    configKnown: configs.has(props.environmentId),
    served,
  });
  // With Local off, access can default to a colleague's or stock machine; still say why none shows.
  if (hidden) return <NoColleagueHomeNoticeFork />;
  if (environment === null) return null;
  const colleagues = list.data ?? [];
  const sessions = access.data?.type === "snapshot" ? access.data.payload.clientSessions : null;
  return (
    <SettingsSection {...searchableSetting("colleagues")}>
      <DisplayNameRow environmentId={props.environmentId} />
      <GitHubAccountRowFork environmentId={props.environmentId} />
      <InviteColleagueRow environmentId={props.environmentId} />
      <ColleagueHomeRow environmentId={props.environmentId} />
      {status === "unreachable" ? (
        <ColleagueListNotice
          role="status"
          text={
            environment.entry.enabled
              ? gt("Cannot reach {machine} ({status}). Colleague links show once it connects.", {
                  machine: environment.label,
                  status: connectionStatusText(environment.connection, m),
                })
              : gt("{machine} is off in Environments. Colleague links show once you turn it on.", {
                  machine: environment.label,
                })
          }
        />
      ) : status === "failed" ? (
        <ColleagueListNotice
          role="alert"
          text={gt("Could not load your colleagues: {error}", { error: list.error ?? "" })}
        />
      ) : null}
      {status === "loading" ? (
        <ColleagueListNotice role="status" text={gt("Loading colleagues…")} />
      ) : status === "ready" && colleagues.length === 0 ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-muted-foreground/60">
            {gt("Colleagues appear here once someone accepts your colleague invite.")}
          </p>
        </div>
      ) : (
        colleaguePeopleFork([{ server: props.environmentId, colleagues }]).map((person) => (
          <ColleagueRow
            key={person.key}
            environmentId={props.environmentId}
            person={person}
            teamProjects={teamProjects}
            sessions={sessions}
            canRemove={props.canRemove}
            notAttached={notAttached}
            reachable={status === "ready"}
          />
        ))
      )}
    </SettingsSection>
  );
}
