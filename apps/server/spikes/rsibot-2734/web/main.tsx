import "./styles.css";
import { Button } from "@rsi/ui/button";
import { Card, CardHeader, CardTitle, CardContent, CardAction, CardFooter } from "@rsi/ui/card";
import { Chip } from "@rsi/ui/chip";
import { Disclosure } from "@rsi/ui/disclosure";
import { Empty } from "@rsi/ui/empty";
import { Textarea } from "@rsi/ui/input";
import { MakerLogo } from "@rsi/ui/maker-logo";
import { Mark, type State } from "@rsi/ui/mark";
import { Notice } from "@rsi/ui/notice";
import { Page } from "@rsi/ui/page";
import { Prose } from "@rsi/ui/prose";
import { Shell, ShellTile, type ShellRecord } from "@rsi/ui/shell";
import { useTheme } from "@rsi/ui/theme-switch";
import { Toaster, toast } from "@rsi/ui/toast";
import { Trail } from "@rsi/ui/trail";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@rsi/ui/dialog";
import { toEpochMillis } from "effect/DateTime";
import {
  ArrowRight,
  ArrowUp,
  BotMessageSquare,
  Boxes,
  CornerDownRight,
  GitBranch,
  MessageSquare,
  Network,
  Pi,
  Reply,
  Send,
  UserRound,
  Workflow,
  RotateCcw,
  Square,
  Play,
  FlaskConical,
  Radio,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createReader, caption, speaker, type Space, type Thread } from "./runtime";

const clock = new Intl.DateTimeFormat("en-NZ", {
  timeZone: "Pacific/Auckland",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

function icon(provider: string) {
  return provider === "pi" ? (
    <Pi />
  ) : (
    <MakerLogo model={provider === "codex" ? "openai" : "claude"} />
  );
}
function state(thread: Thread): State {
  if (thread.busy) return "busy";
  if (thread.status === "failed") return "danger";
  return thread.status === "completed" ? "ok" : "idle";
}
function href(thread: Thread) {
  return "#thread/" + encodeURIComponent(thread.id);
}
function useSpace() {
  const [space, setSpace] = useState<Space>();
  const [online, setOnline] = useState(false);
  const [error, setError] = useState("");
  const reload = useRef(() => {});
  useEffect(() => {
    const readSpace = createReader();
    const events = new EventSource("/api/events");
    let loading = false,
      requested = false,
      closed = false;
    let retry: number | undefined;
    const load = async () => {
      if (closed) return;
      if (loading) {
        requested = true;
        return;
      }
      loading = true;
      window.clearTimeout(retry);
      try {
        const response = await fetch("/api/state", {
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error("Space unavailable");
        const next = readSpace(await response.json());
        if (closed) return;
        setSpace(next);
        setError("");
      } catch (e) {
        if (closed) return;
        console.error(e);
        setError("Couldn’t refresh the Space. Retrying…");
        retry = window.setTimeout(load, 2500);
      } finally {
        loading = false;
        if (requested) {
          requested = false;
          void load();
        }
      }
    };
    reload.current = load;
    events.onopen = () => {
      setOnline(true);
      void load();
    };
    let scheduled: number | undefined;
    events.onmessage = () => {
      scheduled ??= window.setTimeout(() => {
        scheduled = undefined;
        void load();
      }, 65);
    };
    events.onerror = () => setOnline(false);
    void load();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      window.clearTimeout(scheduled);
      events.close();
    };
  }, []);
  return { space, error, online, reload };
}

async function post(path: string, body: object) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok || result?.error) throw Error(result?.error ?? "Request failed");
  return result;
}

function workflowName(row: Space["workflows"][number], space: Space) {
  return row.threadId ? space.byId.get(row.threadId) : undefined;
}
function Workflows({
  space,
  disabled,
  reload,
}: {
  space: Space;
  disabled: boolean;
  reload: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [second, setSecond] = useState(false);
  const event = second && space.secondEvent ? space.secondEvent : space.exampleEvent;
  const redelivery = space.workflows.some((w) => w.deliveryId === event.deliveryId);
  async function trigger() {
    if (pending || disabled) return;
    setPending(true);
    setError("");
    try {
      const result = await post("workflow", event);
      reload();
      toast({
        title:
          result?.duplicate === true
            ? "Duplicate event ignored"
            : redelivery
              ? "Event redelivered"
              : "Workflow event sent",
        state: "ok",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Event delivery failed");
    } finally {
      setPending(false);
    }
  }
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle icon={<Workflow />}>Workflows</CardTitle>
        <CardAction>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || disabled}
            onClick={trigger}
            icon={redelivery ? <RotateCcw /> : <Play />}
          >
            {pending ? "Sending…" : redelivery ? "Redeliver" : "Run workflow"}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid min-h-0 max-h-56 gap-2 overflow-y-auto">
        {space.secondEvent && (
          <div className="flex flex-wrap gap-1">
            <Chip
              icon={icon("claude")}
              lamp={!second ? "ok" : undefined}
              aria-pressed={!second}
              onClick={() => setSecond(false)}
            >
              Release notes
            </Chip>
            <Chip
              icon={icon("codex")}
              lamp={second ? "ok" : undefined}
              aria-pressed={second}
              onClick={() => setSecond(true)}
            >
              Test plan
            </Chip>
          </div>
        )}
        {space.workflows.map((w) => {
          const t = workflowName(w, space);
          return t ? (
            <div key={w.id} className="flex flex-wrap items-center justify-between gap-1">
              <Chip
                lamp={state(t)}
                icon={icon(t.provider)}
                onClick={() => (location.hash = href(t))}
              >
                {t.label}
              </Chip>
              <span className="text-xs text-muted-foreground">{t.status}</span>
            </div>
          ) : (
            <Mark key={w.id} state={w.status === "failed" ? "danger" : "idle"}>
              {w.title} · {w.status}
            </Mark>
          );
        })}
        <Disclosure summary={redelivery ? "Same event · inspect payload" : "Sample event"}>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-xs wrap-anywhere">
            {JSON.stringify(event, null, 2)}
          </pre>
        </Disclosure>
        {error && <Notice state="danger" title={error} />}
      </CardContent>
    </Card>
  );
}

function Activity({ space }: { space: Space }) {
  const label = (raw: string, id?: string) => {
    const thread = space.byId.get(id ?? raw);
    if (thread) return <Chip onClick={() => (location.hash = href(thread))}>{thread.label}</Chip>;
    return raw;
  };
  const items = space.activity.map((event, index) => ({
    id: String(index),
    mark:
      event.tool === "delegate_task" ? (
        <GitBranch />
      ) : event.tool === "t3_thread_send" ? (
        <Reply />
      ) : (
        <MessageSquare />
      ),
    title: (
      <>
        {label(event.from, event.fromId)}
        <ArrowRight className="size-3.5 text-muted-foreground" />
        {label(event.to, event.toId === event.fromId ? undefined : event.toId)}
      </>
    ),
    detail: (
      <div className="grid min-w-0 gap-1 wrap-anywhere">
        <span className="font-mono text-xs text-muted-foreground">
          {event.tool}
          {event.delivery && " · " + event.delivery}
        </span>
        {event.detail.length > 165 ? (
          <Disclosure summary={event.detail.slice(0, 62) + "…"}>
            <span className="whitespace-pre-wrap">{event.detail}</span>
          </Disclosure>
        ) : (
          <span className="whitespace-pre-wrap">{event.detail}</span>
        )}
      </div>
    ),
  }));
  return (
    <Card className="min-h-0 lg:flex-1">
      <CardHeader>
        <CardTitle icon={<Network />}>MCP intercom</CardTitle>
        <CardAction>
          <Chip tone="solid">
            {items.length} {items.length === 1 ? "call" : "calls"}
          </Chip>
        </CardAction>
      </CardHeader>
      <CardContent className="min-h-0 overflow-y-auto">
        {items.length ? (
          <Trail label="MCP calls" items={items.reverse()} />
        ) : (
          <Empty icon={<GitBranch />} title="No calls yet">
            Delegation, messages and replies appear here.
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

function App() {
  const theme = useTheme();
  const { space, error, online, reload } = useSpace();
  const [path, setPath] = useState(location.hash);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [simOpen, setSimOpen] = useState(false);
  const [stopRun, setStopRun] = useState<string>();
  const requests = useRef(new Map<string, { text: string; requestId: string }>());
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const thread = space?.threads.find((t) => href(t) === path) ?? space?.lead;
  const messages = thread?.messages;
  useEffect(() => {
    const change = () => setPath(location.hash);
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    follow.current = true;
    setStopRun(undefined);
  }, [thread?.id]);
  useEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [thread?.id, messages?.length, messages?.at(-1)?.text]);
  if (!space || !thread)
    return (
      <div className="mx-auto max-w-lg p-6">
        <Notice state={error ? "warn" : "busy"} title={error || "Opening the Space…"} />
      </div>
    );
  const { lead, threads, byId } = space;
  const parent = thread.parentId ? byId.get(thread.parentId) : undefined;
  const childThreads = space.children.get(thread.id) ?? [];
  const lineage: Thread[] = [];
  for (let at = parent; at; at = at.parentId ? byId.get(at.parentId) : undefined)
    lineage.unshift(at);
  const records: ShellRecord[] = threads.map((t) => ({
    id: t.id,
    label: caption(t),
    href: href(t),
    icon: icon(t.provider),
    state: state(t),
    depth: t.depth,
    detail: t.title,
    group: t.group,
    keywords: [t.lane, t.projection.thread.modelSelection.model],
    figure: <Mark aria-label={t.status} state={state(t)} />,
  }));
  const text =
    drafts[thread.id] ?? (thread === lead && !thread.messages.length ? space.sample : "");
  const locked = !!error || !online;
  const sending = pending === thread.id;
  const disabled = !!pending || thread.busy || !text.trim() || locked;
  const runId = thread.runtime?.activeRunId;
  async function dispatch(stop = false) {
    if (!thread || pending || locked || (!stop && disabled)) return;
    const id = thread.id;
    setPending(id);
    setErrors((prev) => ({ ...prev, [id]: "" }));
    try {
      if (stop) await post("stop", { threadId: id, runId: stopRun });
      else {
        const prior = requests.current.get(id);
        const request =
          prior?.text === text.trim()
            ? prior
            : { text: text.trim(), requestId: crypto.randomUUID() };
        requests.current.set(id, request);
        await post("send", { ...request, threadId: id });
        requests.current.delete(id);
        setDrafts((prev) => ({ ...prev, [id]: "" }));
        follow.current = true;
      }
      reload.current();
    } catch (e) {
      setErrors((prev) => ({
        ...prev,
        [id]: e instanceof Error ? e.message : "Unable to reach the thread.",
      }));
    } finally {
      setPending("");
      setStopRun(undefined);
    }
  }
  return (
    <Shell
      home={href(lead)}
      homeLabel="rsibot"
      sections={[]}
      path={href(thread)}
      current={{ section: "overview" }}
      theme={theme}
      brand={
        <ShellTile
          href={href(lead)}
          mark={<BotMessageSquare />}
          label="rsibot"
          detail={space.space}
        />
      }
      pane={{ label: "Threads", records }}
      crumbs={[
        { label: space.space, href: href(lead) },
        ...lineage.map((t) => ({ label: t.label, href: href(t) })),
        { label: thread.label },
      ]}
      actions={<Chip lamp={locked ? "warn" : "ok"}>{locked ? "Reconnecting" : "Connected"}</Chip>}
    >
      <Page
        title={space.space}
        dashboard
        fill
        className="gap-4 lg:h-full"
        icon={<Boxes />}
        actions={
          <>
            <Chip tone="solid" icon={<Network />}>
              Orchestrator V2
            </Chip>
            <Chip icon={space.mode === "live" ? <Radio /> : <FlaskConical />}>
              {space.mode === "live" ? "Live inference" : "Simulation"}
            </Chip>
          </>
        }
        bar={
          <div className="flex flex-wrap gap-2 md:hidden">
            {threads.map((t) => (
              <Chip
                key={t.id}
                lamp={state(t)}
                icon={icon(t.provider)}
                onClick={() => (location.hash = href(t))}
              >
                {t.label}
              </Chip>
            ))}
          </div>
        }
      >
        {error && <Notice title={error} />}
        <div className="grid min-h-0 flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-5 lg:grid-rows-1">
          <Card className="min-h-0 lg:col-span-3 lg:h-full">
            <CardHeader>
              <CardTitle icon={icon(thread.provider)}>{caption(thread)}</CardTitle>
              <CardAction>
                <Mark state={state(thread)} variant="chip">
                  {thread.status === "idle"
                    ? "Ready"
                    : thread.status.charAt(0).toUpperCase() + thread.status.slice(1)}
                </Mark>
              </CardAction>
            </CardHeader>
            <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
              <div
                ref={feed}
                role="log"
                aria-label="Conversation"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
                }}
                className="max-h-96 min-h-0 flex-1 overflow-y-auto pr-1 lg:max-h-none"
              >
                {!thread.messages.length ? (
                  <Empty
                    icon={<MessageSquare />}
                    title={thread === lead ? "What should we work on?" : "Waiting for a message"}
                    className="my-2"
                  >
                    {thread === lead
                      ? "Send the example to launch Claude and Codex. Watch them exchange messages and delegate work."
                      : thread.title}
                  </Empty>
                ) : (
                  <Trail
                    label="Messages"
                    items={thread.messages.map((m) => {
                      const assistant = m.type === "assistant_message";
                      const sender = speaker(space, thread, m);
                      const peer =
                        !assistant && m.senderThreadId ? byId.get(m.senderThreadId) : undefined;
                      return {
                        id: m.id,
                        title: peer ? (
                          <>
                            <Chip onClick={() => (location.hash = href(peer))}>{sender}</Chip>
                            <ArrowRight className="size-3.5" />
                            {thread.label}
                          </>
                        ) : (
                          sender
                        ),
                        mark: assistant ? (
                          icon(thread.provider)
                        ) : sender === "You" ? (
                          <UserRound />
                        ) : (
                          <CornerDownRight />
                        ),
                        meta: clock.format(toEpochMillis(m.startedAt ?? m.updatedAt)),
                        detail: <Prose text={m.text} media={false} className="wrap-anywhere" />,
                      };
                    })}
                  />
                )}
              </div>
              {thread.busy && (
                <div className="flex items-center justify-between">
                  <Mark state="busy">{thread.run?.providerStartingLabel ?? "Working…"}</Mark>
                  {runId && (
                    <Button
                      variant="outline"
                      size="sm"
                      icon={<Square />}
                      disabled={!!pending || locked}
                      onClick={() => setStopRun(runId)}
                    >
                      Stop run
                    </Button>
                  )}
                </div>
              )}
              {thread.kind === "workflow" &&
                ["cancelled", "interrupted", "failed"].includes(thread.status) && (
                  <Button
                    icon={<RotateCcw />}
                    variant="outline"
                    disabled={!!pending || locked}
                    onClick={async () => {
                      setPending(thread.id);
                      try {
                        await post("retry", {
                          threadId: thread.id,
                          runId: thread.projection.runs.at(-1)?.id,
                        });
                        setErrors((prev) => ({ ...prev, [thread.id]: "" }));
                        reload.current();
                      } catch {
                        setErrors((prev) => ({
                          ...prev,
                          [thread.id]: "Could not retry this workflow.",
                        }));
                      } finally {
                        setPending("");
                      }
                    }}
                  >
                    Retry workflow
                  </Button>
                )}
              {thread.runtime?.lastError && (
                <Notice title={thread.runtime.lastError} state="danger" />
              )}
              {childThreads.length > 0 && (
                <div className="flex max-h-24 flex-wrap items-center gap-2 overflow-y-auto pb-1">
                  <span className="text-xs text-muted-foreground">
                    {thread.children?.liveCount
                      ? thread.children.liveCount + " active"
                      : "Child threads"}
                  </span>
                  {childThreads.map((t) => (
                    <Chip
                      key={t.id}
                      icon={icon(t.provider)}
                      lamp={state(t)}
                      onClick={() => (location.hash = href(t))}
                    >
                      {t.label}
                    </Chip>
                  ))}
                </div>
              )}
              {errors[thread.id] && <Notice title={errors[thread.id]} state="danger" />}
            </CardContent>
            <CardFooter className="grid gap-2 pt-4">
              {thread.kind !== "workflow" && (
                <Textarea
                  key={thread.id}
                  label={"Message " + thread.label}
                  value={text}
                  maxLength={4000}
                  disabled={sending}
                  onValueChange={(value) => setDrafts((prev) => ({ ...prev, [thread.id]: value }))}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void dispatch();
                    }
                  }}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {thread === lead && space.mode === "simulation" ? (
                  <Button
                    icon={<FlaskConical />}
                    size="sm"
                    variant="outline"
                    onClick={() => setSimOpen(true)}
                    disabled={sending}
                  >
                    Scenarios
                  </Button>
                ) : thread === lead ? (
                  <span>Shift + Enter for a new line</span>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ArrowUp />}
                    onClick={() => (location.hash = href(parent ?? lead))}
                  >
                    Back to {(parent ?? lead).label}
                  </Button>
                )}
                {thread.kind !== "workflow" && (
                  <Button icon={<Send />} disabled={disabled} onClick={() => dispatch()}>
                    {sending ? "Sending…" : "Send"}
                  </Button>
                )}
              </div>
            </CardFooter>
          </Card>
          <div className="flex min-h-0 min-w-0 flex-col gap-4 lg:col-span-2 lg:h-full">
            <Workflows space={space} disabled={locked} reload={reload.current} />
            <Activity space={space} />
          </div>
        </div>
        {thread === lead && space.mode === "simulation" && (
          <Dialog open={simOpen} onOpenChange={setSimOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Simulation scenarios</DialogTitle>
                <DialogDescription>
                  Choose a request, then press Send. Simulations use scripted replies.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-2">
                {[
                  [space.sample, "Cross-provider review"],
                  ["[twins]", "Two Codex lanes"],
                  ["[cancel tree]", "Stop a running parent and child"],
                  ["[failed child]", "Child provider failure"],
                  ["[repeat]", "Retry the same delegation"],
                  ["[unsafe peer]", "Block a message outside the group"],
                ].map(([request, label]) => (
                  <Button
                    key={label}
                    variant="outline"
                    icon={<FlaskConical />}
                    onClick={() => {
                      setDrafts((prev) => ({ ...prev, [lead.id]: request }));
                      setSimOpen(false);
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </DialogContent>
          </Dialog>
        )}
        <Dialog
          open={!!stopRun && runId === stopRun}
          onOpenChange={(open) => {
            if (!open) setStopRun(undefined);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Stop {thread.label}?</DialogTitle>
              <DialogDescription>
                This interrupts the current run and stops its delegated tasks. Existing messages
                stay in the thread.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" icon={<Play />} onClick={() => setStopRun(undefined)}>
                Keep running
              </Button>
              <Button
                variant="destructive"
                icon={<Square />}
                disabled={!!pending || locked || runId !== stopRun}
                onClick={() => dispatch(true)}
              >
                Stop run
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Page>
    </Shell>
  );
}
createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <Toaster />
  </>,
);
