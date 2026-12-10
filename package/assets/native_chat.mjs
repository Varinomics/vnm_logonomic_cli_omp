import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { Native_chat_projection, start_native_chat_endpoint } from "./session_chat_native_endpoint.mjs";

const fresh = () => randomBytes(16).toString("hex");
const copy = value => JSON.parse(JSON.stringify(value));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const unavailable = reason => ({ disposition: "unavailable", reason });
const rejected = reason => ({ disposition: "rejected", reason });
const max_history = 8 * 1024 * 1024;
const max_frame = 64 * 1024 * 1024;
const features = [
    ...["text", "markdown", "reasoning", "tools", "image", "resources", "input_text", "input_image",
        "approval", "choice", "form", "url"].map(id => ({ id, available: true })),
    { id: "widgets", available: false, reason: "omp_native_html_form_unsupported" },
    ...["audio", "video", "file", "input_audio", "input_file"]
        .map(id => ({ id, available: false, reason: "omp_rpc_input_kind_unavailable" })),
];

/** OMP's documented JSONL/v2 transport. A partial or interrupted logical frame
 * cannot become a native event in the selected conversation. */
export class Rpc_frames
{
    constructor(deliver)
    {
        this.deliver = deliver;
        this.pending = Buffer.alloc(0);
        this.chunk = undefined;
    }

    write(bytes)
    {
        this.pending = Buffer.concat([this.pending, bytes]);
        for (;;) {
            const end = this.pending.indexOf(10);
            if (end < 0) {
                if (this.pending.length > 1024 * 1024) throw new Error("omp_rpc_frame_capacity");
                return;
            }
            if (end >= 1024 * 1024) throw new Error("omp_rpc_frame_capacity");
            const line = this.pending.subarray(0, end);
            this.pending = this.pending.subarray(end + 1);
            if (!line.length) continue;
            const frame = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
            if (!object(frame)) throw new Error("omp_rpc_frame_invalid");
            if (frame.type !== "rpc_chunk") {
                if (this.chunk) throw new Error("omp_rpc_chunk_interrupted");
                this.deliver(frame);
                continue;
            }
            if (typeof frame.chunkId !== "string" || !frame.chunkId || frame.chunkId.length > 256 ||
                !Number.isSafeInteger(frame.index) || frame.index < 0 || !Number.isSafeInteger(frame.count) ||
                frame.count < 1 || frame.count > 65536 || !Number.isSafeInteger(frame.byteLength) ||
                frame.byteLength < 1 || frame.byteLength > max_frame || typeof frame.data !== "string" ||
                !/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data))
            {
                throw new Error("omp_rpc_chunk_invalid");
            }
            const decoded = Buffer.from(frame.data, "base64");
            if (decoded.toString("base64") !== frame.data) throw new Error("omp_rpc_chunk_invalid");
            if (!this.chunk) {
                if (frame.index !== 0) throw new Error("omp_rpc_chunk_order");
                this.chunk = { id: frame.chunkId, count: frame.count, size: frame.byteLength,
                    next: 0, bytes: 0, parts: [] };
            }
            const held = this.chunk;
            if (frame.chunkId !== held.id || frame.count !== held.count || frame.byteLength !== held.size ||
                frame.index !== held.next || held.bytes + decoded.length > held.size)
            {
                throw new Error("omp_rpc_chunk_order");
            }
            held.parts.push(decoded);
            held.bytes += decoded.length;
            ++held.next;
            if (held.next === held.count) {
                if (held.bytes !== held.size) throw new Error("omp_rpc_chunk_size");
                const logical = JSON.parse(new TextDecoder("utf-8", { fatal: true })
                    .decode(Buffer.concat(held.parts)));
                this.chunk = undefined;
                if (!object(logical) || logical.type === "rpc_chunk") throw new Error("omp_rpc_chunk_invalid");
                this.deliver(logical);
            }
        }
    }

    finish()
    {
        if (this.pending.length || this.chunk) throw new Error("omp_rpc_stream_incomplete");
    }
}

function completion(message)
{
    return message.stopReason === "aborted" ? "cancelled" :
        message.stopReason === "error" || message.isError ? "failed" : "completed";
}

function message_records(owner, projection)
{
    const records = [];
    for (const row of owner.messages) {
        const message = row.message;
        if (message.role === "custom" && message.display === false) continue;
        const role = message.role === "toolResult" ? "tool" : message.role === "user" ? "user" :
            message.role === "assistant" ? "assistant" : "system";
        const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] :
            Array.isArray(message.content) ? message.content : [{ type: "native", value: message }];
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
            if (part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
                const bytes = Buffer.from(part.data, "base64");
                if (bytes.toString("base64") !== part.data) throw new Error("omp_rpc_image_invalid");
                record.kind = "image";
                record.resource = projection.resource(bytes, part.mimeType);
            }
            else {
                record.kind = "tool_result";
                projection.data(record, { native_content: part });
            }
            records.push(record);
        }
        if (typeof message.errorMessage === "string" && message.errorMessage) {
            records.push({ id: `${row.id}:error`, message_id: row.id, turn_id: "", role, phase: "unknown",
                revision: 1, state: row.state, kind: "text", label: "", text: message.errorMessage,
                tool_call_id: "", data: {} });
        }
    }
    return records;
}

function pending_request(dialog, projection)
{
    const frame = dialog.frame;
    const result = { id: frame.id, revision: 1, kind: "form", title: frame.title || "", prompt: frame.message || "",
        message_id: "", record_id: "", data: {}, response_available: !dialog.sent,
        ...dialog.sent ? { response_reason: "omp_native_ui_reply_unacknowledged" } : {} };
    if (frame.method === "confirm") {
        result.kind = "approval";
        result.data = { decisions: [{ id: "yes", label: "Yes", value: true },
            { id: "no", label: "No", value: false }] };
    }
    else
    if (frame.method === "select") {
        result.kind = "choice";
        result.data = { questions: [{ id: "selection", label: frame.title || "", prompt: "", multiple: false,
            options: frame.options.map((label, index) => ({ label, value: label,
                description: [frame.selectionMarker === "checkbox" && index < (frame.markableCount ?? frame.options.length) ?
                    (frame.checkedIndices?.includes(index) ? "Currently checked" : "Currently unchecked") : "",
                    frame.optionDetails?.[index]?.description || ""].filter(Boolean).join(". ") })) }] };
    }
    else
    if (frame.method === "ask") {
        // This is the native structured ask contract, including its free-text
        // answer. Native HTML forms below retain their own whole-form surface.
        const properties = Object.fromEntries(frame.questions.map(question => [question.id, {
            type: "object", title: question.header || question.question,
            description: [question.question, ...question.options.flatMap(option => [
                option.description ? `${option.label}: ${option.description}` : "", option.preview || ""])]
                .filter(Boolean).join("\n"),
            additionalProperties: false, properties: {
                selectedOptions: { type: "array", title: "Options", uniqueItems: true,
                    ...question.multi ? {} : { maxItems: 1 },
                    items: { type: "string", enum: question.options.map(option => option.label) } },
                customInput: { type: "string", title: "Other answer" },
            },
        }]));
        result.data = { schema: { type: "object", additionalProperties: false, properties,
            required: frame.questions.map(question => question.id) }, response_wrapper: "value" };
    }
    else
    if (frame.method === "open_url") {
        result.kind = "url";
        result.prompt = frame.instructions || "";
        result.data = { url: frame.launchUrl || frame.url };
        result.response_available = false;
        result.response_reason = "omp_native_url_has_no_reply";
    }
    else {
        result.data = { schema: { type: "string", title: frame.title || "" }, response_wrapper: "value",
            ui_schema: { "ui:widget": frame.secret ? "password" : frame.method === "editor" ? "textarea" : "text",
                "ui:placeholder": frame.placeholder || "" }, initial_value: frame.prefill || "" };
    }
    projection.data(result, result.data);
    return result;
}

async function native_inputs(inputs)
{
    const text = [];
    const images = [];
    let remaining = 8 * 1024 * 1024;
    for (const input of inputs) {
        if (input.kind === "text") {
            text.push(input.text);
            continue;
        }
        if (input.kind !== "image" || !isAbsolute(input.path) || !/^image\/[a-zA-Z0-9.+-]+$/.test(input.mime_type)) {
            throw new Error("omp_rpc_input_kind_unavailable");
        }
        const file = await open(input.path, "r");
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > remaining) throw new Error("omp_rpc_image_capacity");
            const parts = [];
            for (;;) {
                const bytes = Buffer.alloc(Math.min(65536, remaining + 1));
                const read = await file.read(bytes, 0, bytes.length, null);
                if (!read.bytesRead) break;
                remaining -= read.bytesRead;
                if (remaining < 0) throw new Error("omp_rpc_image_capacity");
                parts.push(bytes.subarray(0, read.bytesRead));
            }
            images.push({ type: "image", mimeType: input.mime_type, data: Buffer.concat(parts).toString("base64") });
        }
        finally {
            await file.close();
        }
    }
    return { message: text.join("\n"), ...images.length ? { images } : {} };
}

/** One explicitly launched RPC UI process is the native owner. The terminal
 * remains its protocol console; it is not represented as the stock TUI. */
export async function run_native_chat({ command, args, registration_file,
    input = process.stdin, output = process.stdout, error_output = process.stderr,
    environment = process.env, working_directory })
{
    if (!isAbsolute(registration_file) || typeof command !== "string" || !Array.isArray(args)) {
        throw new Error("omp_rpc_launch_invalid");
    }
    let native;
    const calls = new Map();
    const prompts = new Map();
    let owner;
    let endpoint;
    let closed = false;
    let negotiated = false;
    let native_ready = false;
    let initialising = false;
    let refresh_requested = false;
    let terminal_calls = 0;
    let input_bytes = Buffer.alloc(0);
    let complete;
    const finished = new Promise(resolve => { complete = resolve; });

    function retire(reason)
    {
        if (!owner) return;
        for (const view of owner.views) view.fail(reason);
        owner.views.clear();
        owner = undefined;
    }

    function selection()
    {
        retire("omp_rpc_selection_retired");
        owner = { id: fresh(), native_id: "", title: "oh-my-pi", messages: [], active: new Map(),
            dialogs: new Map(), notices: [], views: new Set(), serial: 0, events: 0, history: false, busy: true };
        return owner;
    }

    function readiness(selected)
    {
        const blocked = !selected.history || selected.busy || terminal_calls > 0 ||
            [...selected.dialogs.values()].some(item => item.frame.method !== "open_url");
        return { features, history_complete: selected.history, history_coverage: "retained_window",
            input_available: !blocked, ...blocked ? { input_reason: "omp_native_turn_or_dialog_pending" } : {} };
    }

    function publish(selected = owner)
    {
        if (!selected || selected !== owner) return;
        if (selected.messages.length > 4096 || selected.dialogs.size > 128 || selected.notices.length > 128 ||
            Buffer.byteLength(JSON.stringify([selected.messages, selected.notices, [...selected.dialogs]])) > max_history)
        {
            retire("omp_rpc_history_capacity");
            return;
        }
        for (const projection of selected.views) {
            try {
                const records = [...message_records(selected, projection), ...selected.notices];
                const requests = [...selected.dialogs.values()].map(dialog => pending_request(dialog, projection));
                projection.publish(records, requests, readiness(selected));
            }
            catch {
                projection.fail("omp_rpc_projection_unavailable");
            }
        }
    }

    // The explicit RPC console displays native logical frames in protocol v2
    // framing. Backpressure pauses the native stream; bounded pending output
    // cannot grow into an unbounded terminal transcript.
    function show(frame)
    {
        const bytes = Buffer.from(JSON.stringify(frame));
        const frames = bytes.length + 1 <= 1024 * 1024 ? [Buffer.concat([bytes, Buffer.from("\n")])] : [];
        if (!frames.length) {
            const size = 512 * 1024;
            const count = Math.ceil(bytes.length / size);
            const chunkId = fresh();
            for (let index = 0; index < count; ++index) {
                frames.push(Buffer.from(JSON.stringify({ type: "rpc_chunk", chunkId, index, count,
                    byteLength: bytes.length, data: bytes.subarray(index * size, (index + 1) * size).toString("base64") }) + "\n"));
            }
        }
        for (const physical of frames) {
            if (output.writableLength + physical.length > 2 * max_frame) throw new Error("omp_rpc_output_capacity");
            if (!output.write(physical)) native?.stdout.pause();
        }
    }

    function write(frame)
    {
        if (closed || native.stdin.destroyed || native.stdin.writableEnded) throw new Error("omp_rpc_closed");
        const bytes = `${JSON.stringify(frame)}\n`;
        if (Buffer.byteLength(bytes) > max_frame || native.stdin.writableLength + Buffer.byteLength(bytes) > max_frame) {
            throw new Error("omp_rpc_input_capacity");
        }
        native.stdin.write(bytes);
    }

    function call(type, payload = {}, terminal)
    {
        if (calls.size >= 64 || prompts.size >= 64) return Promise.reject(new Error("omp_rpc_request_capacity"));
        const id = `logonomic:${fresh()}`;
        return new Promise((resolve, reject) => {
            const held = { resolve, reject, terminal, type, selection: owner };
            calls.set(id, held);
            if (["prompt", "abort_and_prompt"].includes(type)) prompts.set(id, held);
            try { write({ ...payload, id, type }); }
            catch (error) { calls.delete(id); prompts.delete(id); reject(error); }
        });
    }

    async function acquire()
    {
        if (!negotiated || !owner || owner.history || terminal_calls || closed) return;
        if (initialising) { refresh_requested = true; return; }
        initialising = true;
        const selected = owner;
        try {
            const state = await call("get_state");
            if (selected !== owner || closed) return;
            if (!state.success || typeof state.data?.sessionId !== "string" || !state.data.sessionId ||
                typeof state.data.isSettled !== "boolean")
            {
                retire("omp_rpc_native_state_unavailable");
                return;
            }
            selected.native_id = state.data.sessionId;
            selected.title = state.data.sessionName || "oh-my-pi";
            selected.busy = state.data.isSettled !== true;
            if (selected.busy) { publish(selected); return; }
            const events = selected.events;
            const history = await call("get_messages");
            if (selected !== owner || closed) return;
            if (selected.events !== events || selected.busy) {
                refresh_requested = !selected.busy;
                return;
            }
            if (!history.success || !Array.isArray(history.data?.messages)) {
                retire("omp_rpc_native_history_unavailable");
                return;
            }
            selected.messages = history.data.messages.map(message => ({
                id: `${selected.id}:${++selected.serial}`, message, state: completion(message) }));
            selected.active.clear();
            selected.history = true;
            selected.busy = false;
            publish(selected);
        }
        catch {
            if (selected === owner) retire("omp_rpc_acquisition_unavailable");
        }
        finally {
            initialising = false;
            if (refresh_requested) { refresh_requested = false; void acquire(); }
        }
    }

    function answer(selected, dialog, response, operation)
    {
        if (selected !== owner || !selected.dialogs.has(dialog.frame.id) || dialog.sent) {
            return unavailable("omp_native_request_unavailable");
        }
        operation.dispatched();
        dialog.sent = true;
        write({ type: "extension_ui_response", id: dialog.frame.id, ...response });
        publish(selected);
        // The native side channel has no winner/admission acknowledgement.
        return { disposition: "uncertain", reason: "omp_native_ui_reply_unacknowledged" };
    }

    endpoint = await start_native_chat_endpoint({ registration_file,
        list(payload, authority) {
            if (!owner || (authority.provider_session_id && authority.provider_session_id !== owner.native_id))
            {
                return { available: false, reason: "omp_rpc_conversation_unavailable" };
            }
            return { available: true, candidates: payload.cursor ? [] : [{ id: owner.id, title: owner.title }],
                cursor: "", more: false };
        },
        open(payload, authority, emit) {
            const selected = owner;
            if (!selected || payload.conversation_id !== selected.id || (authority.provider_session_id && authority.provider_session_id !== selected.native_id))
            {
                return { result: { available: false, reason: "omp_rpc_conversation_unavailable" } };
            }
            const projection = new Native_chat_projection(emit);
            selected.views.add(projection);
            const state = readiness(selected);
            publish(selected);
            return { result: { available: true, stream_id: payload.stream_id, conversation_id: selected.id,
                title: selected.title, features, input_available: state.input_available,
                ...state.input_reason ? { input_reason: state.input_reason } : {} },
                close() { selected.views.delete(projection); projection.close(); },
                read_resource: request => projection.read_resource(request),
                async submit(request, operation) {
                    const inputs = await native_inputs(request.inputs);
                    if (selected !== owner || projection.closed || !readiness(selected).input_available) {
                        return unavailable("omp_rpc_conversation_not_ready");
                    }
                    operation.dispatched();
                    selected.busy = true;
                    publish(selected);
                    const reply = await call("prompt", inputs);
                    if (!reply.success) {
                        if (selected === owner) {
                            const state = await call("get_state");
                            if (state.success && state.data?.sessionId === selected.native_id) {
                                selected.busy = state.data.isSettled !== true;
                                publish(selected);
                            }
                            else retire("omp_rpc_native_state_unavailable");
                        }
                        return { disposition: "rejected", reason: "omp_native_prompt_rejected",
                            data: { native_error: typeof reply.error === "string" ? reply.error.slice(0, 2048) : "" } };
                    }
                    if (reply.data?.agentInvoked === false && selected === owner) {
                        selection();
                        void acquire();
                    }
                    return { disposition: "accepted", receipt: reply.id };
                },
                respond(request, operation) {
                    const dialog = selected.dialogs.get(request.request_id);
                    if (!dialog || projection.closed || projection.requests.get(request.request_id)?.revision !== request.revision) {
                        return unavailable("omp_native_request_unavailable");
                    }
                    const frame = dialog.frame;
                    if (frame.method === "open_url" || frame.method === "form") return rejected("omp_native_answer_invalid");
                    if (request.kind === "cancel") return answer(selected, dialog, { cancelled: true }, operation);
                    const response = request.response;
                    if (frame.method === "confirm" && typeof response.decision === "boolean") {
                        return answer(selected, dialog, { confirmed: response.decision }, operation);
                    }
                    if (frame.method === "select" && typeof response.answers?.selection === "string" &&
                        frame.options.includes(response.answers.selection))
                    {
                        return answer(selected, dialog, { value: response.answers.selection }, operation);
                    }
                    if (["input", "editor"].includes(frame.method) && typeof response.value === "string") {
                        return answer(selected, dialog, { value: response.value }, operation);
                    }
                    if (frame.method === "ask" && object(response.value)) {
                        const answers = [];
                        for (const question of frame.questions) {
                            const value = response.value[question.id];
                            if (!object(value)) return rejected("omp_native_answer_invalid");
                            const selected_options = value.selectedOptions ?? [];
                            const custom = value.customInput ?? "";
                            if (!Array.isArray(selected_options) || typeof custom !== "string" ||
                                new Set(selected_options).size !== selected_options.length ||
                                (!question.multi && (selected_options.length > 1 || (selected_options.length && custom.trim()))) ||
                                selected_options.some(option => !question.options.some(candidate => candidate.label === option)))
                            {
                                return rejected("omp_native_answer_invalid");
                            }
                            answers.push({ id: question.id, selectedOptions: selected_options,
                                ...custom.trim() ? { customInput: custom } : {} });
                        }
                        return answer(selected, dialog, { answers }, operation);
                    }
                    return rejected("omp_native_answer_invalid");
                },
            };
        },
    });

    function frame_received(frame)
    {
        if (frame.type === "response") {
            const held = calls.get(frame.id);
            if (held) {
                if (frame.command !== held.type || typeof frame.success !== "boolean") throw new Error("omp_rpc_response_invalid");
                calls.delete(frame.id);
                if (held.terminal) {
                    const shown = { ...frame, ...held.terminal.id === undefined ? {} : { id: held.terminal.id } };
                    if (held.terminal.id === undefined) delete shown.id;
                    show(shown);
                }
                if (frame.command === "prompt" && (!frame.success || frame.data?.agentInvoked === false)) {
                    prompts.delete(frame.id);
                    if (frame.success && held.selection === owner) { selection(); void acquire(); }
                }
                held.resolve(frame);
                return;
            }
        }
        const prompted = frame.type === "prompt_result" ? prompts.get(frame.id) : undefined;
        if (prompted) {
            prompts.delete(frame.id);
            const shown = { ...frame };
            if (prompted.terminal) {
                if (prompted.terminal.id === undefined) delete shown.id;
                else shown.id = prompted.terminal.id;
            }
            show(shown);
        }
        else show(frame);
        if (frame.type === "ready") {
            if (native_ready || !Array.isArray(frame.supportedProtocolVersions) || !frame.supportedProtocolVersions.includes(2)) {
                throw new Error("omp_rpc_lossless_protocol_unavailable");
            }
            native_ready = true;
            selection();
            void call("negotiate_protocol", { protocolVersion: 2 }).then(async reply => {
                if (!reply.success || reply.data?.protocolVersion !== 2) throw new Error("omp_rpc_lossless_protocol_unavailable");
                // This only enables extension ui.askDialog. The stock ask
                // tool still uses HTML and is explicitly cancelled below.
                await call("set_ask_dialog", { enabled: true });
                negotiated = true;
                void acquire();
            }).catch(stop);
            return;
        }
        const selected = owner;
        if (!selected) return;
        if (frame.type === "rpc_frame_error") {
            retire("omp_rpc_native_content_overflow");
            return;
        }
        if (frame.type === "session_info_update") {
            if (selected.native_id && frame.sessionId !== selected.native_id) {
                selection();
                void acquire();
            }
            else {
                if (typeof frame.sessionId === "string" && frame.sessionId) selected.native_id = frame.sessionId;
                selected.title = frame.title || selected.title;
            }
        }
        if (frame.type === "extension_ui_request") {
            if (frame.method === "cancel") selected.dialogs.delete(frame.targetId);
            else
            if (frame.method === "form") {
                if (typeof frame.id !== "string" || !frame.id) throw new Error("omp_native_request_identity_invalid");
                const id = `unsupported-form:${frame.id}`;
                selected.notices.push({ id, message_id: id, turn_id: "", role: "system", phase: "unknown", revision: 1,
                    state: "completed", kind: "text", label: "Native HTML form unavailable", tool_call_id: "",
                    text: "OMP requested an HTML form. This RPC UI mode cannot display that form, so the native request was cancelled without an answer. The built-in ask tool requires the native TUI.",
                    data: { source: "logonomic", reason: "omp_native_html_form_unsupported" } });
                // Native hosts without a form renderer must cancel. Do not
                // set timedOut: native timeouts submit defaults instead.
                write({ type: "extension_ui_response", id: frame.id, cancelled: true });
            }
            else
            if (["select", "confirm", "input", "editor", "ask", "open_url"].includes(frame.method)) {
                if (typeof frame.id !== "string" || !frame.id || selected.dialogs.has(frame.id)) {
                    throw new Error("omp_native_request_identity_invalid");
                }
                selected.dialogs.set(frame.id, { frame: copy(frame), sent: false });
            }
        }
        if (["agent_start", "message_start", "message_update", "message_end", "turn_end"].includes(frame.type)) ++selected.events;
        if (frame.type === "agent_start") selected.busy = true;
        if (frame.type === "turn_end") {
            if (object(frame.message)) {
                const row = selected.messages.findLast(item => item.message.role === "assistant");
                if (row) { row.message = copy(frame.message); row.state = completion(frame.message); }
            }
            for (const result of frame.toolResults || []) {
                const row = selected.messages.findLast(item => item.message.role === "toolResult" &&
                    item.message.toolCallId === result.toolCallId);
                if (row) { row.message = copy(result); row.state = completion(result); }
            }
        }
        if (["message_start", "message_update", "message_end"].includes(frame.type) && object(frame.message)) {
            const message = frame.message;
            const key = message.role === "toolResult" ? `tool:${message.toolCallId}` : message.role;
            let row = selected.active.get(key);
            if (frame.type === "message_start") {
                if (row) throw new Error("omp_rpc_message_order_invalid");
                row = { id: `${selected.id}:${++selected.serial}`, message: copy(message), state: "in_progress" };
                selected.active.set(key, row);
                selected.messages.push(row);
            }
            else {
                if (!row) throw new Error("omp_rpc_message_order_invalid");
                row.message = copy(message);
            }
            if (frame.type === "message_end") {
                row.state = completion(message);
                selected.active.delete(key);
            }
        }
        if (frame.type === "prompt_result" && frame.sessionSettled === true) selected.busy = false;
        if (frame.type === "prompt_result" && frame.agentInvoked === false && prompted?.selection === owner) {
            selection();
            void acquire();
        }
        if (frame.type === "session_settled") {
            selected.busy = false;
            for (const [id, dialog] of selected.dialogs) {
                if (dialog.sent || dialog.frame.method === "open_url") selected.dialogs.delete(id);
            }
            void acquire();
        }
        publish();
    }

    function stop(error)
    {
        retire(/^omp_[a-z0-9_]+$/.test(error?.message || "") ? error.message : "omp_rpc_transport_lost");
        native.kill("SIGTERM");
    }

    native = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
        env: environment, cwd: working_directory });
    const decoder = new Rpc_frames(frame_received);
    native.stdout.on("data", bytes => {
        try { decoder.write(bytes); }
        catch (error) { stop(error); }
    });
    const resume_output = () => native.stdout.resume();
    output.on("drain", resume_output);
    output.on("error", stop);
    native.stderr.pipe(error_output, { end: false });
    native.on("error", stop);
    native.stdin.on("error", stop);
    native.on("close", async (code, signal) => {
        if (closed) return;
        closed = true;
        input.off("data", terminal_input);
        input.off("end", terminal_end);
        input.pause();
        output.off("drain", resume_output);
        output.off("error", stop);
        try { decoder.finish(); }
        catch { code = code || 1; }
        retire("omp_rpc_native_process_closed");
        for (const held of calls.values()) held.reject(new Error("omp_rpc_native_process_closed"));
        calls.clear();
        prompts.clear();
        await endpoint.close();
        complete({ code, signal });
    });

    async function terminal_command(command_frame)
    {
        if (!object(command_frame) || typeof command_frame.type !== "string") {
            throw new Error("omp_rpc_terminal_frame_invalid");
        }
        if (["extension_ui_response", "host_tool_update", "host_tool_result", "host_uri_result"].includes(command_frame.type)) {
            if (command_frame.type === "extension_ui_response") owner?.dialogs.delete(command_frame.id);
            write(command_frame);
            publish();
            return;
        }
        if (command_frame.type === "set_event_filter") {
            show({ type: "response", id: command_frame.id, command: command_frame.type, success: false,
                error: "The explicit RPC UI requires the complete native event stream." });
            return;
        }
        if (command_frame.type === "negotiate_protocol") {
            show({ type: "response", id: command_frame.id, command: "negotiate_protocol",
                success: command_frame.protocolVersion === 2,
                ...command_frame.protocolVersion === 2 ? { data: { protocolVersion: 2 } } :
                    { error: "This explicit RPC UI uses native lossless protocol v2." } });
            return;
        }
        ++terminal_calls;
        selection();
        try {
            await call(command_frame.type, command_frame, { id: command_frame.id });
        }
        finally {
            --terminal_calls;
            void acquire();
        }
    }

    function terminal_input(bytes)
    {
        input_bytes = Buffer.concat([input_bytes, bytes]);
        if (input_bytes.length > max_frame) { stop(new Error("omp_rpc_terminal_capacity")); return; }
        for (;;) {
            const end = input_bytes.indexOf(10);
            if (end < 0) return;
            const line = input_bytes.subarray(0, end);
            input_bytes = input_bytes.subarray(end + 1);
            if (!line.length) continue;
            try {
                const frame = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
                void terminal_command(frame).catch(stop);
            }
            catch {
                try {
                    show({ type: "response", command: "parse", success: false,
                        error: "The RPC console accepts one JSON command per line." });
                }
                catch (error) { stop(error); }
            }
        }
    }

    function terminal_end()
    {
        native.stdin.end();
    }

    input.on("data", terminal_input);
    input.once("end", terminal_end);
    return { native, finished, close() { native.stdin.end(); }, terminate(signal = "SIGTERM") { native.kill(signal); } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const [registration_file, separator, command, ...args] = process.argv.slice(2);
    if (separator !== "--" || !command) throw new Error("omp_rpc_launch_invalid");
    const runtime = await run_native_chat({ command, args, registration_file });
    process.on("SIGTERM", () => runtime.terminate("SIGTERM"));
    process.on("SIGINT", () => runtime.terminate("SIGINT"));
    const result = await runtime.finished;
    process.exitCode = result.code ?? (result.signal === "SIGINT" ? 130 : 143);
}
