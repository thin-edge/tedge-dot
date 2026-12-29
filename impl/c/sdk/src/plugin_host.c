/* Loads connector plugins (plugin.h) and presents each connector as an ordinary
 * tdot_connector_t, so the runtime and the CLI do not know the difference. */
#include <dirent.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cjson/cJSON.h"
#include "tedge_dot/connector.h"
#include "tedge_dot/decode.h"
#include "tedge_dot/log.h"
#include "tedge_dot/plugin.h"

#define PLUGIN_DIR_ENV "TEDGE_DOT_PLUGIN_DIR"
#define PLUGIN_DIR "/usr/lib/tedge-dot/connectors"

/* ---- registry: every library is opened once and never closed ---- */

typedef struct loaded {
    const tdot_plugin_t *plugin;
    char *path;
    struct loaded *next;
} loaded_t;

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static loaded_t *g_loaded;
static bool g_scanned;

static int by_name(const struct dirent **a, const struct dirent **b) {
    return strcmp((*a)->d_name, (*b)->d_name);
}

static int is_library(const struct dirent *d) {
    size_t n = strlen(d->d_name);
    return n > 3 && strcmp(d->d_name + n - 3, ".so") == 0;
}

static void load_one(const char *path) {
    void *lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!lib) {
        tdot_log("error", "plugin refused: %s", dlerror());
        return;
    }
    const uint32_t *abi = dlsym(lib, TDOT_PLUGIN_ABI_SYMBOL);
    if (!abi) {
        tdot_log("error", "plugin refused: %s is not a tedge-dot connector plugin (no %s)", path,
                 TDOT_PLUGIN_ABI_SYMBOL);
        dlclose(lib);
        return;
    }
    if (*abi != TDOT_PLUGIN_ABI) {
        tdot_log("error",
                 "plugin refused: %s uses plugin interface version %u, this tedge-dot needs "
                 "version %u",
                 path, *abi, TDOT_PLUGIN_ABI);
        dlclose(lib);
        return;
    }
    tdot_plugin_entry_t entry;
    *(void **)&entry = dlsym(lib, TDOT_PLUGIN_ENTRY_SYMBOL);
    const tdot_plugin_t *plugin = entry ? entry() : NULL;
    if (!plugin) {
        tdot_log("error", "plugin refused: %s has no usable %s", path, TDOT_PLUGIN_ENTRY_SYMBOL);
        return;
    }
    loaded_t *l = calloc(1, sizeof *l);
    l->plugin = plugin;
    l->path = strdup(path);
    l->next = g_loaded;
    g_loaded = l;
    for (uint32_t i = 0; i < plugin->n_connectors; i++)
        tdot_log("info", "plugin %s %s provides connector '%s' (%s)", plugin->name,
                 plugin->version, plugin->connectors[i].protocol, path);
}

static const tdot_plugin_connector_t *find(const char *protocol) {
    const tdot_plugin_connector_t *found = NULL;
    pthread_mutex_lock(&g_lock);
    if (!g_scanned) {
        g_scanned = true;
        const char *dir = getenv(PLUGIN_DIR_ENV);
        if (!dir || !dir[0])
            dir = PLUGIN_DIR;
        struct dirent **names;
        int n = scandir(dir, &names, is_library, by_name);
        for (int i = 0; i < n; i++) {
            char path[4096];
            snprintf(path, sizeof path, "%s/%s", dir, names[i]->d_name);
            load_one(path);
            free(names[i]);
        }
        if (n >= 0)
            free(names);
    }
    for (loaded_t *l = g_loaded; l && !found; l = l->next)
        for (uint32_t i = 0; i < l->plugin->n_connectors && !found; i++)
            if (strcmp(l->plugin->connectors[i].protocol, protocol) == 0)
                found = &l->plugin->connectors[i];
    pthread_mutex_unlock(&g_lock);
    return found;
}

/* ---- the adapter ---- */

typedef struct {
    const tdot_plugin_connector_t *api;
    void *self;
    char *capabilities;
} host_t;

typedef struct {
    uint32_t index;
} host_device_t;

typedef struct {
    uint32_t index;
    char addr[256];
} host_point_t;

static void add_ms(cJSON *obj, const char *key, double seconds) {
    char text[32];
    snprintf(text, sizeof text, "%.0fms", seconds * 1000.0);
    cJSON_AddStringToObject(obj, key, text);
}

static cJSON *point_json(const tdot_point_t *pt) {
    cJSON *p = cJSON_CreateObject();
    cJSON_AddStringToObject(p, "id", pt->id);
    cJSON_AddStringToObject(p, "mode", pt->mode == TDOT_MODE_RAW ? "raw" : "typed");
    if (pt->datatype != TDOT_DT_NONE)
        cJSON_AddStringToObject(p, "datatype", tdot_datatype_str(pt->datatype));
    cJSON_AddStringToObject(p, "endianness", pt->endianness == TDOT_ORDER_LITTLE ? "little" : "big");
    cJSON_AddStringToObject(p, "word_order", pt->word_order == TDOT_ORDER_LITTLE ? "little" : "big");
    cJSON_AddStringToObject(p, "access",
                            pt->access & TDOT_ACCESS_CALL ? "call_method"
                            : (pt->access & (TDOT_ACCESS_READ | TDOT_ACCESS_WRITE)) ==
                                    (TDOT_ACCESS_READ | TDOT_ACCESS_WRITE)
                                ? "read_write"
                            : pt->access & TDOT_ACCESS_WRITE ? "write"
                                                             : "read");
    if (pt->unit)
        cJSON_AddStringToObject(p, "unit", pt->unit);
    add_ms(p, "poll_interval", pt->poll_interval_s);
    if (pt->has_transform) {
        cJSON *t = cJSON_AddObjectToObject(p, "transform");
        cJSON_AddNumberToObject(t, "multiplier", pt->transform.multiplier);
        cJSON_AddNumberToObject(t, "divisor", pt->transform.divisor);
        cJSON_AddNumberToObject(t, "decimal_shift", pt->transform.decimal_shift);
        cJSON_AddNumberToObject(t, "offset", pt->transform.offset);
    }
    cJSON_AddItemToObject(p, "address", tdot_point_address_json(pt));
    return p;
}

static char *config_json(const tdot_config_t *cfg) {
    cJSON *doc = cJSON_CreateObject();
    char base[4096] = ".";
    if (cfg->path) {
        snprintf(base, sizeof base, "%s", cfg->path);
        char *slash = strrchr(base, '/');
        if (slash)
            *slash = 0;
        else
            strcpy(base, ".");
    }
    cJSON_AddStringToObject(doc, "base_dir", base);
    cJSON *c = cJSON_AddObjectToObject(doc, "connector");
    cJSON_AddStringToObject(c, "protocol", cfg->protocol);
    add_ms(c, "poll_interval", cfg->poll_interval_s);
    add_ms(c, "operation_timeout", cfg->operation_timeout_s);
    if (cfg->connection)
        cJSON_AddItemToObject(doc, "connection", tdot_table_json(cfg->connection));
    cJSON *devices = cJSON_AddArrayToObject(doc, "device");
    for (size_t i = 0; i < cfg->ndevices; i++) {
        const tdot_device_t *dev = &cfg->devices[i];
        cJSON *d = cJSON_CreateObject();
        cJSON_AddItemToArray(devices, d);
        cJSON_AddStringToObject(d, "name", dev->name);
        cJSON_AddItemToObject(d, "protocol_address",
                              dev->protocol_address ? tdot_table_json(dev->protocol_address)
                                                    : cJSON_CreateObject());
        cJSON *points = cJSON_AddArrayToObject(d, "point");
        for (size_t j = 0; j < dev->npoints; j++)
            cJSON_AddItemToArray(points, point_json(&dev->points[j]));
    }
    char *text = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    return text;
}

static int configure(tdot_connector_t *self, tdot_config_t *cfg, char *err, size_t errlen) {
    host_t *h = self->state;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        tdot_device_t *dev = &cfg->devices[i];
        host_device_t *hd = calloc(1, sizeof *hd);
        hd->index = (uint32_t)i;
        dev->proto = hd;
        for (size_t j = 0; j < dev->npoints; j++) {
            host_point_t *hp = calloc(1, sizeof *hp);
            hp->index = (uint32_t)j;
            dev->points[j].proto = hp;
            cJSON *addr = tdot_point_address_json(&dev->points[j]);
            dev->points[j].addr_json = cJSON_PrintUnformatted(addr);
            cJSON_Delete(addr);
        }
    }
    char *json = config_json(cfg);
    int rc = h->api->configure(h->self, json, err, errlen);
    free(json);
    return rc;
}

static int connect_device(tdot_connector_t *self, tdot_device_t *dev, char *err, size_t errlen) {
    host_t *h = self->state;
    return h->api->connect(h->self, ((host_device_t *)dev->proto)->index, err, errlen);
}

static void disconnect_device(tdot_connector_t *self, tdot_device_t *dev) {
    host_t *h = self->state;
    if (dev->proto)
        h->api->disconnect(h->self, ((host_device_t *)dev->proto)->index);
}

static void take(const tdot_plugin_sample_t *in, tdot_point_t *pt, tdot_sample_t *out) {
    host_point_t *hp = pt->proto;
    out->quality = in->quality == TDOT_PLUGIN_BAD     ? TDOT_Q_BAD
                   : in->quality == TDOT_PLUGIN_STALE ? TDOT_Q_STALE
                                                      : TDOT_Q_GOOD;
    switch (in->value_kind) {
    case TDOT_PLUGIN_BOOL:
        out->value.kind = TDOT_VAL_BOOL;
        out->value.b = in->number != 0;
        break;
    case TDOT_PLUGIN_NUMBER:
        out->value.kind = TDOT_VAL_NUM;
        out->value.num = in->number;
        break;
    case TDOT_PLUGIN_TEXT:
        out->value.kind = TDOT_VAL_STR;
        snprintf(out->value.str, sizeof out->value.str, "%.*s", (int)sizeof in->text, in->text);
        break;
    default:
        out->value.kind = TDOT_VAL_NONE;
    }
    out->raw_len = in->raw_len > sizeof out->raw ? sizeof out->raw : in->raw_len;
    memcpy(out->raw, in->raw, out->raw_len);
    out->raw_group = in->raw_group ? (int)in->raw_group : 1;
    out->source_ts_ms = in->source_ts_ms;
    snprintf(out->error, sizeof out->error, "%.*s", (int)sizeof in->error, in->error);
    if (in->addr_json[0]) {
        snprintf(hp->addr, sizeof hp->addr, "%.*s", (int)sizeof in->addr_json, in->addr_json);
        out->addr_json = hp->addr;
    }
}

static size_t read_points(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *const *pts,
                          size_t n, tdot_sample_t *out, int *rc) {
    host_t *h = self->state;
    tdot_plugin_sample_t *in = calloc(n, sizeof *in);
    uint32_t *index = calloc(n, sizeof *index);
    size_t filled = 0;
    char err[TDOT_ERR_MAX] = "out of memory";
    int32_t r = -1;
    if (in && index) {
        for (size_t i = 0; i < n; i++)
            index[i] = ((host_point_t *)pts[i]->proto)->index;
        r = h->api->read(h->self, ((host_device_t *)dev->proto)->index, index, n, in, &filled, err,
                         sizeof err);
        if (filled > n)
            filled = n;
        for (size_t i = 0; i < filled; i++) {
            take(&in[i], pts[i], &out[i]);
            rc[i] = in[i].quality == TDOT_PLUGIN_NO_DATA ? TDOT_READ_NO_DATA : 0;
        }
    }
    if (r != 0) {
        if (filled == 0) {
            tdot_sample_bad(&out[0], "%s", err);
            filled = 1;
        }
        rc[filled - 1] = -1;
    }
    free(index);
    free(in);
    return filled;
}

static int read_point(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                      tdot_sample_t *out) {
    int rc = -1;
    if (read_points(self, dev, &pt, 1, out, &rc) == 0)
        return -1;
    return rc;
}

static int execute(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt, cJSON *request,
                   char *err, size_t errlen) {
    host_t *h = self->state;
    char *json = cJSON_PrintUnformatted(request);
    cJSON_Delete(request);
    int rc = h->api->execute(h->self, ((host_device_t *)dev->proto)->index,
                             ((host_point_t *)pt->proto)->index, "write", json, err, errlen);
    free(json);
    return rc;
}

static int write_point(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                       const tdot_value_t *value, char *err, size_t errlen) {
    cJSON *req = cJSON_CreateObject();
    if (value->kind == TDOT_VAL_BOOL)
        cJSON_AddBoolToObject(req, "value", value->b);
    else if (value->kind == TDOT_VAL_NUM)
        cJSON_AddNumberToObject(req, "value", value->num);
    else
        cJSON_AddStringToObject(req, "value", value->str);
    return execute(self, dev, pt, req, err, errlen);
}

static int write_raw(tdot_connector_t *self, tdot_device_t *dev, tdot_point_t *pt,
                     const uint8_t *bytes, size_t len, char *err, size_t errlen) {
    char hex[TDOT_RAW_MAX * 3 + 1];
    tdot_hex_format(bytes, len, (int)len, hex, sizeof hex);
    cJSON *req = cJSON_CreateObject();
    cJSON_AddStringToObject(req, "raw", hex);
    return execute(self, dev, pt, req, err, errlen);
}

static char *device_info(tdot_connector_t *self, const tdot_device_t *dev) {
    host_t *h = self->state;
    char buf[2048];
    if (!dev->proto || h->api->device_info(h->self, ((host_device_t *)dev->proto)->index, buf,
                                           sizeof buf) != 0)
        return NULL;
    return strdup(buf);
}

static int endpoint(tdot_connector_t *self, const tdot_device_t *dev, char *buf, size_t len) {
    host_t *h = self->state;
    return dev->proto ? h->api->endpoint(h->self, ((host_device_t *)dev->proto)->index, buf, len)
                      : -1;
}

static void destroy(tdot_connector_t *self) {
    host_t *h = self->state;
    h->api->destroy(h->self);
    free(h->capabilities);
    free(h);
    free(self);
}

/* What this runtime adds to every connector that writes, and what plugins cannot do yet. */
static char *own_capabilities(const char *json) {
    cJSON *caps = cJSON_Parse(json);
    if (!caps)
        return NULL;
    cJSON *verbs = cJSON_GetObjectItem(caps, "command_verbs");
    bool write = false, batch = false;
    const cJSON *v;
    cJSON_ArrayForEach(v, verbs) {
        write |= strcmp(v->valuestring, "write") == 0;
        batch |= strcmp(v->valuestring, "write-batch") == 0;
    }
    if (write && !batch)
        cJSON_AddItemToArray(verbs, cJSON_CreateString("write-batch"));
    cJSON_ReplaceItemInObject(caps, "subscribe", cJSON_CreateFalse());
    char *text = cJSON_PrintUnformatted(caps);
    cJSON_Delete(caps);
    return text;
}

tdot_connector_t *tdot_plugin_connector_new(const char *protocol) {
    const tdot_plugin_connector_t *api = find(protocol);
    if (!api)
        return NULL;
    host_t *h = calloc(1, sizeof *h);
    h->api = api;
    h->capabilities = own_capabilities(api->capabilities_json);
    h->self = h->capabilities ? api->create() : NULL;
    if (!h->self) {
        tdot_log("error", "connector '%s' could not be created by its plugin", protocol);
        free(h->capabilities);
        free(h);
        return NULL;
    }
    tdot_connector_t *c = calloc(1, sizeof *c);
    c->protocol = api->protocol;
    c->capabilities_json = h->capabilities;
    c->state = h;
    c->configure = configure;
    c->connect_device = connect_device;
    c->read_point = read_point;
    c->read_points = read_points;
    c->concurrent_reads = (api->flags & TDOT_PLUGIN_CONCURRENT_DEVICES) != 0;
    c->endpoint = endpoint;
    c->write_point = write_point;
    c->write_raw = write_raw;
    c->disconnect_device = disconnect_device;
    c->device_info = device_info;
    c->destroy = destroy;
    return c;
}
