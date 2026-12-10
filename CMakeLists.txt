cmake_minimum_required(VERSION 3.25)
cmake_policy(SET CMP0141 NEW)
set(CMAKE_MSVC_DEBUG_INFORMATION_FORMAT "$<$<CONFIG:Debug,RelWithDebInfo>:Embedded>")

if(NOT LOGONOMIC_CLI_ADDON_EMBEDDED)
    set(CMAKE_FASTBUILD_CAPTURE_SYSTEM_ENV OFF CACHE BOOL "Do not capture the configure environment" FORCE)
    list(APPEND CMAKE_TRY_COMPILE_PLATFORM_VARIABLES CMAKE_FASTBUILD_CAPTURE_SYSTEM_ENV)
endif()
if(POLICY CMP0168)
    cmake_policy(SET CMP0168 NEW)
elseif(CMAKE_GENERATOR STREQUAL "FASTBuild")
    message(FATAL_ERROR "FASTBuild package builds require direct FetchContent population (CMP0168).")
endif()

project(logonomic_cli_omp VERSION 1.0.0 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(LOGONOMIC_CLI_ADDON_EMBEDDED)
    if(NOT TARGET logonomic_cli_addon_sdk::sdk)
        message(FATAL_ERROR "The embedding build must add the Logonomic CLI add-on SDK before this package.")
    endif()
else()
    set(LOGONOMIC_CLI_ADDON_SDK_SOURCE "" CACHE PATH "Local Logonomic CLI add-on SDK source override")
    set(LOGONOMIC_CLI_ADDON_SDK_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    if(LOGONOMIC_CLI_ADDON_SDK_SOURCE)
        add_subdirectory("${LOGONOMIC_CLI_ADDON_SDK_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/sdk")
    else()
        include(FetchContent)
        FetchContent_Declare(logonomic_sdk_source
            GIT_REPOSITORY https://github.com/Varinomics/vnm_logonomic_cli_addon.git
            GIT_TAG master
            GIT_SHALLOW TRUE
            SOURCE_SUBDIR sdk/logonomic_cli_addon_sdk)
        FetchContent_MakeAvailable(logonomic_sdk_source)
    endif()
endif()

function(omp_target target)
    target_link_libraries(${target} PRIVATE logonomic_cli_addon_sdk::sdk)
    logonomic_cli_addon_sdk_configure_target(${target})
endfunction()

add_library(omp_provider STATIC src/omp_chat.cpp src/omp_provider.cpp src/omp_rpc.cpp src/omp_lifecycle.cpp src/omp_telemetry.cpp src/omp_model_catalog.cpp src/omp_launcher_approval.cpp src/omp_conversation.cpp src/omp_wake.cpp src/omp_profiles.cpp src/omp_usage.cpp)
target_include_directories(omp_provider PUBLIC src)
target_link_libraries(omp_provider PUBLIC logonomic_cli_addon_sdk::sdk)
if(WIN32)
    target_link_libraries(omp_provider PRIVATE ws2_32)
endif()
omp_target(omp_provider)

add_executable(omp_adapter src/adapter.cpp)
target_compile_definitions(omp_adapter PRIVATE LOGONOMIC_CLI_ADDON_ADAPTER_VERSION="${PROJECT_VERSION}")
target_link_libraries(omp_adapter PRIVATE omp_provider)
omp_target(omp_adapter)

logonomic_cli_addon_add_launch_bridge(omp_launch_bridge)
omp_target(omp_launch_bridge)
add_executable(omp_review_bridge src/omp_review_bridge.cpp)
if(MINGW)
    target_link_options(omp_review_bridge PRIVATE -municode)
endif()
omp_target(omp_review_bridge)
add_executable(omp_helper src/omp_helper.cpp)
omp_target(omp_helper)

logonomic_cli_addon_package_platform(OMP_PLATFORM)
set(OMP_EXECUTABLE_SUFFIX "${CMAKE_EXECUTABLE_SUFFIX}")
configure_file(package/logonomic-cli-addon.json.in generated/logonomic-cli-addon.json @ONLY)
logonomic_cli_addon_add_package(omp_package logonomic.cli.omp OMP_PACKAGE_DIRECTORY
    PROJECT_LICENSE LICENSE
    SESSION_CHAT_ASSET assets/session_chat_native_endpoint.mjs
    ADAPTER omp_adapter HELPERS omp_launch_bridge omp_review_bridge omp_helper
    INDEX_ARGUMENTS --third-party assets/omp.svg notices/omp-mark.txt provenance/omp-mark.json)

if(LOGONOMIC_CLI_ADDON_EMBEDDED)
    return()
endif()

enable_testing()
add_executable(omp_provider_tests tests/omp_provider_tests.cpp)
target_link_libraries(omp_provider_tests PRIVATE omp_provider)
omp_target(omp_provider_tests)
add_test(NAME omp_provider_tests COMMAND omp_provider_tests)
add_executable(omp_profile_tests tests/omp_profile_tests.cpp)
target_link_libraries(omp_profile_tests PRIVATE omp_provider)
omp_target(omp_profile_tests)
add_test(NAME omp_profile_tests COMMAND omp_profile_tests)
add_executable(omp_usage_tests tests/omp_usage_tests.cpp)
target_link_libraries(omp_usage_tests PRIVATE omp_provider)
omp_target(omp_usage_tests)
add_test(NAME omp_usage_tests COMMAND omp_usage_tests)
add_executable(omp_rpc_tests tests/omp_rpc_tests.cpp)
target_link_libraries(omp_rpc_tests PRIVATE omp_provider)
omp_target(omp_rpc_tests)
add_test(NAME omp_rpc_tests COMMAND omp_rpc_tests)
add_executable(omp_conversation_tests tests/omp_conversation_tests.cpp)
target_link_libraries(omp_conversation_tests PRIVATE omp_provider)
omp_target(omp_conversation_tests)
add_test(NAME omp_conversation_tests COMMAND omp_conversation_tests)
add_executable(omp_lifecycle_tests tests/omp_lifecycle_tests.cpp)
target_link_libraries(omp_lifecycle_tests PRIVATE omp_provider)
omp_target(omp_lifecycle_tests)
add_test(NAME omp_lifecycle_tests COMMAND omp_lifecycle_tests)
add_executable(omp_catalog_tests tests/omp_catalog_tests.cpp)
target_link_libraries(omp_catalog_tests PRIVATE omp_provider)
omp_target(omp_catalog_tests)
add_test(NAME omp_catalog_tests COMMAND omp_catalog_tests)
add_executable(omp_wake_test_driver tests/omp_wake_test_driver.cpp)
target_link_libraries(omp_wake_test_driver PRIVATE omp_provider)
omp_target(omp_wake_test_driver)
add_executable(omp_native_host_driver tests/omp_native_host_driver.cpp)
omp_target(omp_native_host_driver)
find_program(OMP_NODE_EXECUTABLE node)
if(OMP_NODE_EXECUTABLE)
    get_target_property(OMP_CHAT_SDK_SOURCE logonomic_cli_addon_sdk SOURCE_DIR)
    add_executable(omp_chat_host_driver "${OMP_CHAT_SDK_SOURCE}/tests/support/native_chat_host.cpp")
    omp_target(omp_chat_host_driver)
    add_dependencies(omp_chat_host_driver omp_package)
    add_test(NAME omp_rpc_ui_chat_contract COMMAND "${OMP_NODE_EXECUTABLE}"
        "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_chat_tests.mjs" "${OMP_PACKAGE_DIRECTORY}"
        "${OMP_CHAT_SDK_SOURCE}/tests/support/native_chat_client.mjs" "$<TARGET_FILE:omp_chat_host_driver>" "${OMP_PLATFORM}")
    set_tests_properties(omp_rpc_ui_chat_contract PROPERTIES TIMEOUT 120 LABELS "cli-addon;native-chat-contract")
    set(OMP_TEST_EXECUTABLE "" CACHE FILEPATH "Optional installed OMP executable for isolated stock RPC UI acceptance")
    if(OMP_TEST_EXECUTABLE)
        add_test(NAME omp_rpc_ui_chat_native COMMAND "${OMP_NODE_EXECUTABLE}"
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_chat_tests.mjs" "${OMP_PACKAGE_DIRECTORY}"
            "${OMP_CHAT_SDK_SOURCE}/tests/support/native_chat_client.mjs" "$<TARGET_FILE:omp_chat_host_driver>"
            "${OMP_PLATFORM}" "${OMP_TEST_EXECUTABLE}")
        set_tests_properties(omp_rpc_ui_chat_native PROPERTIES TIMEOUT 120 LABELS "cli-addon;native-chat-runtime")
    endif()
    execute_process(COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types --version
        RESULT_VARIABLE OMP_NODE_TYPES_RESULT OUTPUT_QUIET ERROR_QUIET)
    if(OMP_NODE_TYPES_RESULT EQUAL 0)
        add_test(NAME omp_extension_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_extension_tests.mjs")
        set_tests_properties(omp_extension_tests PROPERTIES TIMEOUT 30 LABELS "cli-addon;native-contract")
        add_test(NAME omp_description_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_description_tests.mjs")
        set_tests_properties(omp_description_tests PROPERTIES TIMEOUT 30 LABELS "cli-addon;native-contract")
        add_test(NAME omp_catalog_projection_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/native_model_catalog_tests.mjs")
        set_tests_properties(omp_catalog_projection_tests PROPERTIES TIMEOUT 30 LABELS "cli-addon;native-contract")
        add_test(NAME omp_review_guard_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/native_review_tests.mjs")
        set_tests_properties(omp_review_guard_tests PROPERTIES TIMEOUT 30 LABELS "cli-addon;native-contract")
        add_test(NAME omp_wake_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
            "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_wake_tests.mjs" "$<TARGET_FILE:omp_wake_test_driver>")
        set_tests_properties(omp_wake_tests PROPERTIES TIMEOUT 30 LABELS "cli-addon;native-contract")
        if(UNIX)
            add_test(NAME omp_helper_ack_tests COMMAND "${OMP_NODE_EXECUTABLE}" --experimental-strip-types
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/omp_helper_ack_tests.mjs" "$<TARGET_FILE_DIR:omp_helper>")
            set_tests_properties(omp_helper_ack_tests PROPERTIES TIMEOUT 15 LABELS "cli-addon;native-contract")
        endif()
    endif()
endif()
add_test(NAME omp_package_validation COMMAND logonomic_cli_addon_validate
    "${OMP_PACKAGE_DIRECTORY}" --platform "${OMP_PLATFORM}")
add_test(NAME omp_package_conformance COMMAND logonomic_cli_addon_conformance
    "${OMP_PACKAGE_DIRECTORY}")
set_tests_properties(omp_provider_tests omp_profile_tests omp_usage_tests omp_rpc_tests omp_conversation_tests omp_lifecycle_tests omp_catalog_tests omp_package_validation omp_package_conformance
    PROPERTIES TIMEOUT 120 LABELS "cli-addon;provider-contract")
