import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

// Package adapter/host protocol against the ordinary native API peer by default.
// With a fifth argument, the same test instead launches that installed stock
// OMP executable with an isolated local model and a real native extension.
const [package_directory, support_file, driver, platform, native_executable, evidence_directory] = process.argv.slice(2);
const { nonce, package_host, chat_target, chat_view, native_call, connect_native } = await import(pathToFileURL(resolve(support_file)).href);
const { run_native_chat, Rpc_frames } = await import(pathToFileURL(join(resolve(package_directory), "assets/native_chat.mjs")).href);
// Positive protocol-v2 framing, including UTF-8 bytes split across physical chunks.
const large = { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "λ".repeat(6000) }] } };
const logical = Buffer.from(JSON.stringify(large));
const decoded = [];
const framed = new Rpc_frames(frame => decoded.push(frame));
const segment = 4096;
for (let index = 0; index < Math.ceil(logical.length / segment); ++index) {
    const bytes = Buffer.from(JSON.stringify({ type: "rpc_chunk", chunkId: "ordinary-large-message", index,
        count: Math.ceil(logical.length / segment), byteLength: logical.length,
        data: logical.subarray(index * segment, (index + 1) * segment).toString("base64") }) + "\n");
    framed.write(bytes.subarray(0, 100));
    framed.write(bytes.subarray(100));
}
framed.finish();
assert.deepEqual(decoded, [large]);
const directory = evidence_directory ? resolve(evidence_directory) : await mkdtemp(join(tmpdir(), "omp-rpc-chat-"));
await mkdir(directory, { recursive: true });
const registration_file = join(directory, "native.json");
const endpoint_only = driver === "--native-endpoint";
assert.ok(!endpoint_only || native_executable, "The package contract always requires its actual C++ host driver");

// Stock runtime-only execution can use the SDK's real private-endpoint client
// after package export. This does not claim C++ adapter or desktop coverage;
// the normal package gate above remains the owner of the actual adapter proof.
function endpoint_host()
{
    const views = new Map();
    const authority = { provider_session_id: "", transition_nonce: "a".repeat(32) };
    return {
        async invoke(_capability, _version, operation, payload) {
            if (operation === "open") {
                const stream_id = payload.subscription_id;
                const connection = await connect_native(registration_file, "chat-open", { stream_id,
                    conversation_id: payload.conversation_id }, authority);
                const reply = await connection.next();
                assert.equal(reply.result?.available, true);
                views.set(stream_id, connection);
                return reply.result;
            }
            if (operation === "observe") {
                const frame = await views.get(payload.stream_id).next();
                assert.ok(!frame.unavailable, JSON.stringify(frame));
                return { ...frame.state, cursor: String(frame.sequence), more: false,
                    changes: [...frame.reset ? [{ kind: "reset" }] : [], ...frame.changes] };
            }
            if (operation === "close") {
                views.get(payload.stream_id)?.socket.destroy();
                views.delete(payload.stream_id);
                return {};
            }
            const method = { list: "chat-list", submit: "chat-submit", respond: "chat-respond",
                read_resource: "chat-resource" }[operation];
            assert.ok(method, operation);
            return (await native_call(registration_file, method, payload, authority)).result;
        },
        async close() { for (const view of views.values()) view.socket.destroy(); views.clear(); },
        kill() { for (const view of views.values()) view.socket.destroy(); views.clear(); },
    };
}

const journal = join(directory, "native-effects.jsonl");
const events = new EventEmitter();
const frames = [];
const input = new PassThrough();
const output = new PassThrough();
let stderr = "";
const error_output = new Writable({ write(bytes, _encoding, done) { stderr += bytes.toString(); done(); } });
const console_decoder = new Rpc_frames(frame => { frames.push(frame); events.emit("frame"); });
output.on("data", bytes => console_decoder.write(bytes));
const wait_frame = async predicate => {
    const deadline = AbortSignal.timeout(30000);
    while (!frames.some(predicate)) await once(events, "frame", { signal: deadline });
};
let host;
let runtime;
let server;
const model_requests = [];

try {
    let command = process.execPath;
    let args = [fileURLToPath(new URL("./omp_rpc_ui_peer.mjs", import.meta.url)), "--mode", "rpc-ui"];
    let environment = { ...process.env, OMP_RPC_UI_FIXTURE_LOG: journal };
    if (native_executable) {
        const home = join(directory, "home");
        const agent = join(directory, "agent");
        await mkdir(home, { recursive: true });
        await mkdir(agent, { recursive: true });
        server = createServer(async (request, response) => {
            try {
                const parts = [];
                for await (const part of request) parts.push(part);
                const body = JSON.parse(Buffer.concat(parts));
                assert.equal(request.url, "/v1/chat/completions");
                model_requests.push(body);
                response.writeHead(200, { "Content-Type": "text/event-stream" });
                if (!body.messages.some(message => message.role === "tool")) {
                    assert.ok(body.tools.some(tool => tool.function?.name === "rpc_ui_fixture"));
                    response.end(`data: ${JSON.stringify({ id: "local-completion", object: "chat.completion.chunk",
                        created: 1, model: "model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{
                            index: 0, id: "native-ui-tool", type: "function", function: { name: "rpc_ui_fixture", arguments: "{}" },
                        }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "local-completion",
                        object: "chat.completion.chunk", created: 1, model: "model", choices: [{ index: 0,
                            delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
                    return;
                }
                for (const [index, text] of ["Native RPC ", "UI prompt completed."].entries()) {
                    response.write(`data: ${JSON.stringify({ id: "local-completion", object: "chat.completion.chunk",
                        created: 1, model: "model", choices: [{ index: 0, delta: { ...index === 0 ? { role: "assistant" } : {}, content: text },
                            finish_reason: null }] })}\n\n`);
                }
                response.end(`data: ${JSON.stringify({ id: "local-completion", object: "chat.completion.chunk", created: 1,
                    model: "model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                    usage: { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 } })}\n\ndata: [DONE]\n\n`);
            }
            catch (error) { response.writeHead(500); response.end(String(error)); }
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        await writeFile(join(agent, "models.yml"), JSON.stringify({ providers: { "logonomic-fixture": {
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`, auth: "none", api: "openai-completions",
            models: [{ id: "model", name: "Local RPC fixture", reasoning: false, input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 1024 }],
        } } }));
        await writeFile(join(agent, "config.yml"), JSON.stringify({ enabledProviders: ["logonomic-fixture"],
            telemetry: { otlpExportEnabled: false }, marketplace: { autoUpdate: "off" },
            power: { sleepPrevention: "off" }, startup: { setupWizard: false, checkUpdate: false, quiet: true } }));
        const extension = join(directory, "native-ui-contract.ts");
        await writeFile(extension, `import { appendFileSync } from "node:fs";
export default function(pi) {
    const save = value => appendFileSync(${JSON.stringify(journal)}, JSON.stringify(value) + "\\n");
    pi.on("session_start", (_event, ctx) => save({event:"started", native_id:ctx.sessionManager.getSessionId(), pid:process.pid}));
    pi.registerTool({ name:"rpc_ui_fixture", label:"Native RPC UI fixture", description:"Run the isolated native UI contract.",
        approval:"read", loadMode:"essential", parameters:pi.zod.object({}).strict(),
        async execute(_id, _args, _signal, _update, ctx) {
        const confirmed = await ctx.ui.confirm("Native confirmation", "Continue the RPC UI fixture?");
        save({event:"confirmation", confirmed});
        if (!confirmed) throw new Error("Native confirmation declined");
        const selection = await ctx.ui.select("Native selection", ["First", "Second"]);
        save({event:"selection", value:selection});
        const input = await ctx.ui.input("Native text", "Type a native answer");
        save({event:"input", value:input});
        const editor = await ctx.ui.editor("Native editor", "Native prefill");
        save({event:"editor", value:editor});
        const ask = await ctx.ui.askDialog([{id:"database", question:"Which database?", header:"Database", options:[{label:"SQLite"},{label:"Postgres"}]},
            {id:"features", question:"Which features?", header:"Features", multi:true, options:[{label:"Streaming"},{label:"Forms"}]}]);
        save({event:"ask", answers:ask?.results.map(({id, selectedOptions, customInput}) => ({id, selectedOptions, ...(customInput ? {customInput} : {})}))});
        const form = await ctx.ui.formDialog('<form><label>Native HTML question<input name="answer" required></label></form>');
        save({event:"html_cancelled", cancelled:form === undefined});
        if (form !== undefined) throw new Error("Unsupported HTML form was answered");
        return {content:[{type:"text",text:"Native typed UI completed; HTML form cancelled."}],details:{}};
    } });
}
`);
        const baseline = ["PATH", "PATHEXT", "SystemRoot", "TEMP", "TMP"];
        environment = Object.fromEntries(baseline.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
        Object.assign(environment, { HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agent,
            PI_NATIVES_DIR: join(directory, "natives"), PI_NO_TITLE: "1", PI_NO_PTY: "1", LANG: "C.UTF-8" });
        command = resolve(native_executable);
        args = ["--mode", "rpc-ui", "--no-session", "--model", "logonomic-fixture/model", "--tools", "rpc_ui_fixture",
            "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--extension", extension];
    }
    runtime = await run_native_chat({ command, args, registration_file, input, output, error_output,
        environment, working_directory: directory });
    await wait_frame(frame => frame.type === "ready");
    host = endpoint_only ? endpoint_host() : await package_host(driver, package_directory, platform);
    const target = chat_target(registration_file, platform, directory, [command, "--mode", "rpc-ui"]);
    target.session.provider_session_id = "";
    const candidates = await host.invoke("session-chat", 2, "list", { ...target, cursor: "", limit: 32 });
    assert.equal(candidates.available, true, stderr);
    const selected = candidates.candidates[0].id;
    const stream_id = nonce();
    assert.equal((await host.invoke("session-chat", 2, "open", { ...target,
        subscription_id: stream_id, conversation_id: selected })).available, true);
    const view = chat_view(host, stream_id);
    let batch;
    do { batch = await view.observe(); } while (!batch.input_available);
    assert.equal(batch.history_complete, true);
    if (!native_executable) assert.ok([...view.records.values()].some(record => record.text === "Native RPC UI history"));
    if (!native_executable) {
        const refusal = { stream_id, operation_id: nonce(), inputs: [{ kind: "text", text: "reject through explicit RPC UI" }] };
        const refused = await host.invoke("session-chat", 2, "submit", refusal);
        assert.deepEqual(refused, { disposition: "rejected", reason: "omp_native_prompt_rejected" });
        assert.deepEqual(await host.invoke("session-chat", 2, "submit", refusal), refused);
        do { batch = await view.observe(); } while (!batch.input_available);
    }
    const inputs = [{ kind: "text", text: "confirm through explicit RPC UI" }];
    const image_bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64");
    if (!native_executable) {
        const image_record = [...view.records.values()].find(record => record.kind === "image");
        const resource = await host.invoke("session-chat", 2, "read_resource", { stream_id,
            resource_id: image_record.resource.id, version: image_record.resource.version, offset: 0, max_bytes: 32768 });
        assert.deepEqual(Buffer.from(resource.bytes_base64, "base64"), image_bytes);
        const image_path = join(directory, "selected.png");
        await writeFile(image_path, image_bytes);
        inputs.push({ kind: "image", path: image_path, mime_type: "image/png" });
    }
    const submission = { stream_id, operation_id: nonce(), inputs };
    const admitted = await host.invoke("session-chat", 2, "submit", submission);
    assert.equal(admitted.disposition, "accepted", JSON.stringify(admitted) + stderr);
    assert.ok(admitted.receipt, "Only the native prompt admission response supplies the receipt");
    assert.deepEqual(admitted.data, {}, "An admitted prompt carries the SDK's required structured result");
    assert.deepEqual(await host.invoke("session-chat", 2, "submit", submission), admitted);
    let confirmation;
    while (!(confirmation = [...view.requests.values()].find(request => request.kind === "approval"))) await view.observe();
    const response = { stream_id, operation_id: nonce(), request_id: confirmation.id, revision: confirmation.revision,
        kind: "answer", response: { decision: true } };
    const answered = await host.invoke("session-chat", 2, "respond", response);
    assert.equal(answered.disposition, "uncertain", "Native UI has no acknowledgement; subsequent events prove effect");
    assert.deepEqual(await host.invoke("session-chat", 2, "respond", response), answered);
    const answers = [
        { title: "Native selection", response: { answers: { selection: "Second" } } },
        { title: "Native text", response: { value: "Native typed answer" } },
        { title: "Native editor", response: { value: "Native multiline\nanswer" } },
        { title: "", response: { value: { database: { selectedOptions: [], customInput: "DuckDB" },
            features: { selectedOptions: ["Streaming", "Forms"] } } } },
    ];
    for (const expected of answers) {
        let pending;
        while (!(pending = [...view.requests.values()].find(request => request.title === expected.title && request.response_available))) {
            await view.observe();
        }
        const request = { stream_id, operation_id: nonce(), request_id: pending.id, revision: pending.revision,
            kind: "answer", response: expected.response };
        const reply = await host.invoke("session-chat", 2, "respond", request);
        assert.equal(reply.disposition, "uncertain");
        assert.deepEqual(await host.invoke("session-chat", 2, "respond", request), reply);
    }
    do { batch = await view.observe(); } while (!batch.input_available);
    assert.ok([...view.records.values()].some(record => record.role === "assistant" && record.state === "completed" &&
        /Native RPC UI (dialog cancelled|prompt completed)/.test(record.text)), stderr);
    assert.ok([...view.records.values()].some(record => record.data?.reason === "omp_native_html_form_unsupported"),
        "The unsupported whole HTML question is explicitly reported instead of reinterpreted");
    const effects = (await readFile(journal, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(effects.filter(event => event.event === "confirmation").length, 1);
    for (const [event, value] of [["selection", "Second"], ["input", "Native typed answer"], ["editor", "Native multiline\nanswer"]]) {
        assert.deepEqual(effects.filter(row => row.event === event).map(row => row.value), [value]);
    }
    assert.deepEqual(effects.find(event => event.event === "ask").answers,
        [{ id: "database", selectedOptions: [], customInput: "DuckDB" },
            { id: "features", selectedOptions: ["Streaming", "Forms"] }]);
    if (native_executable) {
        assert.deepEqual(effects.filter(event => event.event === "html_cancelled").map(event => event.cancelled), [true]);
        assert.equal(model_requests.length, 2);
        assert.ok(JSON.stringify(model_requests[0].messages).includes(submission.inputs[0].text));
    }
    else {
        const cancelled = effects.filter(event => event.event === "cancelled");
        assert.equal(cancelled.length, 1);
        assert.equal(cancelled[0].method, "form");
        assert.equal(cancelled[0].response.cancelled, true);
        assert.equal(cancelled[0].response.timedOut, undefined, "Native cancellation cannot submit defaults");
        assert.equal(cancelled[0].response.data, undefined);
        const prompts = effects.filter(event => event.event === "received" && event.type === "prompt");
        assert.deepEqual(prompts.map(event => event.message), ["reject through explicit RPC UI", submission.inputs[0].text],
            "Each explicit native admission outcome is replayed without another prompt dispatch");
        assert.deepEqual(prompts[1].images,
            [{ type: "image", mimeType: "image/png", data: image_bytes.toString("base64") }]);
        assert.ok([...view.records.values()].some(record => record.kind === "reasoning"));
    }
    await host.invoke("session-chat", 2, "close", { stream_id });
    const second = nonce();
    assert.equal((await host.invoke("session-chat", 2, "open", { ...target,
        subscription_id: second, conversation_id: selected })).available, true);
    assert.equal((await chat_view(host, second).observe()).history_complete, true,
        "Closing the rich view leaves the explicitly chosen native process and conversation alive");
    await host.invoke("session-chat", 2, "close", { stream_id: second });
    input.end();
    const exit = await runtime.finished;
    assert.equal(exit.code, 0, stderr);
    if (endpoint_only) await assert.rejects(readFile(registration_file), error => error.code === "ENOENT");
    else assert.equal((await host.invoke("session-chat", 2, "list", { ...target, cursor: "", limit: 32 })).available, false);
    await host.close();
    host = undefined;
    if (evidence_directory) {
        await writeFile(join(directory, "native-frames.json"), JSON.stringify(frames, null, 2));
        await writeFile(join(directory, "model-requests.json"), JSON.stringify(model_requests, null, 2));
        await writeFile(join(directory, "native-stderr.txt"), stderr);
        await writeFile(join(directory, "result.json"), JSON.stringify({ passed: true,
            mode: native_executable ? "stock-omp-rpc-ui" : "documented-native-api-peer",
            host_contract: endpoint_only ? "sdk-native-endpoint-only" : "actual-packaged-cpp-adapter", launcher: [command, ...args],
            prompt_admission: admitted.disposition, ui_submission: answered.disposition, whole_html_form: "cancelled_without_answer",
            same_process_close_reopen: true, process_exit: exit }, null, 2));
    }
    console.log(`PASS OMP explicit RPC-ui ${native_executable ? "stock native runtime" : "packaged API contract"}`);
}
catch (error) {
    if (evidence_directory) {
        await writeFile(join(directory, "native-frames.json"), JSON.stringify(frames, null, 2));
        await writeFile(join(directory, "model-requests.json"), JSON.stringify(model_requests, null, 2));
        await writeFile(join(directory, "native-stderr.txt"), stderr);
        await writeFile(join(directory, "result.json"), JSON.stringify({ passed: false, error: String(error) }, null, 2));
    }
    throw new Error(`${error.message}\n${stderr}`, { cause: error });
}
finally {
    host?.kill();
    if (runtime && runtime.native.exitCode === null) { runtime.terminate(); await runtime.finished; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (!evidence_directory) await rm(directory, { recursive: true, force: true });
}
