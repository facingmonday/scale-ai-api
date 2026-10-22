import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation } from "react-router-dom";
import axios from "axios";
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Bot, Copy, Maximize2, Minimize2, X } from "lucide-react";
import { draftStore } from "../../utils/studentChatDraft";
import { contextFromPath } from "../../utils/teacherChatContext";
import { MarkdownText } from "../assistant-ui/markdown-text";
import { TooltipIconButton } from "../assistant-ui/tooltip-icon-button";
import {
  chatError,
  type teacherChat,
  type ChatContext,
  type TeacherChatRun,
  type RoundOption,
  type StudentOption,
} from "../../services/teacherChat";

const teacherSuggestions = [
  "Analyze this round",
  "Create a debrief",
  "Which students may need help?",
];
function ChatMessage({ label }: { label: string }) {
  const role = useAuiState((s) => s.message.role);
  return (
    <MessagePrimitive.Root
      className={`mb-5 rounded-xl p-3 ${role === "user" ? "bg-ui-muted ml-8" : "border border-ui-border"}`}
    >
      <div className="mb-2 text-xs font-semibold text-text-muted">
        {role === "user" ? "You" : label}
      </div>
      <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
      {role === "assistant" && (
        <ActionBarPrimitive.Root hideWhenRunning className="mt-2">
          <ActionBarPrimitive.Copy
            render={<TooltipIconButton tooltip="Copy response" />}
          >
            <Copy className="size-4" />
          </ActionBarPrimitive.Copy>
        </ActionBarPrimitive.Root>
      )}
    </MessagePrimitive.Root>
  );
}

export default function AssistantChatPanel({
  classroomId,
  classroomName,
  userId,
  audience,
  api,
}: {
  classroomId: string;
  classroomName: string;
  userId: string;
  audience: "teacher" | "student";
  api: typeof teacherChat;
}) {
  const studentMode = audience === "student";
  const label = studentMode ? "Learning assistant" : "Teacher assistant";
  const suggestions = studentMode
    ? [
        "Explain this challenge’s variables",
        "Help me think through my decision",
        "Review my past decisions",
      ]
    : teacherSuggestions;
  const draftSource = useSyncExternalStore(
    draftStore.subscribe,
    draftStore.getSnapshot,
    draftStore.getSnapshot,
  );
  const [sharedDraftKey, setSharedDraftKey] = useState<string | null>(null);
  const location = useLocation();
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [runs, setRuns] = useState<TeacherChatRun[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [rounds, setRounds] = useState<RoundOption[]>([]);
  const [roundPage, setRoundPage] = useState(1);
  const [moreRounds, setMoreRounds] = useState(false);
  const [challengeId, setChallengeId] = useState("");
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [studentId, setStudentId] = useState("");
  const [studentQuery, setStudentQuery] = useState("");
  const [studentPage, setStudentPage] = useState(1);
  const [moreStudents, setMoreStudents] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const submitLock = useRef(false);
  const pending = useRef<{
    prompt: string;
    context: ChatContext;
    id: string;
  } | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const active = runs.find((run) => run.active);
  const activeId = active?.id;
  const updateRun = useCallback(
    (run: TeacherChatRun) =>
      setRuns((previous) =>
        previous.some((r) => r.id === run.id)
          ? previous.map((r) => (r.id === run.id ? run : r))
          : [...previous, run],
      ),
    [],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api
      .history(classroomId, undefined, controller.signal)
      .then((history) => {
        if (controller.signal.aborted) return;
        setRuns(history.runs);
        setBefore(history.before);
        setAvailable(true);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        // Feature availability and authorization remain server-controlled.
        if (
          !axios.isAxiosError(err) ||
          ![401, 403, 404].includes(err.response?.status || 0)
        ) {
          setAvailable(true);
          setError(chatError(err));
        }
        setLoading(false);
      });
    return () => controller.abort();
  }, [classroomId, api]);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    const context = contextFromPath(
      location.pathname,
      location.search,
      classroomId,
    );
    void api
      .rounds(classroomId, 1, controller.signal)
      .then(async (page) => {
        const selected = context.challengeId || page.defaultRoundId || "";
        let options = page.data;
        if (selected && !options.some((round) => round.id === selected)) {
          const result = await api.round(
            classroomId,
            selected,
            controller.signal,
          );
          options = [result.round, ...options];
        }
        if (controller.signal.aborted) return;
        setRounds(options);
        setRoundPage(1);
        setMoreRounds(page.hasMore);
        setChallengeId(selected);
        setStudentId(context.studentId || "");
        setStudentQuery("");
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(chatError(err));
      });
    if (!studentMode && context.studentId)
      void api
        .students(classroomId, "", 1, context.studentId, controller.signal)
        .then((page) => {
          if (!controller.signal.aborted) setStudents(page.data);
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            setStudentId("");
            setError(chatError(err));
          }
        });
    return () => controller.abort();
  }, [
    available,
    classroomId,
    location.pathname,
    location.search,
    api,
    studentMode,
  ]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api
      .history(classroomId, undefined, controller.signal)
      .then((history) => {
        if (controller.signal.aborted) return;
        setRuns((previous) => [
          ...previous.filter(
            (run) => !history.runs.some((r) => r.id === run.id),
          ),
          ...history.runs,
        ]);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (
          axios.isAxiosError(err) &&
          [401, 403, 404].includes(err.response?.status || 0)
        ) {
          setRuns([]);
          setAvailable(false);
          return;
        }
        setError(chatError(err));
      });
    return () => controller.abort();
  }, [open, classroomId, api]);

  useEffect(() => {
    if (!open || studentMode) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api
        .students(classroomId, studentQuery, 1, undefined, controller.signal)
        .then((page) => {
          if (controller.signal.aborted) return;
          setStudents((previous) => [
            ...previous.filter(
              (student) =>
                student.id === studentId &&
                !page.data.some((s) => s.id === student.id),
            ),
            ...page.data,
          ]);
          setStudentPage(1);
          setMoreStudents(page.hasMore);
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) setError(chatError(err));
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, classroomId, studentQuery, studentId, api, studentMode]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api.run(classroomId, activeId!, controller.signal);
        if (controller.signal.aborted) return;
        updateRun(result.run);
        setError("");
        if (result.run.active) timer = setTimeout(poll, 2000);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (
          axios.isAxiosError(err) &&
          [401, 403, 404].includes(err.response?.status || 0)
        ) {
          setRuns([]);
          setAvailable(false);
          return;
        }
        setError(chatError(err));
        timer = setTimeout(poll, 5000);
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [activeId, classroomId, updateRun, api]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
      if (
        event.key === "Tab" &&
        window.matchMedia("(max-width: 639px)").matches
      ) {
        const elements = panelRef.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),select:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href]",
        );
        if (!elements?.length) return;
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === panelRef.current)
        ) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const currentDraftKey =
    studentMode &&
    draftSource &&
    draftSource.userId === userId &&
    draftSource.classroomId === classroomId &&
    draftSource.challengeId === challengeId &&
    contextFromPath(location.pathname, location.search, classroomId)
      .challengeId === challengeId
      ? draftSource.key
      : null;

  const send = useCallback(
    async (text: string) => {
      if (!text.trim() || active || submitLock.current || loading) return;
      submitLock.current = true;
      setSending(true);
      setError("");
      try {
        const context: ChatContext = {
          ...(challengeId ? { challengeId } : {}),
          ...(!studentMode && studentId ? { studentId } : {}),
          ...(currentDraftKey &&
          sharedDraftKey === currentDraftKey &&
          draftSource
            ? { draft: JSON.parse(JSON.stringify(draftSource.read())) }
            : {}),
        };
        if (
          !pending.current ||
          pending.current.prompt !== text.trim() ||
          JSON.stringify(pending.current.context) !== JSON.stringify(context)
        )
          pending.current = {
            prompt: text.trim(),
            context,
            id: crypto.randomUUID(),
          };
        const request = pending.current;
        const { run } = await api.submit(
          classroomId,
          request.prompt,
          request.context,
          request.id,
        );
        if (!mounted.current) return;
        updateRun(run);
        setSharedDraftKey(null);
        setPrompt("");
        pending.current = null;
      } catch (err) {
        if (!mounted.current) return;
        setError(chatError(err));
        // Reconcile an accepted submission whose HTTP response was lost.
        try {
          const history = await api.history(classroomId);
          if (mounted.current) {
            setRuns(history.runs);
            setBefore(history.before);
            if (
              history.runs.some(
                (run) => run.clientMessageId === pending.current?.id,
              )
            ) {
              pending.current = null;
              setSharedDraftKey(null);
              setPrompt("");
            }
          }
        } catch {
          /* Leave the same submission key available for retry. */
        }
      } finally {
        submitLock.current = false;
        if (mounted.current) setSending(false);
      }
    },
    [
      active,
      loading,
      challengeId,
      studentId,
      classroomId,
      updateRun,
      api,
      studentMode,
      currentDraftKey,
      sharedDraftKey,
      draftSource,
    ],
  );
  const cancel = useCallback(async () => {
    if (!active) return;
    try {
      const result = await api.cancel(classroomId, active.id);
      if (mounted.current) updateRun(result.run);
    } catch (err) {
      if (mounted.current) setError(chatError(err));
    }
  }, [active, classroomId, updateRun, api]);
  const messages = useMemo<ThreadMessageLike[]>(
    () =>
      runs.flatMap((run) => [
        {
          id: `${run.id}-user`,
          role: "user",
          content:
            run.prompt +
            (run.context?.draft
              ? "\n\n*Included an unsubmitted draft snapshot. No answers were submitted or changed.*"
              : ""),
          createdAt: new Date(run.createdAt),
        },
        {
          id: `${run.id}-assistant`,
          role: "assistant",
          status: run.active
            ? { type: "running" }
            : { type: "complete", reason: "stop" },
          content:
            [
              run.output,
              run.error ? `\n\n**Unable to complete:** ${run.error}` : "",
              run.status === "cancelled"
                ? "\n\n*Stopped. Any text above may be incomplete.*"
                : "",
              run.toolWarnings.length
                ? `\n\n*Some records could not be retrieved: ${run.toolWarnings.map((warning) => warning.error).join("; ")}*`
                : "",
            ].join("") || (run.active ? "" : "No response was produced."),
          createdAt: new Date(run.createdAt),
        },
      ]),
    [runs],
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: (message) => message,
    isRunning: Boolean(active),
    isLoading: loading,
    onNew: async (message) =>
      send(
        message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n"),
      ),
    onCancel: cancel,
  });

  if (!available) return null;
  return (
    <>
      {!open && (
        <button
          ref={triggerRef}
          onClick={() => setOpen(true)}
          aria-label={
            studentMode ? "Open learning assistant" : "Open teacher assistant"
          }
          className="fixed bottom-5 right-5 z-[1000] flex items-center gap-2 rounded-full bg-brand-blue px-4 py-3 text-white shadow-lg"
        >
          <Bot className="size-5" />
          {label}
          {active && (
            <span className="size-2 animate-pulse rounded-full bg-white" />
          )}
        </button>
      )}
      {open && (
        <aside
          ref={panelRef}
          tabIndex={-1}
          aria-label={label}
          className={`fixed inset-0 z-[1000] flex flex-col border-l border-ui-border bg-ui-bg text-text-primary shadow-2xl outline-none sm:inset-auto sm:bottom-0 sm:right-0 sm:top-16 ${expanded ? "sm:w-[min(52rem,95vw)]" : "sm:w-[min(30rem,90vw)]"}`}
        >
          <header className="flex items-center justify-between border-b border-ui-border p-4">
            <div>
              <h2 className="flex items-center gap-2 font-semibold">
                <Bot className="size-5" />
                {label}
              </h2>
              <p className="text-xs text-text-muted">
                {classroomName} · Read-only
              </p>
            </div>
            <div className="flex gap-1">
              <TooltipIconButton
                tooltip={expanded ? "Collapse panel" : "Expand panel"}
                className="hidden sm:inline-flex"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 /> : <Maximize2 />}
              </TooltipIconButton>
              <TooltipIconButton
                tooltip="Close assistant"
                onClick={() => {
                  setOpen(false);
                  setTimeout(() => triggerRef.current?.focus(), 0);
                }}
              >
                <X />
              </TooltipIconButton>
            </div>
          </header>
          <div className="space-y-2 border-b border-ui-border p-3 text-sm">
            <label className="block">
              Round
              <select
                aria-label="Round"
                className="mt-1 w-full rounded-lg border border-ui-border bg-ui-bg p-2"
                value={challengeId}
                onChange={(event) => setChallengeId(event.target.value)}
                disabled={Boolean(active) || sending}
              >
                <option value="">Choose in conversation</option>
                {rounds.map((round) => (
                  <option key={round.id} value={round.id}>
                    {round.title}
                    {round.resultCount === 0 ? " · No results yet" : ""}
                  </option>
                ))}
              </select>
            </label>
            {moreRounds && (
              <button
                className="text-brand-blue"
                onClick={async () => {
                  try {
                    const page = await api.rounds(classroomId, roundPage + 1);
                    if (!mounted.current) return;
                    setRounds((previous) => [
                      ...previous,
                      ...page.data.filter(
                        (round) => !previous.some((r) => r.id === round.id),
                      ),
                    ]);
                    setRoundPage(page.page);
                    setMoreRounds(page.hasMore);
                  } catch (err) {
                    setError(chatError(err));
                  }
                }}
              >
                Load more rounds
              </button>
            )}
            {!studentMode && (
              <div className="grid grid-cols-2 gap-2">
                <label>
                  Find a student
                  <input
                    aria-label="Find a student"
                    value={studentQuery}
                    onChange={(event) => setStudentQuery(event.target.value)}
                    placeholder="Name or student number"
                    className="mt-1 w-full rounded-lg border border-ui-border bg-ui-bg p-2"
                    maxLength={80}
                  />
                </label>
                <label>
                  Focus
                  <select
                    aria-label="Student focus"
                    value={studentId}
                    onChange={(event) => setStudentId(event.target.value)}
                    disabled={Boolean(active) || sending}
                    className="mt-1 w-full rounded-lg border border-ui-border bg-ui-bg p-2"
                  >
                    <option value="">All students</option>
                    {students.map((student) => (
                      <option key={student.id} value={student.id}>
                        {student.name}
                        {student.studentNumber
                          ? ` (${student.studentNumber})`
                          : ""}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {!studentMode && moreStudents && (
              <button
                className="text-brand-blue"
                onClick={async () => {
                  try {
                    const page = await api.students(
                      classroomId,
                      studentQuery,
                      studentPage + 1,
                    );
                    if (!mounted.current) return;
                    setStudents((previous) => [
                      ...previous,
                      ...page.data.filter(
                        (student) => !previous.some((s) => s.id === student.id),
                      ),
                    ]);
                    setStudentPage(page.page);
                    setMoreStudents(page.hasMore);
                  } catch (err) {
                    setError(chatError(err));
                  }
                }}
              >
                More matching students
              </button>
            )}
          </div>
          <AssistantRuntimeProvider runtime={runtime}>
            <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
              <ThreadPrimitive.Viewport
                className="min-h-0 flex-1 overflow-y-auto p-4"
                aria-label="Conversation"
              >
                {before && (
                  <button
                    disabled={loadingEarlier}
                    className="mb-4 text-sm text-brand-blue"
                    onClick={async () => {
                      setLoadingEarlier(true);
                      try {
                        const history = await api.history(classroomId, before);
                        if (!mounted.current) return;
                        setRuns((previous) => [
                          ...history.runs.filter(
                            (run) => !previous.some((r) => r.id === run.id),
                          ),
                          ...previous,
                        ]);
                        setBefore(history.before);
                      } catch (err) {
                        setError(chatError(err));
                      } finally {
                        setLoadingEarlier(false);
                      }
                    }}
                  >
                    Load earlier messages
                  </button>
                )}
                {!runs.length && (
                  <div className="py-8">
                    <h3 className="text-xl font-semibold">
                      {studentMode
                        ? "Understand your decisions"
                        : "Understand your class’s progress"}
                    </h3>
                    <p className="mt-2 text-sm text-text-muted">
                      {studentMode
                        ? "Explore challenge variables, review your decisions, and learn from released results. You make and submit your own choices."
                        : "Analyze a round, prepare a debrief, or explore a student’s decisions and results."}
                    </p>
                  </div>
                )}
                <ThreadPrimitive.Messages>
                  {() => <ChatMessage label={label} />}
                </ThreadPrimitive.Messages>
              </ThreadPrimitive.Viewport>
            </ThreadPrimitive.Root>
          </AssistantRuntimeProvider>
          <div className="border-t border-ui-border p-3">
            {error && (
              <div role="alert" className="mb-2 text-sm text-red-600">
                {error}
                {loading && (
                  <button onClick={() => window.location.reload()}>
                    Reload
                  </button>
                )}
              </div>
            )}
            {active && (
              <div
                role="status"
                className="mb-2 flex items-center justify-between gap-2 text-sm"
              >
                <span>{active.progress}</span>
                <button
                  disabled={active.status === "cancelling"}
                  onClick={() => void cancel()}
                  className="btn-outline"
                >
                  {active.status === "cancelling" ? "Stopping…" : "Stop"}
                </button>
              </div>
            )}
            {!active && (
              <div className="mb-3 flex flex-wrap gap-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    disabled={sending || loading}
                    onClick={() => void send(suggestion)}
                    className="rounded-full border border-ui-border px-3 py-1 text-xs hover:bg-ui-muted disabled:opacity-50"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
            {currentDraftKey && (
              <label className="mb-3 flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={sharedDraftKey === currentDraftKey}
                  onChange={(event) =>
                    setSharedDraftKey(
                      event.target.checked ? currentDraftKey : null,
                    )
                  }
                  disabled={Boolean(active) || sending}
                />
                <span>
                  Include my current draft
                  <br />
                  Only shares a snapshot in this private chat. It does not
                  submit or change your answers.
                </span>
              </label>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send(prompt);
              }}
            >
              <label className="sr-only" htmlFor={`${audience}-chat-prompt`}>
                {studentMode
                  ? "Ask about your learning"
                  : "Ask about your class"}
              </label>
              <textarea
                id={`${audience}-chat-prompt`}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                maxLength={8000}
                rows={3}
                placeholder={
                  studentMode
                    ? "Ask about this challenge or your decisions…"
                    : "Ask about this round or a student…"
                }
                className="w-full resize-none rounded-xl border border-ui-border bg-ui-bg p-3 text-sm"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-text-muted">
                  Work continues when you close this panel.
                </span>
                <button
                  className="btn-teal"
                  disabled={
                    Boolean(active) || sending || loading || !prompt.trim()
                  }
                  type="submit"
                >
                  {sending ? "Sending…" : "Send"}
                </button>
              </div>
            </form>
          </div>
        </aside>
      )}
    </>
  );
}
