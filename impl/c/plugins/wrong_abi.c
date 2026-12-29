/* Built against a future interface: must be refused before any of its code runs. */
#include <stdint.h>
#include <stdlib.h>

__attribute__((visibility("default"))) const uint32_t tdot_plugin_abi_version = 99;
__attribute__((visibility("default"))) const void *tdot_plugin_entry(void) { abort(); }
