#pragma once

#include <logonomic_cli_addon/adapter_runtime.h>
#include <logonomic_cli_addon/launch_preparation.h>

namespace omp {

/// Adapts the explicitly chosen native RPC UI process, leaving the ordinary TUI alone.
void prepare_chat(
    const logonomic::cli_addon::Prepare_request& request,
    logonomic::cli_addon::Launch_patch& patch);

void handle_chat(logonomic::cli_addon::Invocation_context& context);

} // namespace omp
