#include "shim.h"

tdot_connector_t *tdot_connector_modbus_new(void);

TDOT_PLUGIN("modbus-c", tdot_connector_modbus_new)
