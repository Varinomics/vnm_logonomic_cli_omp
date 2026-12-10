# Live native chat

`session-chat@2` uses the root OMP extension inside the terminal's existing
runtime. Launch preparation keeps native profile, model, tool policy, working
directory and options and reserves one private endpoint when chat and all
managed companion assets are adopted. It does not start another agent runtime
or change native approval policy. OMP's existing exact-resume limitation remains
separate from live chat.

The native module imports the SDK-owned `session_chat_native_endpoint.mjs`,
packaged through `SESSION_CHAT_ASSET`. The C++ adapter uses
`Session_chat_native_bridge`. This package owns OMP identities, message
projection, pending approvals/plans and native operations.

## Explicit native selection

Root activation reads `sessionManager.getBranch()` once from native memory.
Subsequent updates come from message events, not files or repeated history
queries. Child-agent extension events cannot claim or retire root chat.
Listing exposes only the currently loaded root conversation. A rich view must
open that exact conversation and captured host session. Activation, switch,
clear, branch and tree changes issue a fresh conversation generation. Old views
fail closed even when OMP keeps the same UUID. Rich-view close detaches only the
observer; native terminal operation continues.

Initial entries retain native entry IDs and their native failed/cancelled states.
The same completion mapping applies to history and live endings: assistant
errors and errored tool results are failed, interrupted assistants are cancelled,
and their partial content and error text remain visible. Live messages get stable IDs within
their activation because message events do not expose persisted entry IDs.
Native snapshots and events preserve Markdown/Mermaid, reasoning, tool-call
IDs/arguments, results, errors and inline image bytes. Large structured data and
images use immutable versioned resources. Source state is bounded to 4,096 rows
and 8 MiB; overflow explicitly retires the view. Initial delivery reports
`history_complete` separately from `retained_window` coverage.

## Native input and pending requests

Human text/image input calls OMP's awaited `sendUserMessage` with
`deliverAs:"followUp", attribution:"user"`. Current native code resolves that
call after queue admission; the add-on can therefore return accepted for a
successful admission. It does not wait for model completion. An older native
implementation returning void yields uncertain instead of an invented
acceptance; it disables further rich input and keeps the transition guard because
there is no known completion boundary. Image input is
captured before dispatch with an 8 MiB combined byte limit, followed by another
native-selection check. Identical operation retries never submit twice.

Native follow-up preparation captures OMP's session generation before its first
await, but tree/branch/fork changes advance a different prompt generation. The
add-on reserves an admission guard before calling the native method. Supported
`session_before_tree`, `session_before_branch`, and whole-session-fork
`session_before_switch` callbacks cancel an overlapping rewrite while native
admission is unresolved. The terminal reports that input is still pending; it
can retry navigation after admission finishes. Rich-view closure or a transport
timeout does not release this guard. Native new/resume resets retain their own
input invalidation behavior.

When a native transition enters its preflight without a guarded admission, the
add-on retires rich authority before subsequent hooks, summaries or flushes can
await. This prevents a new rich submission from entering an already-started
transition. A successful post-transition event offers a fresh explicit
conversation selection. If another native extension cancels after this
preflight, or a transition fails before its post-event, OMP supplies no public
completion event for that outcome. Rich chat therefore stays unavailable until
a subsequent native activation; it does not infer completion from a timer or
reread history. Native terminal use continues.

### In-place clear is a remaining native authority gap

The current public extension interface provides `session_clear` only after an
in-place `/clear`. `resetSessionContext()` resets the agent and increments its
internal session generation while keeping the session UUID, then awaits memory
and prompt cleanup before emitting that event. A new rich submission during
those awaits still passes this add-on's existing UUID check and can capture the
new native generation. The tree/branch preflight guard does not close that gap.

Consequently, this candidate's rich-input path is **not ready for publication**
under the requirement that old selected views cannot dispatch into a replacement
conversation. The missing native surface is a before-clear/transition barrier
available to the original extension, or a native input precondition carrying the
expected transcript generation. A post-dispatch outcome check cannot undo a
wrong-conversation effect. An `input` hook matching `/clear` is insufficient:
configured later input handlers may transform another submission into the
command. Disabling or rewriting the user's native clear operation is not a
qualification strategy. This is a source-established authority gap, separate
from unexecuted package/renderer checks and the persistent-session environment
limitation.

| Native surface | Rich representation and operation |
| --- | --- |
| `tool_approval_requested` | Native stable approval ID, full prompt, exact offered decisions and independent answer availability |
| `getPendingToolApprovals` / `resolveToolApproval` | Recheck the live request and answer through the native first-answer callback |
| `tool_approval_resolved` | Withdraw the rich request; return accepted only when the matching native event confirms the extension's answer |
| `plan_review_requested` | Native plan snapshot as Markdown and a typed form for the enabled native refine/feedback choice |
| `getPendingPlanReview` / `resolvePlanReview` | Validate the live native review/options and submit the typed object directly |
| `plan_review_resolved` | Withdraw the form; confirm only the matching extension resolution |

An approval callback returning true is not enough: OMP can still discard an
answer during a native abort before emitting resolution. The add-on waits for
the authoritative matching `tool_approval_resolved` event. A terminal-first
answer removes the rich request and cannot be answered twice. Revision changes
prevent stale responses after withdrawal or native replacement. Tool calls
marked `answerable:false` remain visible with an unavailable answer reason.

Plan feedback remains a typed native plan response; it never becomes a prompt.
Native plan approval and save operate on the latest in-overlay/file content,
which can differ from `plan_review_requested`. The public getter returns the
original content snapshot and has no edit revision or expected-content
precondition. Those choices and execution roles therefore remain unavailable
in rich chat; the terminal retains its native controls. The form's
`unavailable_choices` carries the native labels and reason. Native `save` also
keeps the review open without a matching resolution event. Plan cancellation has no equivalent
public dismiss callback and is rejected. Approval cancellation uses the native
deny decision. No view-close action aborts the native model turn.

Native approval and plan APIs are detected on the current context. A runtime
without those methods reports those features unavailable. Choice/URL controls,
app/widget actions, audio/video/file media and audio/file input are unavailable
on this extension route. No transcript content is treated as pending-request
authority. Pending native root approval/plan dialogs disable ordinary rich
composer input independently of their response controls.

## Source and evidence classes

The source baseline is OMP **19.4.10**, upstream
[`92246da0a55464493384d299c3a011e48d180753`](https://github.com/can1357/oh-my-pi/tree/92246da0a55464493384d299c3a011e48d180753).
The public
[`extension types`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/extensions/types.ts)
and
[`agent session`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/session/agent-session.ts),
[`shared lifecycle events`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/shared-events.ts),
and [`extension runner`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/extensions/runner.ts)
define root identity, native event snapshots, queue admission, first-answer
approval and plan resolution. The public callbacks, rather than a version
ceiling, determine typed-feature availability.

`omp_native_chat_contract` executes the packaged native module through the real
compiled adapter and SDK host protocol. Its native events and answer callbacks
are explicitly fixtures. It covers initial failed/cancelled states against live
outcomes, child isolation, resource bytes, human admission/replay, cancellable
preflight behavior in both operation orders, typed approvals/forms,
terminal-first withdrawal, request revision reuse and native replacement.
The fixture does not establish a missing native before-clear authority surface. Stock OMP/Bun TUI execution, the installed
package gate and desktop-renderer evidence are separate qualification classes;
passing the fixture alone does not establish them.
