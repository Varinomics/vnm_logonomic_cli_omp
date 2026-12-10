#include "omp_chat.h"

#include <logonomic_cli_addon/ids.h>
#include <logonomic_cli_addon/launcher_utilities.h>
#include <logonomic_cli_addon/package_source.h>
#include <logonomic_cli_addon/session_chat_native_bridge.h>

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace omp {
namespace addon = logonomic::cli_addon;

void prepare_chat(const addon::Prepare_request& request, addon::Launch_patch& patch)
{
    for (const auto* asset : {"assets/native_chat.mjs",
            "assets/session_chat_native_endpoint.mjs"})
    {
        if (std::find(request.declared_assets.begin(), request.declared_assets.end(), asset) ==
            request.declared_assets.end())
        {
            patch.session_chat = addon::Session_chat_preparation{
                false, addon::Json_value::object(), "omp_chat_assets_unavailable"};
            return;
        }
    }
    const auto* scratch = std::getenv("LOGONOMIC_ADDON_SCRATCH_DIR");
    if (!scratch || !addon::path_from_utf8(scratch).is_absolute()) {
        patch.session_chat = addon::Session_chat_preparation{
            false, addon::Json_value::object(), "omp_chat_scratch_unavailable"};
        return;
    }
    const auto environment = addon::environment_pairs(request.launch_environment->effective_environment);
    const auto node = addon::resolve_program("node", environment, request.working_directory);
    if (!node || !addon::native_image(*node)) {
        patch.session_chat = addon::Session_chat_preparation{
            false, addon::Json_value::object(), "omp_chat_native_node_unavailable"};
        return;
    }
    const auto registration = addon::path_from_utf8(scratch) / ("omp-chat-" + addon::random_nonce_hex() + ".json");
    auto binding = addon::Json_value::object();
    binding.set("registration_file", addon::Json_value(addon::path_to_utf8(registration)));
    std::vector<std::string> command{
        addon::path_to_utf8(*node), "{{asset:assets/native_chat.mjs}}", addon::path_to_utf8(registration), "--"};
    command.insert(command.end(), patch.argv->begin(), patch.argv->end());
    auto original = std::move(patch.argv);
    patch.argv = std::move(command);
    patch.session_chat = addon::Session_chat_preparation{true, std::move(binding), {}};
    if (!addon::validate_launch_patch(patch, request.declared_assets, request.declared_assets, nullptr)) {
        patch.argv = std::move(original);
        patch.session_chat = addon::Session_chat_preparation{
            false, addon::Json_value::object(), "omp_chat_launch_unavailable"};
    }
}

void handle_chat(addon::Invocation_context& context)
{
    static addon::Session_chat_native_bridge bridge([](
        const addon::Session_chat_target& target,
        addon::Invocation_context& invocation) -> std::optional<std::filesystem::path>
    {
        const auto* file = target.binding.find("registration_file");
        if (invocation.cancel_requested() || !target.binding.is_object() || target.binding.as_object().size() != 1 ||
            !file || !file->is_string() || file->as_string().find('\0') != std::string::npos)
        {
            return std::nullopt;
        }
        const auto path = addon::path_from_utf8(file->as_string());
        return path.is_absolute() ? std::optional(path) : std::nullopt;
    });
    bridge.handle(context);
}

} // namespace omp
