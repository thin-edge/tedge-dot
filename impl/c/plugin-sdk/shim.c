/* The plugin side for connectors written against the C SDK: rebuilds the SDK's own config
 * structs from the JSON document, inside the plugin, and calls the connector's hooks. */
#include "shim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cjson/cJSON.h"
#include "tedge_dot/decode.h"

#define MAX_CONNECTORS 8

/* The factory of connector i, reached through a create function of its own: `create` takes no
 * argument, so the connector it belongs to has to be part of the function. */
static tdot_new_fn g_new[MAX_CONNECTORS];

typedef struct {
    tdot_connector_t *conn;
    tdot_config_t cfg;
    toml_table_t **tables; /* every table the config points into */
    size_t ntables;
} inst_t;

/* ---- JSON to toml_table_t, which connectors read their addresses from ---- */

typedef struct {
    char *s;
    size_t len, cap;
} text_t;

static void put(text_t *t, const char *s, size_t n) {
    if (t->len + n + 1 > t->cap) {
        t->cap = (t->len + n + 1) * 2;
        t->s = realloc(t->s, t->cap);
    }
    memcpy(t->s + t->len, s, n);
    t->len += n;
    t->s[t->len] = 0;
}

static void puts_(text_t *t, const char *s) { put(t, s, strlen(s)); }

static void put_string(text_t *t, const char *s) {
    cJSON *j = cJSON_CreateString(s); /* a JSON string is a valid TOML basic string */
    char *q = cJSON_PrintUnformatted(j);
    puts_(t, q);
    free(q);
    cJSON_Delete(j);
}

static void put_value(text_t *t, const cJSON *v) {
    char num[64];
    if (cJSON_IsString(v)) {
        put_string(t, v->valuestring);
    } else if (cJSON_IsBool(v)) {
        puts_(t, cJSON_IsTrue(v) ? "true" : "false");
    } else if (cJSON_IsNumber(v)) {
        if (v->valuedouble == floor(v->valuedouble) && fabs(v->valuedouble) < 9e15)
            snprintf(num, sizeof num, "%.0f", v->valuedouble);
        else
            snprintf(num, sizeof num, "%.17g", v->valuedouble);
        puts_(t, num);
    } else if (cJSON_IsArray(v)) {
        puts_(t, "[");
        for (const cJSON *e = v->child; e; e = e->next) {
            put_value(t, e);
            if (e->next)
                puts_(t, ", ");
        }
        puts_(t, "]");
    } else if (cJSON_IsObject(v)) {
        bool first = true;
        puts_(t, "{");
        for (const cJSON *e = v->child; e; e = e->next) {
            if (cJSON_IsNull(e))
                continue;
            if (!first)
                puts_(t, ", ");
            first = false;
            put_string(t, e->string);
            puts_(t, " = ");
            put_value(t, e);
        }
        puts_(t, "}");
    }
}

static toml_table_t *table_of(inst_t *in, const cJSON *obj) {
    text_t t = {0};
    puts_(&t, "");
    for (const cJSON *e = obj ? obj->child : NULL; e; e = e->next) {
        if (cJSON_IsNull(e))
            continue;
        put_string(&t, e->string);
        puts_(&t, " = ");
        put_value(&t, e);
        puts_(&t, "\n");
    }
    char err[128];
    toml_table_t *tab = toml_parse(t.s, err, sizeof err);
    free(t.s);
    if (tab) {
        in->tables = realloc(in->tables, (in->ntables + 1) * sizeof *in->tables);
        in->tables[in->ntables++] = tab;
    }
    return tab;
}

/* ---- the configuration ---- */

static const char *str(const cJSON *o, const char *key) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, key);
    return cJSON_IsString(v) ? v->valuestring : NULL;
}

static double seconds(const cJSON *o, const char *key, double dflt) {
    const char *s = str(o, key);
    double d = s ? tdot_duration_parse(s) : -1.0;
    return d < 0 ? dflt : d;
}

static bool is(const char *s, const char *word) { return s && strcmp(s, word) == 0; }

static void config_clear(inst_t *in) {
    tdot_config_t *cfg = &in->cfg;
    for (size_t i = 0; i < cfg->ndevices; i++) {
        tdot_device_t *dev = &cfg->devices[i];
        in->conn->disconnect_device(in->conn, dev);
        for (size_t j = 0; j < dev->npoints; j++) {
            free(dev->points[j].id);
            free(dev->points[j].unit);
            free(dev->points[j].addr_json);
            free(dev->points[j].proto);
        }
        free(dev->points);
        free(dev->proto);
        free(dev->name);
    }
    free(cfg->devices);
    free(cfg->protocol);
    free(cfg->path);
    for (size_t i = 0; i < in->ntables; i++)
        toml_free(in->tables[i]);
    free(in->tables);
    in->tables = NULL;
    in->ntables = 0;
    memset(cfg, 0, sizeof *cfg);
}

static int point_from(inst_t *in, const cJSON *p, const char *default_mode, double interval,
                      tdot_point_t *pt) {
    pt->id = strdup(str(p, "id") ? str(p, "id") : "");
    const char *dt = str(p, "datatype");
    pt->datatype = dt ? tdot_datatype_parse(dt) : TDOT_DT_NONE;
    pt->endianness = is(str(p, "endianness"), "little") ? TDOT_ORDER_LITTLE : TDOT_ORDER_BIG;
    pt->word_order = is(str(p, "word_order"), "little") ? TDOT_ORDER_LITTLE : TDOT_ORDER_BIG;
    const char *mode = str(p, "mode") ? str(p, "mode") : default_mode;
    pt->mode = is(mode, "raw") ? TDOT_MODE_RAW : TDOT_MODE_TYPED;
    const char *access = str(p, "access");
    pt->access = is(access, "write") ? TDOT_ACCESS_WRITE
                 : is(access, "read_write") || is(access, "readwrite")
                     ? TDOT_ACCESS_READ | TDOT_ACCESS_WRITE
                 : is(access, "call_method") ? TDOT_ACCESS_CALL
                                             : TDOT_ACCESS_READ;
    pt->unit = str(p, "unit") ? strdup(str(p, "unit")) : NULL;
    pt->enabled = true;
    pt->poll_interval_s = seconds(p, "poll_interval", interval);
    pt->sampling_interval_s = pt->poll_interval_s;
    tdot_transform_init(&pt->transform);
    const cJSON *t = cJSON_GetObjectItemCaseSensitive(p, "transform");
    if (cJSON_IsObject(t)) {
        const cJSON *v;
        pt->has_transform = true;
        if (cJSON_IsNumber(v = cJSON_GetObjectItemCaseSensitive(t, "multiplier")))
            pt->transform.multiplier = v->valuedouble;
        if (cJSON_IsNumber(v = cJSON_GetObjectItemCaseSensitive(t, "divisor")))
            pt->transform.divisor = v->valuedouble;
        if (cJSON_IsNumber(v = cJSON_GetObjectItemCaseSensitive(t, "decimal_shift")))
            pt->transform.decimal_shift = v->valueint;
        if (cJSON_IsNumber(v = cJSON_GetObjectItemCaseSensitive(t, "offset")))
            pt->transform.offset = v->valuedouble;
    }
    pt->address = table_of(in, cJSON_GetObjectItemCaseSensitive(p, "address"));
    return pt->address ? 0 : -1;
}

static int32_t s_configure(void *self, const char *json, char *err, size_t errlen) {
    inst_t *in = self;
    config_clear(in);
    cJSON *doc = cJSON_Parse(json);
    if (!doc) {
        snprintf(err, errlen, "the configuration document is not JSON");
        return -1;
    }
    tdot_config_t *cfg = &in->cfg;
    const cJSON *c = cJSON_GetObjectItemCaseSensitive(doc, "connector");
    cfg->protocol = strdup(str(c, "protocol") ? str(c, "protocol") : "");
    cfg->poll_interval_s = seconds(c, "poll_interval", 2.0);
    cfg->operation_timeout_s = seconds(c, "operation_timeout", 30.0);
    if (str(doc, "base_dir")) {
        size_t n = strlen(str(doc, "base_dir")) + sizeof "/connector.toml";
        cfg->path = malloc(n);
        snprintf(cfg->path, n, "%s/connector.toml", str(doc, "base_dir"));
    }
    const cJSON *conn = cJSON_GetObjectItemCaseSensitive(doc, "connection");
    if (cJSON_IsObject(conn))
        cfg->connection = table_of(in, conn);
    const cJSON *devices = cJSON_GetObjectItemCaseSensitive(doc, "device");
    cfg->devices = calloc((size_t)cJSON_GetArraySize(devices) + 1, sizeof *cfg->devices);
    const cJSON *d, *p;
    int rc = 0;
    cJSON_ArrayForEach(d, devices) {
        tdot_device_t *dev = &cfg->devices[cfg->ndevices++];
        dev->name = strdup(str(d, "name") ? str(d, "name") : "");
        dev->poll_interval_s = seconds(d, "poll_interval", cfg->poll_interval_s);
        dev->protocol_address =
            table_of(in, cJSON_GetObjectItemCaseSensitive(d, "protocol_address"));
        const cJSON *points = cJSON_GetObjectItemCaseSensitive(d, "point");
        dev->points = calloc((size_t)cJSON_GetArraySize(points) + 1, sizeof *dev->points);
        cJSON_ArrayForEach(p, points)
            rc |= point_from(in, p, str(d, "default_mode"), dev->poll_interval_s,
                             &dev->points[dev->npoints++]);
        if (!dev->protocol_address)
            rc = -1;
    }
    cJSON_Delete(doc);
    if (rc != 0) {
        snprintf(err, errlen, "an address in the configuration cannot be represented");
        return -1;
    }
    return in->conn->configure(in->conn, cfg, err, errlen);
}

static tdot_device_t *device(inst_t *in, uint32_t i) {
    return i < in->cfg.ndevices ? &in->cfg.devices[i] : NULL;
}

static int32_t s_connect(void *self, uint32_t dev, char *err, size_t errlen) {
    inst_t *in = self;
    if (!device(in, dev)) {
        snprintf(err, errlen, "no such device");
        return -1;
    }
    return in->conn->connect_device(in->conn, device(in, dev), err, errlen);
}

static void s_disconnect(void *self, uint32_t dev) {
    inst_t *in = self;
    if (device(in, dev))
        in->conn->disconnect_device(in->conn, device(in, dev));
}

static void give(const tdot_sample_t *s, const tdot_point_t *pt, int rc,
                 tdot_plugin_sample_t *out) {
    memset(out, 0, sizeof *out);
    out->quality = rc == TDOT_READ_NO_DATA         ? TDOT_PLUGIN_NO_DATA
                   : s->quality == TDOT_Q_BAD      ? TDOT_PLUGIN_BAD
                   : s->quality == TDOT_Q_STALE    ? TDOT_PLUGIN_STALE
                                                   : TDOT_PLUGIN_GOOD;
    if (s->value.kind == TDOT_VAL_BOOL) {
        out->value_kind = TDOT_PLUGIN_BOOL;
        out->number = s->value.b;
    } else if (s->value.kind == TDOT_VAL_NUM) {
        out->value_kind = TDOT_PLUGIN_NUMBER;
        out->number = s->value.num;
    } else if (s->value.kind == TDOT_VAL_STR) {
        out->value_kind = TDOT_PLUGIN_TEXT;
        snprintf(out->text, sizeof out->text, "%s", s->value.str);
    }
    out->source_ts_ms = s->source_ts_ms;
    out->raw_len = (uint32_t)s->raw_len;
    memcpy(out->raw, s->raw, s->raw_len);
    out->raw_group = (uint32_t)s->raw_group;
    snprintf(out->error, sizeof out->error, "%s", s->error);
    const char *addr = s->addr_json ? s->addr_json : pt->addr_json;
    if (addr && strlen(addr) < sizeof out->addr_json)
        strcpy(out->addr_json, addr);
}

static int32_t s_read(void *self, uint32_t di, const uint32_t *points, size_t n,
                      tdot_plugin_sample_t *out, size_t *filled, char *err, size_t errlen) {
    inst_t *in = self;
    tdot_device_t *dev = device(in, di);
    *filled = 0;
    if (!dev) {
        snprintf(err, errlen, "no such device");
        return -1;
    }
    int down = 0;
    if (in->conn->read_points && n > 1) {
        tdot_point_t **pts = calloc(n, sizeof *pts);
        tdot_sample_t *s = calloc(n, sizeof *s);
        int *rc = calloc(n, sizeof *rc);
        for (size_t i = 0; i < n; i++) {
            pts[i] = &dev->points[points[i]];
            tdot_sample_init(&s[i]);
        }
        size_t got = in->conn->read_points(in->conn, dev, pts, n, s, rc);
        for (size_t i = 0; i < got && !down; i++, (*filled)++) {
            give(&s[i], pts[i], rc[i], &out[i]);
            down = rc[i] == -1;
        }
        free(rc);
        free(s);
        free(pts);
    } else {
        for (size_t i = 0; i < n && !down; i++, (*filled)++) {
            tdot_point_t *pt = &dev->points[points[i]];
            tdot_sample_t s;
            tdot_sample_init(&s);
            int rc = in->conn->read_point(in->conn, dev, pt, &s);
            give(&s, pt, rc, &out[i]);
            down = rc == -1;
        }
    }
    if (down)
        snprintf(err, errlen, "%s", out[*filled - 1].error);
    return down ? -1 : 0;
}

static int32_t s_execute(void *self, uint32_t di, uint32_t pi, const char *verb,
                         const char *request, char *err, size_t errlen) {
    inst_t *in = self;
    tdot_device_t *dev = device(in, di);
    if (!dev || pi >= dev->npoints) {
        snprintf(err, errlen, "no such point");
        return -1;
    }
    if (strcmp(verb, "write") != 0 && strcmp(verb, "write-coil") != 0) {
        snprintf(err, errlen, "unsupported operation: %s", verb);
        return -1;
    }
    tdot_point_t *pt = &dev->points[pi];
    if (!(pt->access & TDOT_ACCESS_WRITE)) {
        snprintf(err, errlen, "access denied: point %s is not writable", pt->id);
        return -1;
    }
    cJSON *req = cJSON_Parse(request);
    const char *raw = str(req, "raw");
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(req, "value");
    int rc;
    if (raw) {
        uint8_t bytes[TDOT_RAW_MAX];
        int n = tdot_hex_parse(raw, bytes, sizeof bytes);
        if (n > 0 && in->conn->write_raw) {
            rc = in->conn->write_raw(in->conn, dev, pt, bytes, (size_t)n, err, errlen);
        } else {
            snprintf(err, errlen, "raw is not hex, or raw writes are not supported");
            rc = -1;
        }
    } else {
        tdot_value_t value = {0};
        if (cJSON_IsBool(v)) {
            value.kind = TDOT_VAL_BOOL;
            value.b = cJSON_IsTrue(v);
        } else if (cJSON_IsNumber(v)) {
            value.kind = TDOT_VAL_NUM;
            value.num = v->valuedouble;
        } else if (cJSON_IsString(v)) {
            value.kind = TDOT_VAL_STR;
            snprintf(value.str, sizeof value.str, "%s", v->valuestring);
        }
        rc = in->conn->write_point(in->conn, dev, pt, &value, err, errlen);
    }
    cJSON_Delete(req);
    return rc;
}

static int32_t s_device_info(void *self, uint32_t di, char *buf, size_t len) {
    inst_t *in = self;
    tdot_device_t *dev = device(in, di);
    char *s = dev && in->conn->device_info ? in->conn->device_info(in->conn, dev) : NULL;
    int ok = s && strlen(s) < len;
    if (ok)
        strcpy(buf, s);
    free(s);
    return ok ? 0 : -1;
}

static int32_t s_endpoint(void *self, uint32_t di, char *buf, size_t len) {
    inst_t *in = self;
    tdot_device_t *dev = device(in, di);
    return dev && in->conn->endpoint ? in->conn->endpoint(in->conn, dev, buf, len) : -1;
}

static void s_destroy(void *self) {
    inst_t *in = self;
    config_clear(in);
    in->conn->destroy(in->conn);
    free(in);
}

static void *create(size_t i) {
    inst_t *in = calloc(1, sizeof *in);
    in->conn = g_new[i]();
    return in;
}

#define CREATE(i)                                                                              \
    static void *create_##i(void) { return create(i); }
CREATE(0) CREATE(1) CREATE(2) CREATE(3) CREATE(4) CREATE(5) CREATE(6) CREATE(7)
static void *(*const CREATES[MAX_CONNECTORS])(void) = {create_0, create_1, create_2, create_3,
                                                       create_4, create_5, create_6, create_7};

const tdot_plugin_t *tdot_shim_entry(const char *name, const tdot_new_fn *news, size_t n) {
    static tdot_plugin_connector_t connectors[MAX_CONNECTORS];
    static tdot_plugin_t plugin;
    if (n > MAX_CONNECTORS)
        return NULL;
    for (size_t i = 0; i < n; i++) {
        tdot_connector_t *probe = news[i]();
        g_new[i] = news[i];
        connectors[i] = (tdot_plugin_connector_t){
            .protocol = probe->protocol,
            .capabilities_json = probe->capabilities_json,
            .flags = probe->concurrent_reads ? TDOT_PLUGIN_CONCURRENT_DEVICES : 0,
            .create = CREATES[i],
            .destroy = s_destroy,
            .configure = s_configure,
            .connect = s_connect,
            .disconnect = s_disconnect,
            .read = s_read,
            .execute = s_execute,
            .device_info = s_device_info,
            .endpoint = s_endpoint,
        };
        probe->destroy(probe);
    }
    plugin = (tdot_plugin_t){.name = name,
                             .version = TDOT_VERSION,
                             .n_connectors = (uint32_t)n,
                             .connectors = connectors};
    return &plugin;
}
