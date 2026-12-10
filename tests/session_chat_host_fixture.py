#!/usr/bin/env python3
"""OMP explicit RPC-ui native API fixture for the actual Logonomic host.

This launches the packaged RPC owner around a documented-protocol peer. It is
not the stock OMP runtime and does not make an original-TUI continuity claim.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import sys


def main():
    support_index = sys.argv.index("--support-directory")
    sys.path.insert(0, sys.argv[support_index + 1])
    from provider_chat_peer import Native_owner, assistant_text, parse_arguments, read_records, run_peer, selected_node

    options = parse_arguments("omp")
    node = selected_node()
    directory = options.directory
    binary = directory / "bin"
    workspace = directory / "workspace"
    profile = directory / "profile"
    for path in (binary, workspace, profile):
        path.mkdir(mode=0o700)
    (binary / "node").symlink_to(node)
    (binary / "package.json").write_text('{"type":"module"}\n')
    entry = binary / "omp"
    peer = Path(__file__).with_name("omp_rpc_ui_peer.mjs")
    configuration = directory / "fixture.json"
    entry.write_text("#!/usr/bin/env node\nprocess.env.OMP_RPC_UI_FIXTURE_CONFIG = " +
                     json.dumps(str(configuration)) + ";\n" + peer.read_text())
    entry.chmod(0o755)
    expected = {"prompt": "LOGONOMIC_PROVIDER_CHAT_INPUT_" + options.fixture_id,
                "assistant_text": assistant_text(options.fixture_id),
                "native_session_id": "omp-rpc-ui-fixture",
                "interactions": [{"kind": "approval", "title": "Native confirmation", "decision_id": "no", "disposition": "uncertain"}]}
    log = directory / "native-events.jsonl"
    configuration = directory / "fixture.json"
    configuration.write_text(json.dumps({"log": str(log), "expected": expected}) + "\n")
    owner = Native_owner(options, node, "native_chat.mjs", ["native_chat.mjs", "session_chat_native_endpoint.mjs"])
    ready = {"scenario": "explicit_native_chat", "lifecycle": options.lifecycle,
             "launcher": {"script_body": '"' + str(entry) + '" --mode rpc-ui', "runner_key": "direct",
                          "environment": {"PATH": str(binary) + os.pathsep + os.environ.get("PATH", ""),
                                          "PI_CODING_AGENT_DIR": str(profile)}},
             "working_directory": str(workspace), "expected": expected}

    def rows():
        return read_records(log)

    def launch(records):
        started = [row for row in records if row.get("event") == "started"]
        if len(started) != 1:
            raise AssertionError("The explicit RPC fixture must keep exactly one native process")
        original = started[0]
        asset = options.package_directory / "assets/logonomic.ts"
        if (original["native_id"] != expected["native_session_id"] or original["cwd"] != str(workspace) or
                original["argv"] != ["--mode", "rpc-ui", "--extension", original.get("extension")] or
                original.get("extension_sha256") != hashlib.sha256(asset.read_bytes()).hexdigest()):
            raise AssertionError("The RPC launch changed native mode, arguments, working directory or managed extension")
        return original

    def assert_scenario(request):
        records = rows()
        original = launch(records)
        stage = request.get("stage")
        if stage == "opened":
            return {"launch": original, "owner": owner.capture(original["pid"])}
        if stage == "native_loss":
            return owner.lose_native()
        if stage == "retired":
            # Retirement is visible before asynchronous endpoint/process cleanup.
            # launch() proves no replacement; finish() verifies cleanup after quit.
            return {"launch": original}
        if stage not in ("reopened", "complete"):
            raise ValueError("Unknown explicit RPC fixture stage")
        prompts = [row for row in records if row.get("event") == "received" and row.get("type") == "prompt"]
        if len(prompts) != 1 or prompts[0].get("message") != expected["prompt"] or prompts[0].get("images"):
            raise AssertionError("The rich prompt did not reach the one native RPC owner exactly once")
        confirmed = [row for row in records if row.get("event") == "confirmation"]
        if stage == "reopened" and confirmed:
            raise AssertionError("Closing a view answered the pending native confirmation")
        if stage == "complete" and confirmed != [{"event": "confirmation", "confirmed": False}]:
            raise AssertionError("The native confirmation did not receive exactly the explicit No choice")
        return {"launch": original, "prompts": prompts, "confirmations": confirmed, "owner": owner.assert_live()}

    def finish(_request):
        records = rows()
        original = launch(records)
        stopped = owner.assert_stopped()
        shutdown = [row for row in records if row.get("event") in ("shutdown", "stdin_closed")]
        if not shutdown:
            raise AssertionError("The selected native RPC fixture did not observe shutdown")
        return {"launch": original, "shutdown": shutdown, **stopped}

    return run_peer("omp", options, ready, assert_scenario, finish, owner.cleanup)


if __name__ == "__main__":
    raise SystemExit(main())
