#include "omp_provider.h"
#include "omp_chat.h"
#include "omp_profiles.h"
#include "omp_conversation.h"
#include "omp_launcher_approval.h"
#include "omp_lifecycle.h"
#include "omp_rpc.h"
#include "omp_wake.h"
#include "omp_usage.h"

#include <logonomic_cli_addon/adapter_runtime.h>
#include <logonomic_cli_addon/profile_storage.h>

#include <exception>
#include <utility>

namespace {
namespace addon = logonomic::cli_addon;

void invoke(addon::Invocation_context& context)
{
    try {
        if (context.cancel_requested()) {
            context.fail(addon::Result_status::CANCELLED, "cancelled");
            return;
        }
        const auto& capability = context.request().capability.capability_id;
        if (capability == "accounts") {
            omp::handle_accounts(context);
        }
        else
        if (capability == "usage-scan") {
            omp::handle_usage(context);
        }
        else
        if (capability == "launcher-discovery") {
            omp::handle_discovery(context);
        }
        else
        if (capability == "launch-preparation") {
            omp::handle_launch_preparation(context);
        }
        else
        if (capability == "session-chat") {
            omp::handle_chat(context);
        }
        else
        if (capability == "session-wake") {
            omp::handle_session_wake(context);
        }
        else
        if (capability == "profile-storage") {
            addon::acknowledge_profile_storage(context);
        }
        else
        if (capability == "launcher-approval") {
            addon::handle_launcher_approval(context, omp::launcher_approval_rules());
        }
        else
        if (capability == "conversation-export") {
            addon::handle_conversation_export(context, omp::export_conversation);
        }
        else
        if (capability == "structured-session") {
            omp::handle_structured_session(context);
        }
        else
        if (capability == "delegated-session") {
            omp::handle_delegated_session(context);
        }
        else
        if (capability == "helper-ingress" || capability == "attention-kind") {
            omp::handle_lifecycle(context);
        }
        else {
            context.reject_unknown_operation();
        }
    }
    catch (const std::exception&) {
        context.fail(addon::Result_status::FAILED, "omp_operation_failed");
    }
}

} // namespace

int main()
{
    addon::Adapter_runtime_options options;
    options.adapter_name    = "omp-addon";
    options.adapter_version = LOGONOMIC_CLI_ADDON_ADAPTER_VERSION;
    options.capabilities = {
        {"presentation", 1}, {"launcher-discovery", 1}, {"launch-preparation", 3}, {"launcher-approval", 1},
        {"structured-session", 3}, {"delegated-session", 3}, {"delegated-model-selection", 1},
        {"structured-failure-diagnostics", 1},
        {"structured-model-observation", 1},
        {"managed-assets", 1}, {"lifecycle-events", 2}, {"helper-ingress", 2}, {"attention-kind", 1},
        {"model-context-delivery", 2}, {"coordination-delivery", 1},
        {"context-state", 2}, {"execution-context", 1}, {"model-state", 1}, {"child-state", 1}, {"model-catalog", 1},
        {"cooperative-description", 1},
        {"conversation-export", 1},
        {"profile-storage", 1}, {"session-wake", 1},
        {"accounts", 2},
        {"usage-scan", 3}, {"usage-cross-source-event", 1},
        {"interactive-initial-prompt", 1},
        {"session-chat", 2},
    };
    addon::Adapter_runtime runtime(std::move(options));
    runtime.set_invoke_handler(invoke);
    return runtime.run();
}
