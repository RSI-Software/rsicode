// Fork-only (colleague-collab): Settings → Sharing & access lists the colleagues saved on the
// chosen server, each with one status and their machines (not in Environments), and a
// colleague-only invite link. Removing a colleague ends their access on both servers; their devices stay listed
// under Authorized clients until then.
import { useAtomValue } from "@effect/atom-react";
import {
  connectionErrorText,
  connectionStatusText,
  hasSavedBearerRoute,
} from "@t3tools/client-runtime/connection";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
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
} from "@t3tools/contracts/auth";
import {
  COLLABORATOR_SHARE_SCOPES,
  type ColleagueInviteLinkResultFork,
  CollaboratorNameFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, EllipsisIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { authEnvironment } from "~/state/auth";
import { useEnvironment } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { environmentPresentations, useEnvironmentPresentation } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";
import {
  environmentSession,
  readPreparedConnection,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../settings/itemRows";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { removeColleagueCommandFork } from "./colleagues.fork";
import { GitHubAccountRowFork } from "./GitHubAccountRow.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import {
  colleagueAttachFailuresAtomFork,
  colleagueKeepersAtomFork,
  colleaguePeopleAtomFork,
  myColleagueListsAtomFork,
  colleaguesAtom,
  colleaguesServedFork,
  removeColleagueMachineFork,
  removedColleagueMachinesAtomFork,
  setColleagueMachineRemovedFork,
} from "~/state/colleagues.fork";
import {
  type ColleagueMachineFork,
  type ColleaguePersonFork,
  colleagueIdentityFork,
  colleaguePeopleFork,
} from "./colleaguePeople.logic.fork";
import {
  colleagueListStatusFork,
  colleagueSectionHiddenFork,
  colleaguesNotAttachedFork,
} from "./colleaguesSettings.logic.fork";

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
      title={gt`Display name`}
      description={gt`What colleagues see you as. Empty, it is your git user.name.`}
      control={
        <Input
          className="w-48"
          aria-label={gt`Display name`}
          placeholder={fallback ?? gt`Your name`}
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
          {gt`Colleagues see your machine's name until you set one.`}
        </p>
      ) : null}
    </SettingsRow>
  );
}

/** A link that saves the host and its opener as each other's colleagues and shares no thread. */
function InviteColleagueRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const canInvite = useAtomValue(inviteLinkCommand.permissionAtom(props.environmentId));
  const createLink = useAtomCommand(inviteLinkCommand, { reportFailure: false });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget(gt`colleague invite link`),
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
        collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ??
        gt`Could not create a colleague invite.`,
    });
  };
  return (
    <SettingsRow
      title={gt`Invite colleague`}
      description={gt`A link that saves you as each other's colleagues. It shares no thread.`}
      control={
        // After a link is made, the same button starts the next invite.
        state.status === "closed" || state.status === "created" ? (
          <Button size="sm" variant="outline" onClick={() => setState({ status: "open" })}>
            {gt`Invite colleague`}
          </Button>
        ) : undefined
      }
    >
      {state.status === "closed" ? null : state.status === "created" ? (
        <div className="flex flex-col gap-2 pt-2">
          <div className="flex items-center gap-2">
            <Input
              readOnly
              aria-label={gt`Colleague invite link`}
              value={state.pairingUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button size="sm" variant="outline" onClick={() => copyToClipboard(state.pairingUrl)}>
              {isCopied ? <CheckIcon /> : <CopyIcon />}
              {isCopied ? gt`Copied` : gt`Copy`}
            </Button>
          </div>
          {state.localOnly ? (
            <p role="status" className="text-warning text-xs">
              {gt`No public address found, so this link works only on your network.`}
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
              aria-label={gt`Colleague name`}
              placeholder={gt`Name`}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={!isCollaboratorName(trimmedName) || state.status === "creating"}
            >
              {gt`Create link`}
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

/** Why this app does not attach the colleagues saved on `environmentId`, or null when it does. */
function useNotAttachedReason(environmentId: EnvironmentId): string | null {
  const gt = useGT();
  const reason = colleaguesNotAttachedFork({
    keeps: useAtomValue(colleagueKeepersAtomFork).get(environmentId),
    writeDenied: useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope),
  });
  if (reason === null) return null;
  if (reason === "checking") return gt`Checking`;
  return reason === "write-denied"
    ? gt`Connecting to colleagues needs full access to this machine.`
    : gt`This app cannot reach this machine or read its colleagues.`;
}

type Presentation = NonNullable<ReturnType<typeof useEnvironmentPresentation>["presentation"]>;

const isOnline = (presentation: Presentation) =>
  presentation.entry.enabled && presentation.connection.phase === "connected";

// A colleague's machine being off is normal, so its dot is grey; why sits in the tooltip.
/** This app to one machine of theirs: its catalog connection once attached, else why it is not. */
function useMachineTooltip(
  environmentId: EnvironmentId,
  environment: ReturnType<typeof useEnvironmentPresentation>["presentation"],
  notAttached: string | null,
): string {
  const gt = useGT();
  const m = useMessages();
  const failures = useAtomValue(colleagueAttachFailuresAtomFork);
  if (environment === null) {
    if (failures.has(environmentId))
      return (
        collaboratorErrorTextFork(failures.get(environmentId), m) ??
        gt`Their machine did not answer.`
      );
    return notAttached ?? gt`Connecting`;
  }
  const { connection } = environment;
  return connection.phase === "unsupported"
    ? (connectionErrorText(connection, m) ?? connectionStatusText(connection, m))
    : environment.entry.enabled
      ? connectionStatusText(connection, m)
      : gt`Switched off`;
}

/** Points Environments at Colleagues while it hides colleague machines. */
export function ColleagueMachinesLinkFork() {
  const gt = useGT();
  const lists = useAtomValue(myColleagueListsAtomFork).filter((list) => list.colleagues.length > 0);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  // Online first, then switched on and supported, then any: Colleagues opens on a list that loads.
  const rank = (server: EnvironmentId) => {
    const presentation = presentations.get(server);
    if (presentation === undefined) return 1;
    if (isOnline(presentation)) return 0;
    return presentation.entry.enabled && presentation.connection.phase !== "unsupported" ? 1 : 2;
  };
  const keeper = lists.toSorted((a, b) => rank(a.server) - rank(b.server))[0]?.server;
  if (keeper === undefined) return null;
  return (
    <p className={`${ITEM_ROW_CLASSNAME} text-xs text-muted-foreground`}>
      {gt`Colleagues' machines live under their person.`}{" "}
      <Link
        to="/settings/access"
        search={{ machine: keeper }}
        hash="colleagues"
        className="text-foreground underline"
      >
        {gt`Open Colleagues`}
      </Link>
    </p>
  );
}

/** One machine of theirs: how this app reaches it, switched off, or removed from this device. */
function ColleagueMachineRow(props: {
  readonly machine: ColleagueMachineFork;
  /** Its place among their machines: the label while this device holds none, never its address. */
  readonly index: number;
  readonly name: string;
  readonly notAttached: string | null;
  readonly reachable: boolean;
  /** Live here, as the person's status counts it. */
  readonly online: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { machine, online } = props;
  // The catalog's own label: `useEnvironment` swaps in the colleague's name for every machine.
  const presentation = useEnvironmentPresentation(machine.environmentId).presentation;
  const tooltip = useMachineTooltip(machine.environmentId, presentation, props.notAttached);
  const label = presentation?.entry.target.label ?? gt`Machine ${{ number: props.index + 1 }}`;
  const removed = useAtomValue(removedColleagueMachinesAtomFork).has(machine.environmentId);
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled);
  const removeEnvironment = useAtomCommand(removeColleagueMachineFork);
  const remove = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ machine: label }} from this device?\nThis forgets its pairing and cached threads here; ${{ name: props.name }} stays a colleague. Switch it off instead to keep it saved.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    // Marked first: the colleague sync then never pairs it again, and drops one still pairing.
    setColleagueMachineRemovedFork(machine.environmentId, true);
    if (presentation === null) return;
    const result = await removeEnvironment(machine.environmentId);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    setColleagueMachineRemovedFork(machine.environmentId, false);
    toastManager.add({
      type: "error",
      title: gt`Could not remove ${{ machine: label }}`,
      description:
        collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ?? undefined,
    });
  };
  const toggle = async (checked: boolean) => {
    const result = await setEnabled({ environmentId: machine.environmentId, enabled: checked });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: checked ? gt`Could not switch on ${{ label }}` : gt`Could not switch off ${{ label }}`,
      description:
        collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ?? undefined,
    });
  };
  // As the saved row: a rejected client shows off, and stays off without a bearer route to retry.
  const unsupported = presentation?.connection.phase === "unsupported";
  const blocked = unsupported && !hasSavedBearerRoute(presentation.entry);
  const enabled = presentation?.entry.enabled === true && !unsupported;
  return (
    <li className="contents">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {props.reachable || removed ? (
          <ConnectionStatusDot
            {...(removed ? {} : { tooltipText: tooltip })}
            dotClassName={online ? "bg-success" : "bg-muted-foreground/30"}
          />
        ) : null}
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </span>
      <span>{removed ? gt`Removed from this device` : null}</span>
      <span className="flex min-h-7 items-center justify-end gap-2">
        {removed ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => setColleagueMachineRemovedFork(machine.environmentId, false)}
          >
            {gt({ context: "pairs a removed colleague machine with this device again" })`Add back`}
          </Button>
        ) : (
          <>
            {presentation === null ? null : (
              <Switch
                size="sm"
                checked={enabled}
                disabled={blocked}
                aria-label={enabled ? gt`Switch off ${{ label }}` : gt`Switch on ${{ label }}`}
                onCheckedChange={(checked) => void toggle(checked)}
              />
            )}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`More actions for ${{ label }}`}
                  />
                }
              >
                <EllipsisIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem variant="destructive" onClick={() => void remove()}>
                  {gt`Remove from this device…`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        )}
      </span>
    </li>
  );
}

/** Their one status: Online while an app of theirs or a machine of theirs is live here. */
function PersonStatus(props: { readonly online: boolean; readonly lastSeenAt: string | null }) {
  const gt = useGT();
  const lastSeen = useRelativeTimeState(props.online ? null : props.lastSeenAt);
  return (
    <span
      className={`font-normal text-xs ${props.online ? "text-success-foreground" : "text-muted-foreground"}`}
    >
      {props.online
        ? gt({ context: "colleague machine reachable" })`Online`
        : lastSeen.status === "relative"
          ? gt`Last active ${{ time: lastSeen.label }}`
          : gt({ context: "colleague machine unreachable" })`Offline`}
    </span>
  );
}

function ColleagueRow(props: {
  /** Joined from every environment of mine: all their machines, each listing. */
  readonly person: ColleaguePersonFork;
  /** Their machines as this environment saved them: its subjects and last visits. */
  readonly here: ReadonlyArray<ColleagueMachineFork>;
  readonly sessions: ReadonlyArray<AuthClientSession> | null;
  readonly canRemove: boolean;
  readonly notAttached: string | null;
  readonly reachable: boolean;
}) {
  const gt = useGT();
  const { person } = props;
  const listings = new Map(
    person.machines
      .flatMap((machine) => machine.listings)
      .map((listing) => [`${listing.server}\n${listing.subject}`, listing] as const),
  );
  const subjectsHere = new Set(props.here.map((machine) => machine.subject));
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const removedMachines = useAtomValue(removedColleagueMachinesAtomFork);
  // One liveness per machine: its dot and the person's status both read it.
  const liveMachines = new Set(
    person.machines
      .filter((machine) => {
        const presentation = presentations.get(machine.environmentId);
        return (
          props.reachable &&
          presentation !== undefined &&
          isOnline(presentation) &&
          !removedMachines.has(machine.environmentId)
        );
      })
      .map((machine) => machine.environmentId),
  );
  const online =
    liveMachines.size > 0 ||
    (props.reachable &&
      (props.sessions ?? []).some(
        (session) => session.connected && subjectsHere.has(session.subject),
      ));
  const removeColleague = useAtomCommand(removeColleagueCommandFork);
  const remove = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ name: person.name }}?\nThey lose every thread you share with them, on every machine of theirs, and each one is asked to forget you.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    const targets = [...listings.values()];
    const results = await Promise.all(
      targets.map(({ server, subject }) =>
        removeColleague({ environmentId: server, input: { subject } }),
      ),
    );
    const removed = results.flatMap((result) => (result._tag === "Success" ? [result.value] : []));
    const notRemoved = [
      ...new Set(
        targets.flatMap(({ server }, index) =>
          results[index]!._tag === "Success"
            ? []
            : [presentations.get(server)?.entry.target.label ?? server],
        ),
      ),
    ];
    toastManager.add(
      notRemoved.length > 0
        ? {
            type: "error",
            title: gt`Not removed on ${{ machines: notRemoved.join(", ") }}`,
            description: gt`${{ name: person.name }} still has access there. Try Remove again.`,
          }
        : removed.some((result) => result.endedThere)
          ? {
              type: "success",
              title: gt`Removed ${{ name: person.name }}`,
              description: gt`Their machines that answered forgot you too.`,
            }
          : {
              type: "warning",
              title: gt`Removed here; no machine of ${{ name: person.name }}'s confirmed`,
              description: gt`Their access here has ended. Their machines may still list you.`,
            },
    );
  };
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="flex items-center gap-2 text-sm font-medium text-foreground wrap-anywhere">
            <PersonAvatarFork name={person.name} githubLogin={person.githubLogin} size={20} />
            {person.name}
            {props.reachable ? (
              <PersonStatus
                online={online}
                lastSeenAt={
                  props.here
                    .flatMap((machine) => machine.lastSeenAt ?? [])
                    .toSorted()
                    .at(-1) ?? null
                }
              />
            ) : null}
          </h3>
          <ul
            aria-label={gt`${{ name: person.name }}'s machines`}
            className="grid w-fit grid-cols-[auto_auto_auto] items-center gap-x-4 text-xs text-muted-foreground"
          >
            {person.machines.map((machine, index) => (
              <ColleagueMachineRow
                key={machine.environmentId}
                machine={machine}
                index={index}
                name={person.name}
                notAttached={props.notAttached}
                reachable={props.reachable}
                online={liveMachines.has(machine.environmentId)}
              />
            ))}
          </ul>
        </div>
        {props.canRemove ? (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            <Button size="xs" variant="destructive-outline" onClick={() => void remove()}>
              {gt({ context: "verb, removes a saved colleague" })`Remove`}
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
  // Invite needs the whole share grant, so missing any of it says why Invite is gone.
  const saveDenied = useAtomValue(
    environmentSession.sessionStateAtom(props.environmentId),
    (session) => COLLABORATOR_SHARE_SCOPES.some((scope) => sessionDeniesScope(session, scope)),
  );
  const reads = served && canRead;
  const list = useEnvironmentQuery(reads ? colleaguesAtom(props.environmentId) : null);
  const access = useEnvironmentQuery(
    reads
      ? authEnvironment.accessChanges({ environmentId: props.environmentId, input: null })
      : null,
  );
  const notAttached = useNotAttachedReason(props.environmentId);
  const joinedPeople = useAtomValue(colleaguePeopleAtomFork);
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
  if (environment === null) return null;
  // Says why, so the picker above is the way out rather than a blank page.
  if (hidden) {
    return (
      <SettingsSection {...searchableSetting("colleagues")}>
        <ColleagueListNotice
          role="status"
          text={
            readDenied
              ? gt`Saving colleagues needs full access to your machine.`
              : gt`${{ name: environment.label }} runs a T3 Code version that cannot save colleagues.`
          }
        />
      </SettingsSection>
    );
  }
  const colleagues = list.data ?? [];
  const sessions = access.data?.type === "snapshot" ? access.data.payload.clientSessions : null;
  // One row per person: machines this environment still splits, another of mine may join.
  const rows = new Map<
    EnvironmentId,
    { joined: ColleaguePersonFork; here: ColleagueMachineFork[] }
  >();
  for (const local of colleaguePeopleFork([{ server: props.environmentId, colleagues }])) {
    const joined =
      joinedPeople.find((candidate) =>
        candidate.machines.some((machine) => machine.environmentId === local.key),
      ) ?? local;
    const row = rows.get(joined.key) ?? { joined, here: [] };
    row.here.push(...local.machines);
    rows.set(joined.key, row);
  }
  return (
    <SettingsSection {...searchableSetting("colleagues")}>
      <DisplayNameRow environmentId={props.environmentId} />
      <GitHubAccountRowFork environmentId={props.environmentId} />
      <InviteColleagueRow environmentId={props.environmentId} />
      {saveDenied ? (
        <ColleagueListNotice
          role="status"
          text={gt`Saving colleagues needs full access to your machine.`}
        />
      ) : null}
      {status === "unreachable" ? (
        <ColleagueListNotice
          role="status"
          text={
            environment.entry.enabled
              ? gt`Cannot reach ${{ machine: environment.label }} (${{ status: connectionStatusText(environment.connection, m) }}). Colleague links show once it connects.`
              : gt`${{ machine: environment.label }} is off in Environments. Colleague links show once you turn it on.`
          }
        />
      ) : status === "failed" ? (
        <ColleagueListNotice
          role="alert"
          text={gt`Could not load your colleagues: ${{ error: list.error ?? "" }}`}
        />
      ) : null}
      {status === "loading" ? (
        <ColleagueListNotice role="status" text={gt`Loading colleagues…`} />
      ) : status === "ready" && colleagues.length === 0 ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-muted-foreground/60">
            {gt`Colleagues appear here once someone accepts your colleague invite.`}
          </p>
        </div>
      ) : (
        [...rows.values()].map(({ joined, here }) => (
          <ColleagueRow
            key={joined.key}
            // Name and picture as this environment holds them: another may be offline with old ones.
            person={{
              ...joined,
              ...colleagueIdentityFork(here.toSorted((a, b) => a.savedAt.localeCompare(b.savedAt))),
            }}
            here={here}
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
