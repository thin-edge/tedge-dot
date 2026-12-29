/* One library, two connectors. */
#include "shim.h"

tdot_connector_t *tdot_connector_modbus_new(void);
tdot_connector_t *tdot_connector_bench_new(void);

TDOT_PLUGIN("two-c", tdot_connector_modbus_new, tdot_connector_bench_new)
