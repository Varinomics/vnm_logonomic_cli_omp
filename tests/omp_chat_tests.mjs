import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Packaged provider + actual adapter/host protocol. The native events and
// first-answer methods below are fixtures, not stock OMP qualification.
const [package_directory, support_file, driver, platform] = process.argv.slice(2);
const { nonce, package_host, chat_target, chat_view } = await import(pathToFileURL(resolve(support_file)).href);
const { install_native_chat } = await import(pathToFileURL(join(resolve(package_directory), "assets/native_chat.mjs")).href);
const directory = await mkdtemp(join(tmpdir(), "omp-chat-contract-"));
const registration_file = join(directory, "native.json");
const handlers = new Map();
const sent = [];
let reads = 0;
let session_id = "omp-native-a";
let approval;
let plan;
let answers = 0;
let last_answer;
let acknowledged = true;
let admission_gate;
const history_outcomes = [
    { id: "native-assistant-error", state: "failed", message: { role: "assistant", content: [],
        stopReason: "error", errorMessage: "Native model request failed" } },
    { id: "native-assistant-aborted", state: "cancelled", message: { role: "assistant",
        content: [{ type: "text", text: "Native interrupted partial response" }],
        stopReason: "aborted", errorMessage: "Native operator interrupted" } },
    { id: "native-tool-error", state: "failed", message: { role: "toolResult", toolCallId: "failed-native-tool",
        toolName: "bash", content: [{ type: "text", text: "Native tool failed" }], isError: true } },
];
const ctx = { hasUI: true, agent: { kind: "main" }, sessionManager: {
    getSessionId: () => session_id, getSessionName: () => "Native OMP",
    getBranch() { ++reads; return [{ type: "message", id: "native-history", message: { role: "user", content: "Native history" } },
        ...history_outcomes.map(({ id, message }) => ({ id, type: "message", message }))]; },
}, getPendingToolApprovals: () => approval ? [approval] : [], getPendingPlanReview: () => plan,
resolveToolApproval(id, answer) {
    if (!approval || approval.approvalId !== id) return false;
    ++answers;
    last_answer = answer;
    approval = undefined;
    queueMicrotask(() => emit("tool_approval_resolved", { sessionId: session_id, approvalId: id,
        approved: answer !== "deny", by: "extension" }));
    return true;
}, resolvePlanReview(id, choice, input) {
    if (!plan || plan.reviewId !== id) return false;
    ++answers;
    last_answer = { choice, input };
    if (choice !== "save") {
        plan = undefined;
        queueMicrotask(() => emit("plan_review_resolved", { sessionId: session_id, reviewId: id, choice, by: "extension" }));
    }
    return true;
} };
install_native_chat({ on(name, callback) { handlers.set(name, callback); },
    sendUserMessage(content, options) {
        sent.push({ content, options });
        if (admission_gate) { admission_gate.entered(); return admission_gate.completion; }
        return acknowledged ? Promise.resolve() : undefined;
    } }, registration_file);
const emit = (name, event = {}, context = ctx) => handlers.get(name)?.(event, context);
let host;
try {
    await emit("session_start");
    host = await package_host(driver, package_directory, platform);
    const target = chat_target(registration_file, platform, directory, ["omp"]);
    target.session.provider_session_id = session_id;
    const list = () => host.invoke("session-chat", 2, "list", { ...target, cursor: "", limit: 32 });
    let selected = (await list()).candidates[0].id;
    await emit("session_start", {}, { ...ctx, agent: { kind: "child" } });
    assert.equal((await list()).candidates[0].id, selected, "a child extension cannot retire its root's live chat");
    let stream_id = nonce();
    const opened = await host.invoke("session-chat", 2, "open", { ...target, subscription_id: stream_id, conversation_id: selected });
    assert.equal(opened.available, true);
    assert.equal(opened.features.find(feature => feature.id === "approval").available, true);
    assert.equal(opened.features.find(feature => feature.id === "form").available, true);
    let view = chat_view(host, stream_id);
    await view.observe();
    for (const expected of history_outcomes) {
        const initial = [...view.records.values()].filter(record => record.message_id === expected.id);
        assert.ok(initial.length > 0, "persisted native failure/cancellation remains visible");
        assert.ok(initial.every(record => record.state === expected.state), "history retains native completion state");
        await emit("message_start", { message: expected.message });
        await emit("message_end", { message: expected.message });
        await view.observe();
        for (const record of initial) {
            const live = [...view.records.values()].find(candidate => candidate.message_id.startsWith("live:") &&
                candidate.text === record.text && candidate.kind === record.kind);
            assert.equal(live?.state, record.state, "history and live delivery agree on native outcome");
        }
    }
    const message = { role: "assistant", content: [{ type: "thinking", thinking: "Native thought" },
        { type: "toolCall", id: "native-tool", name: "edit", arguments: { path: "source.cpp", content: "α".repeat(18000) } },
        { type: "text", text: "```mermaid\nflowchart TD\nA-->B\n```" }], stopReason: "toolUse" };
    await emit("message_start", { message });
    await emit("message_end", { message });
    await view.observe();
    const tool = [...view.records.values()].find(record => record.kind === "tool_call");
    assert.ok(tool.data_resource, "large native tool data uses an immutable resource");
    assert.equal(tool.tool_call_id, "native-tool");
    let data = Buffer.alloc(0);
    for (;;) {
        const page = await host.invoke("session-chat", 2, "read_resource", { stream_id,
            resource_id: tool.data_resource.id, version: tool.data_resource.version, offset: data.length, max_bytes: 32768 });
        data = Buffer.concat([data, Buffer.from(page.bytes_base64, "base64")]);
        if (page.eof) break;
    }
    assert.deepEqual(JSON.parse(data.toString()), { arguments: message.content[1].arguments });
    const submission = { stream_id, operation_id: nonce(), inputs: [{ kind: "text", text: "Native human follow-up" }] };
    assert.equal((await host.invoke("session-chat", 2, "submit", submission)).disposition, "accepted");
    await host.invoke("session-chat", 2, "submit", submission);
    assert.deepEqual(sent, [{ content: [{ type: "text", text: "Native human follow-up" }],
        options: { deliverAs: "followUp", attribution: "user" } }]);
    const request_id = "native-approval";
    const approval_event = () => ({ sessionId: session_id, approvalId: request_id, toolCallId: "native-tool",
        toolName: "edit", answerable: true, prompt: { full: "Allow this edit?\n" + "Native approval detail\n".repeat(1000), compact: "Allow edit?", session: "Allow this session",
            grants: [{ scope: "folder", label: "Allow folder this session", alwaysLabel: "Always allow folder" }] } });
    approval = approval_event();
    await emit("tool_approval_requested", approval);
    assert.equal((await view.observe()).input_available, false);
    const pending = view.requests.get(request_id);
    assert.equal(pending.kind, "approval");
    assert.equal(view.records.get(pending.record_id).text, approval.prompt.full, "large native approval detail remains complete");
    assert.ok(pending.data.decisions.some(item => item.value === "once"));
    const response = { stream_id, operation_id: nonce(), request_id, revision: pending.revision, kind: "answer",
        response: { decision: { always: false, grant: "folder" } } };
    assert.equal((await host.invoke("session-chat", 2, "respond", { ...response, revision: pending.revision + 1 })).disposition, "rejected");
    assert.equal(answers, 0);
    const accepted = await host.invoke("session-chat", 2, "respond", response);
    assert.equal(accepted.disposition, "accepted");
    assert.deepEqual(last_answer, { always: false, grant: "folder" }, "typed native decisions ignore JSON member order");
    await view.observe();
    assert.equal(view.requests.has(request_id), false, "native resolution withdraws rich authority");
    approval = approval_event();
    await emit("tool_approval_requested", approval);
    await view.observe();
    assert.ok(view.requests.get(request_id).revision > pending.revision, "reintroduced native ID cannot revive old revision");
    approval = undefined;
    await emit("tool_approval_resolved", { sessionId: session_id, approvalId: request_id, approved: false, by: "local" });
    await view.observe();
    assert.equal((await host.invoke("session-chat", 2, "respond", { ...response, operation_id: nonce() })).disposition, "rejected");
    assert.equal(answers, 1, "terminal-first answer cannot be answered twice");
    plan = { sessionId: session_id, reviewId: "plan-native", title: "Review the plan", planFilePath: "/native/plan.md",
        planContent: "# Native plan\n" + "Plan detail\n".repeat(3000), options: [
            { id: "execute", label: "Execute" }, { id: "refine", label: "Refine" }, { id: "save", label: "Save" }],
        tiers: [{ role: "fast", provider: "native", model: "model" }] };
    await emit("plan_review_requested", plan);
    await view.observe();
    const form = view.requests.get("plan-native");
    assert.equal(form.kind, "form");
    assert.deepEqual(form.data.schema.properties.choice.oneOf.map(item => item.const), ["refine"],
        "unversioned native plan approval/save is not offered as snapshot approval");
    assert.ok([...view.records.values()].some(record => record.text === plan.planContent), "full plan remains rich Markdown outside the bounded request prompt");
    const plan_response = { stream_id, operation_id: nonce(), request_id: "plan-native", revision: form.revision,
        kind: "answer", response: { choice: "refine", feedback: "Keep the exact typed feedback" } };
    assert.equal((await host.invoke("session-chat", 2, "respond", plan_response)).disposition, "accepted");
    assert.deepEqual(last_answer, { choice: "refine", input: { feedback: "Keep the exact typed feedback" } });
    assert.equal(sent.length, 1, "a typed plan answer never becomes a prompt");
    await view.observe();
    let entered;
    let release;
    const started = new Promise(resolve => { entered = resolve; });
    admission_gate = { entered, completion: new Promise(resolve => { release = resolve; }) };
    const held = host.invoke("session-chat", 2, "submit", { ...submission, operation_id: nonce() });
    await started;
    for (const [name, event] of [["session_before_tree", {}], ["session_before_branch", {}],
        ["session_before_switch", { reason: "fork" }]])
    {
        assert.deepEqual(await emit(name, event), { cancel: true }, "native preflight cannot rewrite history during admission");
    }
    assert.equal(await emit("session_before_tree", {}, { ...ctx, agent: { kind: "child" } }), undefined);
    release();
    assert.equal((await held).disposition, "accepted");
    assert.equal((await list()).candidates[0].id, selected, "cancelled preflight keeps original selected conversation");
    admission_gate = undefined;
    const previous_selected = selected;
    assert.equal(await emit("session_before_tree"), undefined);
    assert.equal((await list()).available, false, "preflight withdraws authority before asynchronous native transition work");
    assert.equal((await host.invoke("session-chat", 2, "submit", { ...submission, operation_id: nonce() })).disposition, "unavailable");
    assert.equal(sent.length, 2, "input arriving after native preflight cannot dispatch");
    await emit("session_tree");
    selected = (await list()).candidates[0].id;
    assert.notEqual(selected, previous_selected, "same native UUID still requires a new explicit conversation selection");
    stream_id = nonce();
    assert.equal((await host.invoke("session-chat", 2, "open", { ...target, subscription_id: stream_id,
        conversation_id: selected })).available, true);
    submission.stream_id = stream_id;
    view = chat_view(host, stream_id);
    await view.observe();
    acknowledged = false;
    assert.equal((await host.invoke("session-chat", 2, "submit", { ...submission, operation_id: nonce() })).disposition, "uncertain",
        "an older void native input API cannot manufacture acceptance");
    assert.equal((await view.observe()).input_available, false, "unknown completion cannot release input authority");
    assert.deepEqual(await emit("session_before_tree"), { cancel: true }, "unknown completion retains the transition guard");
    assert.equal(await emit("session_before_switch", { reason: "new" }), undefined,
        "a native new-session reset can invalidate an unconfirmed old input");
    assert.equal((await list()).available, false, "native switch preflight revokes old rich dispatch before cleanup awaits");
    session_id = "omp-native-b";
    await emit("session_switch");
    assert.equal((await list()).available, false, "old host session authority cannot list a replacement conversation");
    target.session.provider_session_id = session_id;
    target.correlation.transition_nonce = nonce();
    assert.notEqual((await list()).candidates[0].id, selected);
    assert.equal((await host.invoke("session-chat", 2, "submit", { ...submission, operation_id: nonce() })).disposition, "unavailable");
    assert.equal(sent.length, 3);
    assert.equal(reads, 3, "only root native activation acquires initial history");
    await emit("session_shutdown");
    await host.close();
    host = undefined;
    console.log("PASS OMP packaged typed-native-event fixture and actual adapter protocol");
}
finally {
    await emit("session_shutdown");
    host?.kill();
    await rm(directory, { recursive: true, force: true });
}
