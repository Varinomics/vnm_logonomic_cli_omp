#pragma once

#include <logonomic_cli_addon/adapter_runtime.h>
#include <logonomic_cli_addon/launch_preparation.h>

#include <string>
#include <vector>

namespace omp {

void prepare_chat(logonomic::cli_addon::Launch_patch& patch, const std::vector<std::string>& declared_assets);
void handle_chat(logonomic::cli_addon::Invocation_context& context);

} // namespace omp
