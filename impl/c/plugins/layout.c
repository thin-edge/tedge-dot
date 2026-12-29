/* Prints the sizes and offsets the Rust rendering of plugin.h pins in its `layout` test. */
#include "tedge_dot/plugin.h"
#include <stdio.h>
int main(void) {
    printf("Sample %zu raw %zu text %zu error %zu addr_json %zu\n", sizeof(tdot_plugin_sample_t),
           offsetof(tdot_plugin_sample_t, raw), offsetof(tdot_plugin_sample_t, text),
           offsetof(tdot_plugin_sample_t, error), offsetof(tdot_plugin_sample_t, addr_json));
    printf("Connector %zu Plugin %zu\n", sizeof(tdot_plugin_connector_t), sizeof(tdot_plugin_t));
    return 0;
}
