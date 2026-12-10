# Explicit native RPC UI chat

The package implements `session-chat@2` for a launcher that explicitly selects
`omp --mode rpc-ui`. Discovery offers **oh-my-pi (Chat / RPC UI)** as a separate,
non-default launcher. Ordinary `omp` still starts its native TUI and does not
advertise live chat for that launch.

This mode starts one native OMP process under a managed stdio owner. The chat
composer sends native RPC `prompt` commands, and the rich view receives native
message events. It does not attach to an already running TUI. The terminal pane
is a JSON protocol console, not the native visual editor. Choose the launch mode
before starting the session; changing the header view does not change it.

## What the mode supports

| Native operation or content | Chat behavior |
| --- | --- |
| `prompt` | Text and host-approved local image inputs reach the selected native process. The native admission response supplies the receipt. |
| Native message events | Text/Markdown, reasoning, tool-call arguments/results, error/cancelled outcomes and image resources. |
| `confirm` | Explicit Yes/No approval controls map to the native boolean `confirmed`. |
| `select` | A single selected native option label is returned unchanged. Native descriptions and checkbox-state hints remain visible. |
| `input`, `editor` | Typed string responses preserve the native input/editor contract, including secret masking and editor prefill. |
| Extension `ui.askDialog` | The bridge opts in with `set_ask_dialog`. Its typed form retains each question, exact option labels, multiple selections and free-text Other answers. Older native implementations may refuse this opt-in and retain their `select`/`editor` fallback. |
| `open_url` | The native URL and instructions are displayed. Opening it does not manufacture a native response. |
| Whole HTML `form` | Unsupported. The bridge sends `{cancelled:true}` and displays an explicit limitation notice. It never sets `timedOut`, submits defaults, invents a JSON schema, or sends an affirmative answer. |
| Embedded widgets, audio/video/files and audio/file input | Unavailable. |

**The stock OMP 19.4.11 built-in `ask` tool always uses whole HTML forms in
`rpc-ui`; it is not supported by this slice.** `set_ask_dialog` changes extension
`ui.askDialog` calls only. Native confirm/select/input/editor controls remain
useful, including callers that expose tool approval through those methods, but
that must not be described as support for every native question or approval
surface. Use the ordinary TUI when a workflow needs the built-in HTML `ask` tool.

The current generic widget contract names an originating tool-call ID. A native
OMP UI request has its own request ID and may have no originating tool call.
This package does not substitute a UI request ID for that tool-call identity.
HTML form support needs a suitable native request-origin contract or an upstream
presentation interface that preserves its real semantics.

## Launch and ownership

Preparation preserves the selected OMP executable, native arguments, account,
model, working directory and configuration. It adds the existing managed native
extension and, only for an explicitly selected `rpc-ui` launch with a host chat
offer, the managed Node stdio owner. The owner uses the package-indexed SDK
endpoint; its private registration binding is not a public discovery credential.
A native Node executable must be resolvable from the launch environment. A
missing Node image or chat asset leaves the native RPC launch without an
available chat binding. No global OMP configuration is changed.

Native resume/continue/session selectors retain their native meaning. The rich
view selects the conversation that this newly launched process actually loaded;
it does not claim an exact-record resume or continuity with another process.
If the host supplies a native session identity, that identity must be confirmed
by the RPC owner before selection is available. Startup dialogs that prevent
that confirmation remain accessible through the native JSON console.
A host-authored initial prompt remains unsupported in this alternate launch:
submit the first message through the chat composer. The original TUI initial
prompt path is unchanged.

The bridge requires native lossless protocol v2 and the native `isSettled` state.
It acquires an in-memory `get_messages` snapshot during activation and projects
subsequent native events. History coverage is a retained native context window,
not a claim that the full persisted conversation is present. It does not poll
transcripts, scrape terminal output, or replay a saved conversation to a model.

Closing a rich view detaches only that view. Reopening the same selected
conversation observes the same native process, accumulated messages and pending
native dialog. Native process exit retires the selection and pending request
and resource authority. No automatic reconnect or replacement process starts.

The JSON console accepts ordinary native commands. Before forwarding an ordinary
console command, the owner retires the rich selection; a later selection is an
explicit host choice. Native session-change notifications and locally completed
slash commands also retire old authority. The console uses protocol-v2 output
framing. Protocol negotiation and the complete event subscription belong to the
owner; a console command cannot disable events needed by the rich view.

## Native admission and consent

A successful RPC `prompt` response means admission, not completion. Native
`prompt_result` may report a yield while background work continues. Input
readiness follows native settlement and pending-dialog state. A failed native
prompt admission remains rejected; no assistant answer is invented.

The native `extension_ui_response` side channel provides no winner or admission
acknowledgement. Typed answers therefore return **uncertain**, even when a
subsequent native event shows their effect. The shared operation ledger replays
an identical operation without sending it again. A request disappearing or a
new message appearing is not relabelled as a native acceptance receipt.

Each response is tied to the selected owner, its exact native request ID and the
current public request revision. Cancelling a native dialog sends the native
cancel field, not a default choice. Ordinary prompt text is never interpreted
as a typed approval. HTML-form unavailability is a native cancellation, not a
successful answer.

The projection is finite: 8 MiB of retained state, at most 4,096 message entries,
128 pending dialogs/limitation notices and 64 outstanding native commands or
prompt completions. Native stdout uses the documented 1 MiB physical / 64 MiB
reassembled v2 bounds. Host-approved image acquisition is limited to 8 MiB per
submission. Capacity failure retires the chat authority rather than dropping
content while continuing to accept input.

## Source contract and verification

The implementation is based on the public upstream contract captured at
[`6db4edd21a3df136a0609e4f59028674f1f761f3`](https://github.com/can1357/oh-my-pi/tree/6db4edd21a3df136a0609e4f59028674f1f761f3):

- [RPC transport, prompt admission and UI subprotocol](https://github.com/can1357/oh-my-pi/blob/6db4edd21a3df136a0609e4f59028674f1f761f3/docs/rpc.md).
- [Native RPC UI implementation](https://github.com/can1357/oh-my-pi/blob/6db4edd21a3df136a0609e4f59028674f1f761f3/packages/coding-agent/src/modes/rpc/rpc-mode.ts).
- [Public extension UI contracts](https://github.com/can1357/oh-my-pi/blob/6db4edd21a3df136a0609e4f59028674f1f761f3/packages/coding-agent/src/extensibility/extensions/types.ts).

These are source references, not a tested-version ceiling or a promise of stock
runtime qualification. Evidence has three distinct owners:

1. `omp_provider_tests` verifies explicit launch preparation and the unchanged
   ordinary-TUI boundary. `omp_rpc_ui_chat_contract` uses the real packaged
   adapter/SDK host driver and a documented native API peer. It covers prompt
   admission, typed controls and Other answers, operation replay, native HTML
   cancellation, close/reopen and teardown.
2. `tests/session_chat_host_fixture.py` supplies the separate
   `explicit_native_chat` actual-desktop scenario. It identifies the original
   native RPC peer and packaged owner, observes a pending confirmation across a
   view close/reopen, receives the explicit No choice, and verifies cleanup.
   This is a native API fixture, not a stock TUI or stock OMP runtime.
3. An opt-in stock gate launches an already installed official OMP executable,
   an isolated profile, a loopback model and an ordinary native fixture tool.
   The tool calls real confirm/select/input/editor/extension-ask methods and
   checks that a whole HTML form is cancelled. This does not claim support for
   the built-in `ask` tool or authenticated remote models.

Set `OMP_TEST_EXECUTABLE` at CMake configure time to register
`omp_rpc_ui_chat_native`, or run the same gate after package export:

```sh
node tests/omp_chat_tests.mjs /path/to/logonomic.cli.omp \
  /path/to/sdk/tests/support/native_chat_client.mjs \
  /path/to/omp_chat_host_driver linux-x86_64 \
  /path/to/official/omp /path/to/fresh/evidence
```

When using an exported package without the test-driver executable, replace the
driver argument with `--native-endpoint`. That opt-in stock execution uses the
SDK's real private-endpoint client and reports `sdk-native-endpoint-only`; it
does not claim C++ adapter or desktop verification. The ordinary package test
always requires its actual C++ host driver.

The optional evidence directory retains native frames, local-model requests,
ordinary native effect receipts and the gate result. A scripted gate does not
establish human visual approval. The existing five original-TUI desktop cases
are separate and remain unchanged.
