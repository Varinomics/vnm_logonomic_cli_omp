import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Native_chat_projection, start_native_chat_endpoint } from "./session_chat_native_endpoint.mjs";

const fresh = () => randomBytes(16).toString("hex");
const copy = value => JSON.parse(JSON.stringify(value));
const unavailable = reason => ({ disposition: "unavailable", reason });
const base_features = [
    ...["text", "markdown", "reasoning", "tools", "image", "resources", "input_text", "input_image"]
        .map(id => ({ id, available: true })),
    ...["choice", "url", "widgets", "audio", "video", "file", "input_audio", "input_file"]
        .map(id => ({ id, available: false, reason: "omp_extension_native_route_unavailable" })),
];

function decisions(event)
{
    const values = [{ id: "once", label: "Approve once", value: "once" },
        { id: "deny", label: "Deny", value: "deny" }];
    if (event.prompt.session) {
        values.push({ id: "session", label: event.prompt.session, value: "session" });
    }
    for (const grant of event.prompt.grants ?? []) {
        values.push({ id: `${grant.scope}:session`, label: grant.label, value: { grant: grant.scope, always: false } });
        values.push({ id: `${grant.scope}:always`, label: grant.alwaysLabel, value: { grant: grant.scope, always: true } });
    }
    return values;
}

function offered_answer(event, answer)
{
    return decisions(event).some(({ value }) => typeof value === "string" ? value === answer :
        answer !== null && typeof answer === "object" && !Array.isArray(answer) && Object.keys(answer).length === 2 &&
        answer.grant === value.grant && answer.always === value.always);
}

function native_requests(owner, projection)
{
    const requests = [];
    for (const event of owner.approvals.values()) {
        const large = Buffer.byteLength(event.prompt.full) > 16384;
        const compact = event.prompt.compact ?? event.toolName;
        requests.push(projection.data({ id: event.approvalId, revision: 1, kind: "approval",
            message_id: large ? `approval:${event.approvalId}` : "", record_id: large ? `approval:${event.approvalId}` : "",
            title: event.toolName, prompt: large ? Buffer.byteLength(compact) <= 16384 ? compact : event.toolName : event.prompt.full, data: {},
            response_available: event.answerable && owner.approval_api,
            ...event.answerable && owner.approval_api ? {} : { response_reason: "omp_native_approval_not_answerable" } },
        { decisions: decisions(event) }));
    }
    const plan = owner.plan;
    if (plan) {
        // Native approval/save operates on the latest edited plan, but this
        // public API exposes no edit revision or expected-content precondition.
        // Feedback has its own native typed route and does not approve content.
        const options = plan.options.filter(option => !option.disabled && option.id === "refine");
        const schema = { type: "object", properties: {
            choice: { type: "string", oneOf: options.map(option => ({ const: option.id, title: option.label })) },
            feedback: { type: "string", title: "Feedback" },
        }, required: ["choice"], additionalProperties: false,
        allOf: [{ if: { properties: { choice: { const: "refine" } }, required: ["choice"] },
            then: { required: ["feedback"], properties: { feedback: { minLength: 1 } } } }] };
        requests.push(projection.data({ id: plan.reviewId, revision: 1, kind: "form",
            message_id: `plan:${plan.reviewId}`, record_id: `plan:${plan.reviewId}`,
            title: plan.title, prompt: plan.title, data: {}, response_available: owner.plan_api && options.length > 0,
            ...owner.plan_api && options.length ? {} : { response_reason: "omp_native_plan_feedback_unavailable" } },
        { schema, ui_schema: { feedback: { when: { choice: "refine" } } },
            unavailable_choices: plan.options.filter(option => option.id !== "refine").map(option => ({
                id: option.id, label: option.label, reason: "omp_native_plan_snapshot_unversioned" })) }));
    }
    return requests;
}

function native_completion_state(message)
{
    return message.stopReason === "aborted" ? "cancelled" :
        message.stopReason === "error" || message.isError ? "failed" : "completed";
}

function native_records(owner, projection)
{
    const records = [];
    for (const row of owner.messages) {
        const message = row.message;
        const role = message.role === "toolResult" ? "tool" : message.role === "user" ? "user" :
            message.role === "assistant" ? "assistant" : "system";
        if (message.role === "custom" && message.display === false) {
            continue;
        }
        const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] :
            Array.isArray(message.content) ? message.content :
            typeof message.summary === "string" ? [{ type: "text", text: message.summary }] :
            [{ type: "native_message", message }];
        for (let index = 0; index < content.length; ++index) {
            const part = content[index];
            const record = { id: `${row.id}:${index}`, message_id: row.id, turn_id: "", role, phase: "unknown",
                revision: 1, state: row.state, kind: "text", label: "", text: "", tool_call_id: "", data: {} };
            if (part.type === "text") {
                record.kind = message.role === "toolResult" ? "tool_result" : "markdown";
                record.text = part.text;
                record.tool_call_id = message.toolCallId ?? "";
                if (message.role === "toolResult") {
                    record.label = message.toolName ?? "";
                    projection.data(record, { is_error: message.isError === true, details: message.details ?? {} });
                }
            }
            else
            if (part.type === "thinking") {
                record.kind = "reasoning";
                record.text = part.thinking ?? "";
            }
            else
            if (part.type === "toolCall") {
                record.kind = "tool_call";
                record.label = part.name;
                record.tool_call_id = part.id;
                projection.data(record, { arguments: part.arguments });
            }
            else
            if (part.type === "image") {
                record.kind = "image";
                const encoded = part.data;
                if (typeof encoded === "string" && encoded.length % 4 === 0 &&
                    /^[a-zA-Z0-9+/]*={0,2}$/.test(encoded) && Buffer.from(encoded, "base64").toString("base64") === encoded)
                {
                    record.resource = projection.resource(Buffer.from(encoded, "base64"), part.mimeType);
                }
                else {
                    record.data = { unavailable_reason: "omp_native_media_bytes_unavailable" };
                }
            }
            else {
                record.kind = "tool_result";
                projection.data(record, { native_content: part });
            }
            records.push(record);
        }
        if (typeof message.errorMessage === "string" && message.errorMessage) {
            records.push({ id: `${row.id}:error`, message_id: row.id, turn_id: "", role, phase: "unknown",
                revision: 1, state: row.state, kind: "text", label: "", text: message.errorMessage, tool_call_id: "", data: {} });
        }
    }
    for (const event of owner.approvals.values()) {
        if (Buffer.byteLength(event.prompt.full) > 16384) {
            records.push({ id: `approval:${event.approvalId}`, message_id: `approval:${event.approvalId}`, turn_id: "",
                role: "system", phase: "unknown", revision: 1, state: "completed", kind: "markdown", label: event.toolName,
                text: event.prompt.full, tool_call_id: event.toolCallId, data: {} });
        }
    }
    if (owner.plan) {
        records.push({ id: `plan:${owner.plan.reviewId}`, message_id: `plan:${owner.plan.reviewId}`, turn_id: "",
            role: "assistant", phase: "unknown", revision: 1, state: "completed", kind: "markdown",
            label: owner.plan.title, text: owner.plan.planContent, tool_call_id: "", data: {} });
    }
    return records;
}

async function native_inputs(inputs)
{
    const content = [];
    let remaining = 8 * 1024 * 1024;
    for (const input of inputs) {
        if (input.kind === "text") {
            content.push({ type: "text", text: input.text });
            continue;
        }
        if (input.kind !== "image" || !isAbsolute(input.path) || !/^image\/[a-zA-Z0-9.+-]+$/.test(input.mime_type)) {
            throw new Error("omp_native_input_unavailable");
        }
        const file = await open(input.path, "r");
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > remaining) {
                throw new Error("omp_native_input_capacity");
            }
            const chunks = [];
            for (;;) {
                const chunk = Buffer.alloc(Math.min(65536, remaining + 1));
                const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
                if (!bytesRead) {
                    break;
                }
                remaining -= bytesRead;
                if (remaining < 0) {
                    throw new Error("omp_native_input_capacity");
                }
                chunks.push(chunk.subarray(0, bytesRead));
            }
            content.push({ type: "image", mimeType: input.mime_type, data: Buffer.concat(chunks).toString("base64") });
        }
        finally {
            await file.close();
        }
    }
    return content;
}

/** Uses the original extension's in-memory branch once per native activation.
 * Subsequent message events carry complete native content, including deltas. */
export function install_native_chat(pi, registration_file = process.env.VNM_OMP_CHAT_REGISTRATION)
{
    if (!registration_file) {
        return;
    }
    let owner;
    let endpoint;
    let starting;
    const admissions = new Set();

    function current(ctx)
    {
        return ctx.agent?.kind === "main" && owner && owner.ctx.sessionManager.getSessionId() === owner.session_id &&
            ctx.sessionManager.getSessionId() === owner.session_id ? owner : undefined;
    }

    function state(selected)
    {
        const features = [...base_features,
            { id: "approval", available: selected.approval_api,
                ...selected.approval_api ? {} : { reason: "omp_native_approval_api_unavailable" } },
            { id: "form", available: selected.plan_api,
                ...selected.plan_api ? {} : { reason: "omp_native_plan_api_unavailable" } }];
        const attention = selected.approvals.size > 0 || Boolean(selected.plan);
        const input_reason = selected.input_unconfirmed ? "omp_native_admission_unacknowledged" :
            attention ? "omp_native_dialog_pending" : "";
        return { features, history_complete: true, history_coverage: "retained_window",
            input_available: !input_reason,
            ...input_reason ? { input_reason } : {} };
    }

    function publish(selected)
    {
        if (selected.messages.length > 4096 || Buffer.byteLength(JSON.stringify(selected.messages)) > 8 * 1024 * 1024) {
            retire("omp_native_history_capacity");
            return;
        }
        for (const projection of selected.views) {
            try {
                projection.publish(native_records(selected, projection), native_requests(selected, projection), state(selected));
            }
            catch {
                projection.fail("omp_native_projection_unavailable");
            }
        }
    }

    function retire(reason)
    {
        if (owner) {
            for (const view of owner.views) {
                view.fail(reason);
            }
            owner.views.clear();
            for (const remove of owner.approval_listeners.values()) {
                remove();
            }
            for (const settle of owner.responses.values()) {
                settle({ disposition: "uncertain", reason: "omp_native_response_unconfirmed" });
            }
            owner.responses.clear();
            owner = undefined;
        }
    }

    async function activate(_event, ctx)
    {
        if (ctx.agent?.kind !== "main") {
            return;
        }
        retire("omp_native_conversation_unloaded");
        // Tree/branch/fork preflights cannot commit over an active admission.
        // New/resume/clear invalidate native sessionGeneration before activation.
        admissions.clear();
        if (!ctx.hasUI || typeof ctx.sessionManager.getBranch !== "function" || typeof pi.sendUserMessage !== "function") {
            return;
        }
        const session_id = ctx.sessionManager.getSessionId();
        const branch = ctx.sessionManager.getBranch();
        const approval_api = typeof ctx.resolveToolApproval === "function" && typeof ctx.getPendingToolApprovals === "function";
        const plan_api = typeof ctx.resolvePlanReview === "function" && typeof ctx.getPendingPlanReview === "function";
        owner = { ctx, session_id, conversation_id: `${session_id}:${fresh()}`, views: new Set(), responses: new Map(),
            approval_api, plan_api, approval_listeners: new Map(), approvals: new Map(approval_api ?
                ctx.getPendingToolApprovals().filter(event => event.sessionId === session_id && !event.signal?.aborted)
                    .map(event => [event.approvalId, event]) : []), plan: plan_api ? ctx.getPendingPlanReview() : undefined,
            active: new Map(), serial: 0, messages: branch.filter(entry => entry.type === "message" ||
                entry.type === "custom_message").map(entry => ({ id: entry.id,
                message: copy(entry.type === "message" ? entry.message : { ...entry, role: "custom" }),
                state: native_completion_state(entry.type === "message" ? entry.message : entry) })) };
        publish(owner);
        if (endpoint || starting) {
            return;
        }
        starting = start_native_chat_endpoint({ registration_file,
            list(payload, authority) {
                if (!owner || (authority.provider_session_id && authority.provider_session_id !== owner.session_id)) {
                    return { available: false, reason: "omp_native_conversation_unavailable" };
                }
                return { available: true, candidates: payload.cursor ? [] :
                    [{ id: owner.conversation_id, title: owner.ctx.sessionManager.getSessionName?.() || "oh-my-pi" }], cursor: "", more: false };
            },
            open(payload, authority, emit) {
                const selected = owner;
                if (!selected || payload.conversation_id !== selected.conversation_id || !current(selected.ctx) ||
                    (authority.provider_session_id && authority.provider_session_id !== selected.session_id)) {
                    return { result: { available: false, reason: "omp_native_conversation_unavailable" } };
                }
                const projection = new Native_chat_projection(emit);
                selected.views.add(projection);
                const readiness = state(selected);
                const result = { available: true, stream_id: payload.stream_id, conversation_id: selected.conversation_id,
                    title: selected.ctx.sessionManager.getSessionName?.() || "oh-my-pi", features: readiness.features,
                    input_available: readiness.input_available,
                    ...readiness.input_reason ? { input_reason: readiness.input_reason } : {} };
                publish(selected);
                return { result,
                    close() { selected.views.delete(projection); projection.close(); },
                    read_resource: request => projection.read_resource(request),
                    async submit(request, operation) {
                        const content = await native_inputs(request.inputs);
                        if (selected !== owner || projection.closed || !current(selected.ctx) || !state(selected).input_available) {
                            return unavailable("omp_native_conversation_unavailable");
                        }
                        // Native followUp captures sessionGeneration before preprocessing,
                        // but tree/branch only change promptGeneration. Reserve the native
                        // cancellable preflight until this admission settles, including when
                        // the rich observer closes or the transport deadline expires.
                        const admission = { session_id: selected.session_id };
                        admissions.add(admission);
                        let acknowledged = false;
                        try {
                            operation.dispatched();
                            const completion = pi.sendUserMessage(content, { deliverAs: "followUp", attribution: "user" });
                            if (!completion || typeof completion.then !== "function") {
                                return { disposition: "uncertain", reason: "omp_native_admission_unacknowledged" };
                            }
                            acknowledged = true;
                            await completion;
                            return { disposition: "accepted", receipt: request.operation_id };
                        }
                        finally {
                            if (acknowledged) {
                                admissions.delete(admission);
                            }
                            else {
                                // A void/throwing API gave no completion boundary. Preserve
                                // the preflight guard; another native activation may clear it.
                                selected.input_unconfirmed = true;
                                if (selected === owner) publish(selected);
                            }
                        }
                    },
                    async respond(request, operation) {
                        if (selected !== owner || projection.closed || !current(selected.ctx)) {
                            return unavailable("omp_native_conversation_unavailable");
                        }
                        const pending = projection.requests.get(request.request_id);
                        if (!pending || pending.revision !== request.revision || !pending.response_available ||
                            selected.responses.has(request.request_id))
                        {
                            return { disposition: "rejected", reason: "omp_native_request_stale" };
                        }
                        const approval = selected.approvals.get(request.request_id);
                        const plan = selected.plan?.reviewId === request.request_id ? selected.plan : undefined;
                        const answer = request.kind === "cancel" ? "deny" : request.response.decision;
                        const plan_answer = request.response;
                        if (approval && ((request.kind === "answer" && Object.keys(request.response).some(key => key !== "decision")) ||
                            !selected.ctx.getPendingToolApprovals().some(event =>
                            event.approvalId === approval.approvalId && event.answerable && !event.signal?.aborted) ||
                            !offered_answer(approval, answer)))
                        {
                            return { disposition: "rejected", reason: "omp_native_approval_stale" };
                        }
                        if (plan && (request.kind === "cancel" || selected.ctx.getPendingPlanReview()?.reviewId !== plan.reviewId ||
                            plan_answer.choice !== "refine" ||
                            Object.keys(plan_answer).some(key => !["choice", "feedback"].includes(key)) ||
                            (plan_answer.feedback !== undefined && typeof plan_answer.feedback !== "string") ||
                            !plan.options.some(option => !option.disabled && option.id === plan_answer.choice) ||
                            (typeof plan_answer.feedback !== "string" || !plan_answer.feedback.trim())))
                        {
                            return { disposition: "rejected", reason: "omp_native_plan_answer_invalid" };
                        }
                        if (!approval && !plan) {
                            return { disposition: "rejected", reason: "omp_native_request_stale" };
                        }
                        let settle;
                        const completion = new Promise(resolve => { settle = resolve; });
                        const cancel = () => settle({ disposition: "uncertain", reason: "omp_native_response_unconfirmed" });
                        selected.responses.set(request.request_id, event => {
                            if (event.disposition) {
                                settle(event);
                            }
                            else {
                                const matched = event.by === "extension" && (approval ? event.approved === (answer !== "deny") :
                                    event.choice === plan_answer.choice);
                                settle(matched ? { disposition: "accepted", receipt: request.operation_id } :
                                    { disposition: "uncertain", reason: "omp_native_response_unconfirmed" });
                            }
                        });
                        operation.signal.addEventListener("abort", cancel, { once: true });
                        try {
                            operation.dispatched();
                            const admitted = approval ? selected.ctx.resolveToolApproval(approval.approvalId, answer) :
                                selected.ctx.resolvePlanReview(plan.reviewId, plan_answer.choice, {
                                    ...plan_answer.feedback !== undefined ? { feedback: plan_answer.feedback } : {},
                                });
                            if (!admitted) {
                                return { disposition: "rejected", reason: "omp_native_request_stale" };
                            }
                            return await completion;
                        }
                        finally {
                            operation.signal.removeEventListener("abort", cancel);
                            selected.responses.delete(request.request_id);
                        }
                    },
                };
            },
        }).then(value => { endpoint = value; }, () => {}).finally(() => { starting = undefined; });
        await starting;
    }

    for (const name of ["session_before_tree", "session_before_branch", "session_before_switch"]) {
        pi.on(name, (event, ctx) => {
            if (ctx.agent?.kind !== "main") return;
            const session_id = ctx.sessionManager.getSessionId();
            const resets_generation = name === "session_before_switch" && ["new", "resume"].includes(event.reason);
            if (!resets_generation && [...admissions].some(admission => admission.session_id === session_id)) {
                try {
                    ctx.ui?.notify?.("Input from rich chat is still pending. Try navigating again once it finishes.", "warning");
                }
                catch { /* A notification failure cannot authorize the transition. */ }
                return { cancel: true };
            }
            // New/resume already invalidate in-flight native admission; fork does
            // not. All three preflights revoke new rich dispatch before further
            // native hooks, summaries or transcript/identity changes can await.
            // A cancelled native transition has no public completion event, so
            // only a subsequent native activation restores rich authority.
            if (current(ctx)) retire("omp_native_transition_pending");
        });
    }
    for (const name of ["session_start", "session_switch", "session_clear", "session_branch", "session_tree"]) {
        pi.on(name, activate);
    }
    pi.on("tool_approval_requested", (event, ctx) => {
        const selected = current(ctx);
        if (selected && event.sessionId === selected.session_id && !event.signal?.aborted) {
            selected.approval_listeners.get(event.approvalId)?.();
            selected.approvals.set(event.approvalId, event);
            const abort = () => {
                if (selected.approvals.get(event.approvalId) === event) {
                    selected.approvals.delete(event.approvalId);
                    selected.approval_listeners.delete(event.approvalId);
                }
                if (selected === owner) {
                    publish(selected);
                }
            };
            event.signal?.addEventListener("abort", abort, { once: true });
            selected.approval_listeners.set(event.approvalId, () => event.signal?.removeEventListener("abort", abort));
            publish(selected);
        }
    });
    pi.on("tool_approval_resolved", (event, ctx) => {
        const selected = current(ctx);
        if (selected && event.sessionId === selected.session_id) {
            selected.responses.get(event.approvalId)?.(event);
            selected.approval_listeners.get(event.approvalId)?.();
            selected.approval_listeners.delete(event.approvalId);
            selected.approvals.delete(event.approvalId);
            publish(selected);
        }
    });
    pi.on("plan_review_requested", (event, ctx) => {
        const selected = current(ctx);
        if (selected && event.sessionId === selected.session_id) {
            selected.plan = event;
            publish(selected);
        }
    });
    pi.on("plan_review_resolved", (event, ctx) => {
        const selected = current(ctx);
        if (selected && event.sessionId === selected.session_id && selected.plan?.reviewId === event.reviewId) {
            selected.responses.get(event.reviewId)?.(event);
            selected.plan = undefined;
            publish(selected);
        }
    });
    for (const name of ["message_start", "message_update", "message_end"]) {
        pi.on(name, (event, ctx) => {
            const selected = current(ctx);
            if (!selected) {
                return;
            }
            const message = event.message;
            const key = message.role === "toolResult" ? `tool:${message.toolCallId}` : message.role;
            let row = selected.active.get(key);
            if (name === "message_start") {
                if (row) {
                    retire("omp_native_message_order_lost");
                    return;
                }
                row = { id: `live:${selected.conversation_id}:${++selected.serial}`, message: copy(message), state: "in_progress" };
                selected.active.set(key, row);
                selected.messages.push(row);
            }
            else {
                if (!row) {
                    retire("omp_native_message_order_lost");
                    return;
                }
                row.message = copy(message);
            }
            if (name === "message_end") {
                row.state = native_completion_state(message);
                selected.active.delete(key);
            }
            publish(selected);
        });
    }
    pi.on("session_shutdown", async (_event, ctx) => {
        if (ctx.agent?.kind !== "main") {
            return;
        }
        retire("omp_native_conversation_unloaded");
        admissions.clear();
        await starting;
        await endpoint?.close();
        endpoint = undefined;
    });
}
