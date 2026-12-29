/* tedge-dot connector plugin interface (PoC).
 *
 * A plugin is a shared library that provides one or more connectors. This header is all a
 * plugin and a host share: no SDK struct, no Rust type and no allocation crosses it, so a
 * plugin may be written in C or Rust and loads in either build of tedge-dot.
 *
 * - Configuration goes in as one JSON document: the connector configuration of the contract
 *   (doc/contract/schemas/config.schema.json) with point libraries already resolved, plus
 *   `base_dir`, the directory relative paths resolve against. Devices and points are named
 *   afterwards by their index in it.
 * - Readings come back in caller-owned, fixed-size structs. Text comes back in caller-owned
 *   buffers, NUL-terminated and cut to fit.
 * - A plugin must not let a C++ exception, a Rust panic or a longjmp leave a call.
 *
 * Threads: calls for one instance are serialised by the host, except that calls for DIFFERENT
 * devices may overlap when the connector sets TDOT_PLUGIN_CONCURRENT_DEVICES. Any thread may
 * make a call. A plugin is never unloaded.
 */
#ifndef TDOT_PLUGIN_H
#define TDOT_PLUGIN_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Raised on any change to this header that an existing plugin would not survive. */
#define TDOT_PLUGIN_ABI 1u

/* `const uint32_t tdot_plugin_abi_version`: read before any plugin code is called. */
#define TDOT_PLUGIN_ABI_SYMBOL "tdot_plugin_abi_version"
/* `const tdot_plugin_t *tdot_plugin_entry(void)` */
#define TDOT_PLUGIN_ENTRY_SYMBOL "tdot_plugin_entry"

#define TDOT_PLUGIN_GOOD 0
#define TDOT_PLUGIN_BAD 1
#define TDOT_PLUGIN_STALE 2
/* The point has nothing to read now; the host publishes nothing for it. */
#define TDOT_PLUGIN_NO_DATA 3

#define TDOT_PLUGIN_NONE 0
#define TDOT_PLUGIN_BOOL 1 /* `number` is 0 or 1 */
#define TDOT_PLUGIN_NUMBER 2
#define TDOT_PLUGIN_TEXT 3 /* also 64-bit integers a double cannot hold */

typedef struct {
    int32_t quality;
    int32_t value_kind;
    double number;
    double source_ts_ms; /* Unix milliseconds given by the protocol; 0 for none */
    uint32_t raw_len;
    uint32_t raw_group; /* bytes per hex group: 2 for registers, 1 otherwise */
    uint8_t raw[256];
    char text[256];
    char error[160];     /* required when quality is BAD */
    char addr_json[256]; /* the address echo of the sample envelope */
} tdot_plugin_sample_t;

#define TDOT_PLUGIN_CONCURRENT_DEVICES 0x1u

typedef struct {
    const char *protocol;
    /* The capability descriptor (contract §7), without what the host adds itself. */
    const char *capabilities_json;
    uint32_t flags;
    uint32_t reserved;

    void *(*create)(void);
    void (*destroy)(void *self);

    /* Every int32_t below: 0 on success, -1 with `err` filled on failure. */

    /* May be called again on a live instance, after its devices were disconnected. */
    int32_t (*configure)(void *self, const char *config_json, char *err, size_t errlen);
    int32_t (*connect)(void *self, uint32_t device, char *err, size_t errlen);
    void (*disconnect)(void *self, uint32_t device);
    /* Reads points[0..n) of one device. Fills out[0..*filled) in order. -1 means the link
     * went down: the last filled sample is the one that found out. */
    int32_t (*read)(void *self, uint32_t device, const uint32_t *points, size_t n,
                    tdot_plugin_sample_t *out, size_t *filled, char *err, size_t errlen);
    /* A command verb on one point. The request is {"value": ...} in raw units (transform
     * already inverted) or {"raw": "<hex>"}. */
    int32_t (*execute)(void *self, uint32_t device, uint32_t point, const char *verb,
                       const char *request_json, char *err, size_t errlen);
    /* The link status `info` object as JSON; -1 for none. */
    int32_t (*device_info)(void *self, uint32_t device, char *buf, size_t len);
    /* The endpoint a device talks to. Returns the most requests it takes at once (0: no
     * limit), or -1 when the device is its own endpoint. */
    int32_t (*endpoint)(void *self, uint32_t device, char *buf, size_t len);
} tdot_plugin_connector_t;

typedef struct {
    const char *name;
    const char *version;
    uint32_t n_connectors;
    uint32_t reserved;
    const tdot_plugin_connector_t *connectors;
} tdot_plugin_t;

typedef const tdot_plugin_t *(*tdot_plugin_entry_t)(void);

#ifdef __cplusplus
}
#endif

#endif /* TDOT_PLUGIN_H */
