// Test-only ordinary OMP RPC-ui peer. Its oracle is upstream docs/rpc.md at
// 6db4edd21a3df136a0609e4f59028674f1f761f3; it is not the stock native CLI.
import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

const configuration = process.env.OMP_RPC_UI_FIXTURE_CONFIG ?
    JSON.parse(readFileSync(process.env.OMP_RPC_UI_FIXTURE_CONFIG, "utf8")) : undefined;
const journal = configuration?.log || process.env.OMP_RPC_UI_FIXTURE_LOG;
const native_id = "omp-rpc-ui-fixture";
const messages = [{ role: "user", content: [{ type: "text", text: "Native RPC UI history" },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=" }] }];
let active_prompt;
let busy = false;
let dialog;
let sequence = 0;
let streamed;
const output = frame => process.stdout.write(JSON.stringify(frame) + "\n");
const record = frame => { if (journal) appendFileSync(journal, JSON.stringify(frame) + "\n"); };
const reply = (frame, data = {}) => output({ type: "response", id: frame.id, command: frame.type, success: true, data });
const message = value => {
    output({ type: "message_start", message: value });
    output({ type: "message_end", message: value });
    messages.push(value);
};

function finish(text)
{
    if (streamed) {
        output({ type: "message_end", message: streamed });
        messages.push(streamed);
        streamed = undefined;
    }
    else message({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });
    busy = false;
    output({ type: "agent_end", messages: [], yielded: true });
    output({ type: "prompt_result", id: active_prompt.id, agentInvoked: true, status: "completed", sessionSettled: true });
    output({ type: "session_settled" });
    record({ event: "settled", native_id, prompt: active_prompt.message });
    active_prompt = undefined;
}

function request(method, fields)
{
    dialog = { id: `native-dialog-${++sequence}`, method };
    output({ type: "extension_ui_request", ...dialog, ...fields });
}

const argv = process.argv.slice(2);
const extension_index = argv.indexOf("--extension");
const extension = extension_index < 0 ? undefined : argv[extension_index + 1];
record({ event: "started", native_id, pid: process.pid, argv, cwd: process.cwd(),
    ...(extension ? { extension, extension_sha256: createHash("sha256").update(readFileSync(extension)).digest("hex") } : {}) });
process.on("SIGTERM", () => { record({ event: "shutdown", native_id, signal: "SIGTERM" }); process.exit(0); });
process.on("SIGINT", () => { record({ event: "shutdown", native_id, signal: "SIGINT" }); process.exit(0); });
output({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2],
    maxFrameBytes: 1024 * 1024, maxReassembledBytes: 64 * 1024 * 1024 });
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const frame = JSON.parse(line);
    record({ event: "received", ...frame });
    if (frame.type === "negotiate_protocol" || frame.type === "set_ask_dialog") {
        reply(frame, { protocolVersion: 2 });
    }
    else
    if (frame.type === "get_state") {
        reply(frame, { sessionId: native_id, sessionName: "Explicit OMP RPC UI", isSettled: !busy, isStreaming: busy });
    }
    else
    if (frame.type === "get_messages") reply(frame, { messages });
    else
    if (frame.type === "prompt") {
        if (frame.message === "reject through explicit RPC UI") {
            output({ type: "response", id: frame.id, command: "prompt", success: false,
                error: "The ordinary native fixture refused this prompt." });
            continue;
        }
        active_prompt = frame;
        busy = true;
        reply(frame, { agentInvoked: true });
        output({ type: "agent_start" });
        message({ role: "user", content: [{ type: "text", text: frame.message }, ...(frame.images || [])] });
        const assistant = { role: "assistant", content: [{ type: "thinking", thinking: "Native RPC reasoning" },
            { type: "text", text: "RPC stream started" }], stopReason: "stop" };
        output({ type: "message_start", message: assistant });
        assistant.content[1].text += " and completed.\n\n| Mode | Owner |\n|---|---|\n| RPC UI | Native process |";
        output({ type: "message_update", message: assistant });
        if (configuration) {
            assistant.content[1].text = configuration.expected.assistant_text;
            output({ type: "message_update", message: assistant });
            streamed = assistant;
        }
        else {
            output({ type: "message_end", message: assistant });
            messages.push(assistant);
        }
        if (frame.message.includes("confirm") || frame.message === configuration?.expected?.prompt) request("confirm", { title: "Native confirmation", message: "Continue the RPC UI fixture?" });
        else if (frame.message.includes("select")) request("select", { title: "Native selection", options: ["First", "Second"],
            optionDetails: [{ description: "First native option" }, { description: "Second native option" }] });
        else if (frame.message.includes("input")) request("input", { title: "Native text", placeholder: "Type a native answer" });
        else finish("Native RPC UI prompt completed.");
    }
    else
    if (frame.type === "extension_ui_response") {
        if (!dialog || frame.id !== dialog.id) throw new Error("Fixture received an unrelated native reply");
        const answered = dialog;
        dialog = undefined;
            if (frame.cancelled) {
            record({ event: "cancelled", method: answered.method, response: frame });
            finish("Native RPC UI dialog cancelled.");
        }
        else
        if (answered.method === "confirm") {
            if (typeof frame.confirmed !== "boolean") throw new Error("Native confirm needs a boolean");
            record({ event: "confirmation", confirmed: frame.confirmed });
            if (frame.confirmed) request("select", { title: "Native selection", options: ["First", "Second"],
                optionDetails: [{ description: "First native option" }, { description: "Second native option" }] });
            else finish("Native RPC UI confirmation declined.");
        }
        else
        if (answered.method === "select") {
            if (typeof frame.value !== "string") throw new Error("Native select needs a string");
            record({ event: "selection", value: frame.value });
            request("input", { title: "Native text", placeholder: "Type a native answer" });
        }
        else
        if (answered.method === "input") {
            if (typeof frame.value !== "string") throw new Error("Native input needs a string");
            record({ event: "input", value: frame.value });
            request("editor", { title: "Native editor", prefill: "Native prefill" });
        }
        else
        if (answered.method === "editor") {
            if (typeof frame.value !== "string") throw new Error("Native editor needs a string");
            record({ event: "editor", value: frame.value });
            request("ask", { questions: [{ id: "database", question: "Which database?", header: "Database",
                options: [{ label: "SQLite" }, { label: "Postgres" }] }, { id: "features", question: "Which features?",
                header: "Features", multi: true, options: [{ label: "Streaming" }, { label: "Forms" }] }] });
        }
        else
        if (answered.method === "ask") {
            if (!Array.isArray(frame.answers)) throw new Error("Native ask needs ordered answers");
            record({ event: "ask", answers: frame.answers });
            request("form", { html: '<form><label>Native HTML question<input name="answer" required></label></form>' });
        }
        else throw new Error("Unsupported native HTML form must be cancelled without data");
    }
    else {
        output({ type: "response", id: frame.id, command: frame.type, success: false,
            error: "The ordinary RPC fixture does not implement this command." });
    }
}
record({ event: "stdin_closed", native_id });
