/* Turns existing C connectors (tdot_connector_t) into a plugin, without changing them:
 *
 *   #include "shim.h"
 *   TDOT_PLUGIN("modbus", tdot_connector_modbus_new)
 */
#ifndef TDOT_PLUGIN_SHIM_H
#define TDOT_PLUGIN_SHIM_H

#include "tedge_dot/connector.h"
#include "tedge_dot/plugin.h"

typedef tdot_connector_t *(*tdot_new_fn)(void);

const tdot_plugin_t *tdot_shim_entry(const char *name, const tdot_new_fn *news, size_t n);

#define TDOT_PLUGIN(name, ...)                                                                 \
    __attribute__((visibility("default"))) const uint32_t tdot_plugin_abi_version =            \
        TDOT_PLUGIN_ABI;                                                                       \
    __attribute__((visibility("default"))) const tdot_plugin_t *tdot_plugin_entry(void) {      \
        static const tdot_new_fn news[] = {__VA_ARGS__};                                       \
        return tdot_shim_entry(name, news, sizeof news / sizeof *news);                        \
    }

#endif
