# Live chat support boundary

Live rich chat is unavailable for the oh-my-pi provider. The package does not
declare `session-chat@2`, install a rich-chat endpoint, or expose rich-view
input and response controls. Native lifecycle and attention observations listed
in the README do not establish authority for a separate rich view to send input.

## Native conversation authority

A rich view must remain bound to the conversation the user explicitly selected.
When native navigation replaces that conversation, input from the old view must
be rejected before it reaches the replacement. The native session UUID alone
does not identify that boundary: oh-my-pi can clear a transcript in place while
keeping the UUID.

The assessed native source is OMP 19.4.10 at commit
[`92246da0a55464493384d299c3a011e48d180753`](https://github.com/can1357/oh-my-pi/tree/92246da0a55464493384d299c3a011e48d180753).
In [`AgentSession.resetSessionContext()`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/session/agent-session.ts),
an in-place clear resets the agent and advances its internal session generation,
then awaits memory reset and system-prompt refresh. The public `session_clear`
notification comes afterward. During that interval, an extension's previously
selected view has not received a retirement notification, and a new native
follow-up can belong to the replacement transcript.

The public [`extension API`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/extensions/types.ts)
and [`shared lifecycle events`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/shared-events.ts)
provide no pre-clear barrier and no native human-input operation carrying the
expected transcript generation. The public `isIdle()` observation does not
supply that authority. Existing preflight hooks for tree, branch and session
switches do not cover this in-place-clear interval.

Matching the literal `/clear` command in an extension input handler does not
close the boundary. The native [`extension runner`](https://github.com/can1357/oh-my-pi/blob/92246da0a55464493384d299c3a011e48d180753/packages/coding-agent/src/extensibility/extensions/runner.ts)
chains configured input transformations, so a later handler can produce the
command after an earlier handler has run. Disabling or rewriting native clear
would change the user's runtime behavior. Checking a receipt after input has
already reached another transcript cannot repair its destination.

## Requirement for support

The original native runtime must offer a public admission boundary that binds
input to the selected transcript before any effect. Suitable native interfaces
could include an ordered, cancellable pre-clear transition barrier covering every clear
entry path, or an input operation that atomically requires the expected
transcript generation. A session identifier or a post-transition event alone
is insufficient.

Any future integration must establish that authority through the native API,
preserve the user's original runtime and options, and require explicit
selection after a native replacement. Approvals, plan feedback and other typed
responses also need their own current native request authority; transcript
text cannot substitute for it. Package, stock-runtime and actual-host checks
would then need to validate the supported path with their evidence clearly
distinguished.

This source assessment is tied to the public interfaces above. The version
identifier records the inspected source; it is not a supported-version ceiling
or an allowlist. A version change alone does not establish the missing native
authority. Prototype source or fixtures retained in development history do not
constitute a supported package capability or a completed native/host validation.
