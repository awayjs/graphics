/*
 * Dependency-free C stroke tessellator for AwayJS Graphics (compiled to WASM).
 * Mirrors GraphicsFactoryStrokes.fillLineElements and getTriangleElements.
 */
#include <stdint.h>
#include <math.h>

#define PI_VAL 3.14159265358979323846
#define RAD_TO_DEG (180.0 / PI_VAL)
#define DEG_TO_RAD (PI_VAL / 180.0)

/* Match CapsStyle enum */
#define CAPS_NONE   0
#define CAPS_ROUND  1
#define CAPS_SQUARE 2

/* Match JointStyle enum */
#define JOINT_ROUND 0
#define JOINT_BEVEL 1
#define JOINT_MITER 2

/* Internal path commands */
#define CMD_NO_OP             0
#define CMD_LINE_TO           2
#define CMD_BUILD_JOINT       13
#define CMD_BUILD_ROUND_JOINT 14

/* Curve attribute float constants matching GraphicsFactoryHelper.addTriangle */
#define CURVE_FLAT_0  4.5736980577097704e-41f
#define CURVE_NEG_0   1.1708844992641982e-38f
#define CURVE_NEG_1   2.2778106537599901e-41f
#define CURVE_NEG_2   1.7796490496925177e-43f
#define CURVE_POS_0   1.1708846393940446e-38f
#define CURVE_POS_1   2.2779507836064226e-41f
#define CURVE_POS_2   1.793662034335766e-43f

/* Memory allocation failed; caller falls back to TS */
#define STROKE_OOM 0xffffffffu

extern unsigned char __heap_base;

static uint32_t g_arena_base = 0;
static uint32_t g_arena_end = 0;
static uint32_t g_out_ptr = 0;
static uint32_t g_out_len = 0;
static uint32_t g_idx_ptr = 0;

static inline uint32_t align8(uint32_t v) {
    return (v + 7u) & ~7u;
}

static int ensure_mem(uint32_t end_byte) {
    uint32_t cur_pages = (uint32_t)__builtin_wasm_memory_size(0);
    uint32_t cur_bytes = cur_pages << 16;
    if (end_byte <= cur_bytes) {
        return 1;
    }
    uint32_t needed_pages = ((end_byte - cur_bytes) + 65535u) >> 16;
    /* Grow by at least 25% or needed_pages to amortize memory.grow calls */
    uint32_t grow_pages = cur_pages >> 2;
    if (grow_pages < needed_pages) {
        grow_pages = needed_pages;
    }
    if (grow_pages < 4u) {
        grow_pages = 4u;
    }
    if (__builtin_wasm_memory_grow(0, (int)grow_pages) < 0) {
        /* Fallback to exact needed pages */
        if (grow_pages != needed_pages &&
            __builtin_wasm_memory_grow(0, (int)needed_pages) >= 0) {
            return 1;
        }
        return 0;
    }
    return 1;
}

__attribute__((export_name("stroke_begin")))
uint32_t stroke_begin(uint32_t input_bytes) {
    g_arena_base = align8((uint32_t)(uintptr_t)&__heap_base);
    g_arena_end = align8(g_arena_base + input_bytes);
    g_out_ptr = 0;
    g_out_len = 0;
    g_idx_ptr = 0;
    if (!ensure_mem(g_arena_end)) {
        return 0;
    }
    return g_arena_base;
}

__attribute__((export_name("stroke_get_out_ptr")))
uint32_t stroke_get_out_ptr(void) {
    return g_out_ptr;
}

__attribute__((export_name("stroke_get_out_len")))
uint32_t stroke_get_out_len(void) {
    return g_out_len;
}

__attribute__((export_name("stroke_get_idx_ptr")))
uint32_t stroke_get_idx_ptr(void) {
    return g_idx_ptr;
}

/* ============================================================================
 * 1. LineElements stroke tessellator (GraphicsFactoryStrokes.fillLineElements)
 * ============================================================================ */

typedef struct {
    uint32_t offset;       /* index into coords double[] */
    uint32_t count;        /* number of doubles (2 * num_points) */
    double half_thickness;
} ContourLineMeta;

__attribute__((export_name("stroke_tesselate_lines")))
uint32_t stroke_tesselate_lines(
    uint32_t coords_ptr,
    uint32_t meta_ptr,
    uint32_t num_contours,
    uint32_t dimension,
    double eps
) {
    const double *coords = (const double *)(uintptr_t)coords_ptr;
    const ContourLineMeta *metas = (const ContourLineMeta *)(uintptr_t)meta_ptr;

    /* Upper bound on number of segments */
    uint32_t max_segs = 0;
    for (uint32_t k = 0; k < num_contours; k++) {
        uint32_t cnt = metas[k].count;
        if (cnt >= 4u) {
            max_segs += (cnt >> 1) - 1u;
        }
    }
    if (max_segs == 0u) {
        g_out_ptr = 0;
        g_out_len = 0;
        g_idx_ptr = 0;
        return 0u;
    }

    /* Each segment -> 4 vertices, each vertex has (dimension*2 + 1) floats
     * (interleaved positions + thickness matching LineElements concatenatedBuffer)
     * plus 6 uint16 indices. */
    uint32_t pos_dim = dimension * 2u;
    uint32_t stride_floats = pos_dim + 1u;
    uint32_t vert_bytes = max_segs * 4u * stride_floats * 4u;
    uint32_t idx_bytes = max_segs * 6u * 2u;

    uint32_t verts_off = align8(g_arena_end);
    uint32_t idx_off = align8(verts_off + vert_bytes);
    if (!ensure_mem(idx_off + idx_bytes)) {
        return STROKE_OOM;
    }

    float *vout = (float *)(uintptr_t)verts_off;
    uint16_t *iout = (uint16_t *)(uintptr_t)idx_off;
    uint32_t seg_count = 0u;

    for (uint32_t k = 0; k < num_contours; k++) {
        uint32_t cnt = metas[k].count;
        if (cnt < 4u) continue;
        const double *data = coords + metas[k].offset;
        float t = (float)metas[k].half_thickness;
        float nt = -t;

        double prev_x = data[0];
        double prev_y = data[1];

        for (uint32_t i = 2u; i < cnt; i += 2u) {
            double end_x = data[i];
            double end_y = data[i + 1u];

            double dx = end_x - prev_x;
            if (dx < 0.0) dx = -dx;
            double dy = end_y - prev_y;
            if (dy < 0.0) dy = -dy;

            if (!((dx + dy) < eps)) {
                float ax = (float)prev_x;
                float ay = (float)prev_y;
                float bx = (float)end_x;
                float by = (float)end_y;

                if (dimension == 3u) {
                    /* v0: (ax, ay, 0, bx, by, 0, +t) */
                    vout[0] = ax; vout[1] = ay; vout[2] = 0.0f;
                    vout[3] = bx; vout[4] = by; vout[5] = 0.0f;
                    vout[6] = t;
                    /* v1: (bx, by, 0, ax, ay, 0, -t) */
                    vout[7] = bx; vout[8] = by; vout[9] = 0.0f;
                    vout[10] = ax; vout[11] = ay; vout[12] = 0.0f;
                    vout[13] = nt;
                    /* v2: (ax, ay, 0, bx, by, 0, -t) */
                    vout[14] = ax; vout[15] = ay; vout[16] = 0.0f;
                    vout[17] = bx; vout[18] = by; vout[19] = 0.0f;
                    vout[20] = nt;
                    /* v3: (bx, by, 0, ax, ay, 0, +t) */
                    vout[21] = bx; vout[22] = by; vout[23] = 0.0f;
                    vout[24] = ax; vout[25] = ay; vout[26] = 0.0f;
                    vout[27] = t;
                    vout += 28;
                } else {
                    /* dimension == 2 */
                    /* v0: (ax, ay, bx, by, +t) */
                    vout[0] = ax; vout[1] = ay; vout[2] = bx; vout[3] = by; vout[4] = t;
                    /* v1: (bx, by, ax, ay, -t) */
                    vout[5] = bx; vout[6] = by; vout[7] = ax; vout[8] = ay; vout[9] = nt;
                    /* v2: (ax, ay, bx, by, -t) */
                    vout[10] = ax; vout[11] = ay; vout[12] = bx; vout[13] = by; vout[14] = nt;
                    /* v3: (bx, by, ax, ay, +t) */
                    vout[15] = bx; vout[16] = by; vout[17] = ax; vout[18] = ay; vout[19] = t;
                    vout += 20;
                }

                uint16_t o = (uint16_t)(seg_count * 4u);
                iout[0] = o;
                iout[1] = (uint16_t)(o + 1u);
                iout[2] = (uint16_t)(o + 2u);
                iout[3] = (uint16_t)(o + 3u);
                iout[4] = (uint16_t)(o + 2u);
                iout[5] = (uint16_t)(o + 1u);
                iout += 6;

                seg_count++;
            }

            prev_x = end_x;
            prev_y = end_y;
        }
    }

    g_out_ptr = verts_off;
    g_out_len = seg_count;
    g_idx_ptr = idx_off;
    return seg_count;
}

/* ============================================================================
 * 2. TriangleElements stroke tessellator (GraphicsFactoryStrokes.getTriangleElements)
 * ============================================================================ */

typedef struct {
    uint32_t offset;       /* index into coords double[] */
    uint32_t count;        /* number of doubles (2 * num_points) */
    uint32_t capstyle;
    uint32_t jointstyle;
    double half_thickness;
    double miter_limit;
} ContourTriMeta;

static uint32_t g_tri_base = 0;
static uint32_t g_tri_count = 0;
static uint32_t g_tri_cap = 0;
static int g_tri_oom = 0;

static inline int tri_reserve(uint32_t extra) {
    uint32_t need = g_tri_count + extra;
    if (need <= g_tri_cap) return 1;
    uint32_t new_cap = g_tri_cap ? (g_tri_cap * 2u) : 1024u;
    if (new_cap < need) new_cap = need;
    if (!ensure_mem(g_tri_base + new_cap * 4u)) {
        g_tri_oom = 1;
        return 0;
    }
    g_tri_cap = new_cap;
    return 1;
}

static inline void emit_tri6(double x0, double y0, double x1, double y1, double x2, double y2) {
    if (!tri_reserve(6u)) return;
    float *p = ((float *)(uintptr_t)g_tri_base) + g_tri_count;
    p[0] = (float)x0; p[1] = (float)y0;
    p[2] = (float)x1; p[3] = (float)y1;
    p[4] = (float)x2; p[5] = (float)y2;
    g_tri_count += 6u;
}

static inline int is_clockwise_xy(
    double p1x, double p1y, double p2x, double p2y, double p3x, double p3y
) {
    double num = (p1x - p2x) * (p3y - p2y) - (p1y - p2y) * (p3x - p2x);
    return (num < 0.0) ? 0 : 1;
}

static inline void add_triangle(
    double sx, double sy,
    double cx, double cy,
    double ex, double ey,
    int tri_type,
    uint32_t curves
) {
    if (is_clockwise_xy(sx, sy, cx, cy, ex, ey)) {
        double tx = sx, ty = sy;
        sx = ex; sy = ey;
        ex = tx; ey = ty;
    }
    if (!curves) {
        emit_tri6(sx, sy, cx, cy, ex, ey);
        return;
    }
    if (!tri_reserve(9u)) return;
    float *p = ((float *)(uintptr_t)g_tri_base) + g_tri_count;
    p[0] = (float)sx; p[1] = (float)sy;
    p[3] = (float)cx; p[4] = (float)cy;
    p[6] = (float)ex; p[7] = (float)ey;
    if (tri_type == 0) {
        p[2] = CURVE_FLAT_0;
        p[5] = CURVE_FLAT_0;
        p[8] = CURVE_FLAT_0;
    } else if (tri_type < 0) {
        p[2] = CURVE_NEG_0;
        p[5] = CURVE_NEG_1;
        p[8] = CURVE_NEG_2;
    } else {
        p[2] = CURVE_POS_0;
        p[5] = CURVE_POS_1;
        p[8] = CURVE_POS_2;
    }
    g_tri_count += 9u;
}

static void tesselate_curve_filled(
    double startx, double starty,
    double cx, double cy,
    double endx, double endy,
    uint32_t iteration_cnt,
    uint32_t max_iterations
) {
    double c1x = (startx + cx) * 0.5;
    double c1y = (starty + cy) * 0.5;
    double c2x = (cx + endx) * 0.5;
    double c2y = (cy + endy) * 0.5;
    double ax = (c1x + c2x) * 0.5;
    double ay = (c1y + c2y) * 0.5;

    if (iteration_cnt >= max_iterations) {
        emit_tri6(startx, starty, ax, ay, endx, endy);
        return;
    }

    double diff_x = endx - startx;
    double diff_y = endy - starty;
    double len_sq = diff_x * diff_x + diff_y * diff_y;
    if (len_sq < 1.0) {
        emit_tri6(startx, starty, ax, ay, endx, endy);
        return;
    }

    double angle_1 = atan2(cy - starty, cx - startx) * RAD_TO_DEG;
    double angle_2 = atan2(endy - cy, endx - cx) * RAD_TO_DEG;
    double angle_delta = angle_2 - angle_1;
    while (angle_delta > 180.0) angle_delta -= 360.0;
    while (angle_delta < -180.0) angle_delta += 360.0;
    if (angle_delta < 0.0) angle_delta = -angle_delta;

    if (angle_delta <= 1.0) {
        emit_tri6(startx, starty, ax, ay, endx, endy);
        return;
    }

    emit_tri6(startx, starty, ax, ay, endx, endy);
    iteration_cnt++;
    tesselate_curve_filled(startx, starty, c1x, c1y, ax, ay, iteration_cnt, max_iterations);
    tesselate_curve_filled(ax, ay, c2x, c2y, endx, endy, iteration_cnt, max_iterations);
}

static void create_cap(
    double startx, double starty,
    double start_le_x, double start_le_y,
    double start_ri_x, double start_ri_y,
    double dir_x, double dir_y,
    uint32_t capstyle,
    double cap_pos,
    double thickness_x, double thickness_y,
    uint32_t curves,
    uint32_t max_curve_iters
) {
    dir_x *= cap_pos;
    dir_y *= cap_pos;
    if (capstyle == CAPS_ROUND) {
        double end_x = startx + (dir_x * thickness_x);
        double end_y = starty + (dir_y * thickness_y);
        double tmp1_x = start_le_x + (dir_x * thickness_x);
        double tmp1_y = start_le_y + (dir_y * thickness_y);
        double tmp2_x = start_ri_x + (dir_x * thickness_x);
        double tmp2_y = start_ri_y + (dir_y * thickness_y);

        tesselate_curve_filled(start_le_x, start_le_y, tmp1_x, tmp1_y, end_x, end_y, 0u, max_curve_iters);
        tesselate_curve_filled(end_x, end_y, tmp2_x, tmp2_y, start_ri_x, start_ri_y, 0u, max_curve_iters);
        add_triangle(start_le_x, start_le_y, end_x, end_y, start_ri_x, start_ri_y, -1, curves);
    } else if (capstyle == CAPS_SQUARE) {
        double tmp1_x = start_le_x + (dir_x * thickness_x);
        double tmp1_y = start_le_y + (dir_y * thickness_y);
        double tmp2_x = start_ri_x + (dir_x * thickness_x);
        double tmp2_y = start_ri_y + (dir_y * thickness_y);

        add_triangle(tmp2_x, tmp2_y, tmp1_x, tmp1_y, start_le_x, start_le_y, 0, curves);
        add_triangle(tmp2_x, tmp2_y, start_le_x, start_le_y, start_ri_x, start_ri_y, 0, curves);
    }
}

/* Match Point.normalize(), which stores components in a Float32Array */
static inline void normalize2d(double *x, double *y) {
    double vx = (float)*x;
    double vy = (float)*y;
    double len = sqrt(vx * vx + vy * vy);
    if ((vx != 0.0 || vy != 0.0) && len != 0.0 && len == len) {
        double inv = 1.0 / len;
        vx = (float)(vx * inv);
        vy = (float)(vy * inv);
    }
    *x = vx;
    *y = vy;
}

__attribute__((export_name("stroke_tesselate_triangles")))
uint32_t stroke_tesselate_triangles(
    uint32_t coords_ptr,
    uint32_t meta_ptr,
    uint32_t num_contours,
    uint32_t curves,
    uint32_t max_curve_iters
) {
    const double *coords = (const double *)(uintptr_t)coords_ptr;
    const ContourTriMeta *metas = (const ContourTriMeta *)(uintptr_t)meta_ptr;

    /* Find maximum contour size for scratch new_cmds / new_pnts buffers */
    uint32_t max_pts = 0u;
    for (uint32_t k = 0; k < num_contours; k++) {
        uint32_t pts = metas[k].count >> 1;
        if (pts > max_pts) max_pts = pts;
    }
    if (max_pts < 2u) {
        g_out_ptr = 0;
        g_out_len = 0;
        return 0u;
    }

    uint32_t max_cmds = max_pts * 2u + 4u;
    uint32_t max_pnts = max_pts * 16u + 16u;

    uint32_t cmds_off = align8(g_arena_end);
    uint32_t pnts_off = align8(cmds_off + max_cmds);
    uint32_t tri_off = align8(pnts_off + max_pnts * 8u);

    if (!ensure_mem(tri_off + 4096u)) {
        return STROKE_OOM;
    }

    uint8_t *new_cmds = (uint8_t *)(uintptr_t)cmds_off;
    double *new_pnts = (double *)(uintptr_t)pnts_off;

    g_tri_base = tri_off;
    g_tri_count = 0u;
    g_tri_cap = 1024u;
    g_tri_oom = 0;

    /* Persistent across contours, matching GraphicsFactoryStrokes.getTriangleElements */
    double last_dir_vec_x = 0.0;
    double last_dir_vec_y = 0.0;
    double last_direction = 0.0;

    for (uint32_t k = 0; k < num_contours; k++) {
        uint32_t data_len = metas[k].count;
        if (data_len < 4u) continue;

        const double *data = coords + metas[k].offset;
        double half_thickness_x = metas[k].half_thickness;
        double half_thickness_y = metas[k].half_thickness;
        uint32_t jointstyle = metas[k].jointstyle;
        uint32_t capstyle = metas[k].capstyle;
        double miter_limit = metas[k].miter_limit;

        int closed = 1;
        if ((data[0] != data[data_len - 2u]) || (data[1] != data[data_len - 1u])) {
            closed = 0;
        } else {
            last_dir_vec_x = data[data_len - 2u] - data[data_len - 4u];
            last_dir_vec_y = data[data_len - 1u] - data[data_len - 3u];
            normalize2d(&last_dir_vec_x, &last_dir_vec_y);
            last_direction = atan2(last_dir_vec_y, last_dir_vec_x) * RAD_TO_DEG;
        }

        double prev_x = data[0];
        double prev_y = data[1];

        uint32_t new_cmds_cnt = 0u;
        uint32_t new_pnts_cnt = 0u;

        double prev_normal_x = -last_dir_vec_y;
        double prev_normal_y = last_dir_vec_x;

        for (uint32_t i = 2u; i < data_len; i += 2u) {
            double end_x = data[i];
            double end_y = data[i + 1u];

            if ((end_x != prev_x) || (end_y != prev_y)) {
                double tmp_dir_x = end_x - prev_x;
                double tmp_dir_y = end_y - prev_y;
                normalize2d(&tmp_dir_x, &tmp_dir_y);
                double new_dir = atan2(tmp_dir_y, tmp_dir_x) * RAD_TO_DEG;

                double dir_delta = new_dir - last_direction;
                if (dir_delta > 180.0) dir_delta -= 360.0;
                if (dir_delta < -180.0) dir_delta += 360.0;
                last_direction = new_dir;

                double tmp_pt_x = -tmp_dir_y;
                double tmp_pt_y = tmp_dir_x;

                double right_pt_x = prev_x + (tmp_pt_x * half_thickness_x);
                double right_pt_y = prev_y + (tmp_pt_y * half_thickness_y);
                double left_pt_x = prev_x - (tmp_pt_x * half_thickness_x);
                double left_pt_y = prev_y - (tmp_pt_y * half_thickness_y);

                int add_segment = 0;
                if ((i == 2u) && (!closed)) {
                    add_segment = 1;
                } else {
                    double half_angle = 180.0 - dir_delta;
                    if (dir_delta < 0.0) {
                        half_angle = -180.0 - dir_delta;
                    }
                    double abs_dd = fabs(dir_delta);

                    if ((dir_delta == 0.0) || (abs_dd == 180.0)) {
                        add_segment = (i == 2u) ? 1 : 0;
                    } else if (fabs(half_angle) < 5.0) {
                        add_segment = 1;
                    } else {
                        add_segment = 1;
                        half_angle = half_angle * -0.5 * DEG_TO_RAD;

                        double ch = cos(half_angle);
                        double sh = sin(half_angle);
                        double tmp_pt2_x = tmp_dir_x * ch + tmp_dir_y * sh;
                        double tmp_pt2_y = tmp_dir_y * ch - tmp_dir_x * sh;
                        normalize2d(&tmp_pt2_x, &tmp_pt2_y);

                        double distance_x, distance_y;
                        if (abs_dd <= 1.0 || abs_dd >= 359.0 || (abs_dd >= 179.0 && abs_dd <= 181.0)) {
                            distance_x = (dir_delta < 0.0) ? half_thickness_x : -half_thickness_x;
                            distance_y = (dir_delta < 0.0) ? half_thickness_y : -half_thickness_y;
                        } else {
                            distance_x = half_thickness_x / sh;
                            distance_y = half_thickness_y / sh;
                        }

                        double right_merged_x = prev_x - (tmp_pt2_x * distance_x);
                        double right_merged_y = prev_y - (tmp_pt2_y * distance_y);
                        double left_merged_x = prev_x + (tmp_pt2_x * distance_x);
                        double left_merged_y = prev_y + (tmp_pt2_y * distance_y);

                        double left_contour_x = 0.0, left_contour_y = 0.0;
                        double left_contour_prev_x = 0.0, left_contour_prev_y = 0.0;
                        double right_contour_x = 0.0, right_contour_y = 0.0;
                        double right_contour_prev_x = 0.0, right_contour_prev_y = 0.0;

                        if (dir_delta > 0.0) {
                            left_contour_x = prev_x - (tmp_pt_x * half_thickness_x);
                            left_contour_y = prev_y - (tmp_pt_y * half_thickness_y);
                            left_contour_prev_x = prev_x - (prev_normal_x * half_thickness_x);
                            left_contour_prev_y = prev_y - (prev_normal_y * half_thickness_y);
                            right_pt_x = right_merged_x;
                            right_pt_y = right_merged_y;
                            left_pt_x = left_contour_x;
                            left_pt_y = left_contour_y;
                        } else {
                            right_contour_x = prev_x + (tmp_pt_x * half_thickness_x);
                            right_contour_y = prev_y + (tmp_pt_y * half_thickness_y);
                            right_contour_prev_x = prev_x + (prev_normal_x * half_thickness_x);
                            right_contour_prev_y = prev_y + (prev_normal_y * half_thickness_y);
                            left_pt_x = left_merged_x;
                            left_pt_y = left_merged_y;
                            right_pt_x = right_contour_x;
                            right_pt_y = right_contour_y;
                        }

                        int add_joints = 1;
                        if (jointstyle == JOINT_MITER) {
                            double dist_miter = sqrt(
                                (distance_x * distance_x + distance_y * distance_y) /
                                (half_thickness_x * half_thickness_x + half_thickness_y * half_thickness_y) - 1.0
                            );
                            if (dist_miter <= miter_limit) {
                                add_joints = 0;
                                left_pt_x = left_merged_x;
                                left_pt_y = left_merged_y;
                                right_pt_x = right_merged_x;
                                right_pt_y = right_merged_y;
                            } else {
                                double tmp_pt3_x = -prev_normal_y;
                                double tmp_pt3_y = prev_normal_x;
                                double ml_x = miter_limit * half_thickness_x;
                                double ml_y = miter_limit * half_thickness_y;
                                if (dir_delta > 0.0) {
                                    left_contour_x -= tmp_dir_x * ml_x;
                                    left_contour_y -= tmp_dir_y * ml_y;
                                    left_contour_prev_x -= tmp_pt3_x * ml_x;
                                    left_contour_prev_y -= tmp_pt3_y * ml_y;
                                } else {
                                    right_contour_x -= tmp_dir_x * ml_x;
                                    right_contour_y -= tmp_dir_y * ml_y;
                                    right_contour_prev_x -= tmp_pt3_x * ml_x;
                                    right_contour_prev_y -= tmp_pt3_y * ml_y;
                                }
                            }
                        }

                        if (add_joints) {
                            new_cmds[new_cmds_cnt++] = (jointstyle != JOINT_ROUND)
                                ? CMD_BUILD_JOINT
                                : CMD_BUILD_ROUND_JOINT;

                            if (dir_delta > 0.0) {
                                new_pnts[new_pnts_cnt++] = right_merged_x;
                                new_pnts[new_pnts_cnt++] = right_merged_y;
                                new_pnts[new_pnts_cnt++] = left_contour_prev_x;
                                new_pnts[new_pnts_cnt++] = left_contour_prev_y;
                                new_pnts[new_pnts_cnt++] = left_contour_x;
                                new_pnts[new_pnts_cnt++] = left_contour_y;
                            } else {
                                new_pnts[new_pnts_cnt++] = right_contour_prev_x;
                                new_pnts[new_pnts_cnt++] = right_contour_prev_y;
                                new_pnts[new_pnts_cnt++] = left_merged_x;
                                new_pnts[new_pnts_cnt++] = left_merged_y;
                                new_pnts[new_pnts_cnt++] = right_contour_x;
                                new_pnts[new_pnts_cnt++] = right_contour_y;
                            }

                            if (jointstyle == JOINT_ROUND) {
                                new_pnts[new_pnts_cnt++] = prev_x - (tmp_pt2_x * fabs(half_thickness_x));
                                new_pnts[new_pnts_cnt++] = prev_y - (tmp_pt2_y * fabs(half_thickness_y));
                                if (dir_delta > 0.0) {
                                    new_pnts[new_pnts_cnt++] = left_contour_prev_x;
                                    new_pnts[new_pnts_cnt++] = left_contour_prev_y;
                                    new_pnts[new_pnts_cnt++] = left_contour_x;
                                    new_pnts[new_pnts_cnt++] = left_contour_y;
                                } else {
                                    new_pnts[new_pnts_cnt++] = right_contour_prev_x;
                                    new_pnts[new_pnts_cnt++] = right_contour_prev_y;
                                    new_pnts[new_pnts_cnt++] = right_contour_x;
                                    new_pnts[new_pnts_cnt++] = right_contour_y;
                                }
                            }
                        }
                    }
                }

                prev_normal_x = tmp_pt_x;
                prev_normal_y = tmp_pt_y;

                if (add_segment) {
                    new_cmds[new_cmds_cnt++] = CMD_LINE_TO;
                    new_pnts[new_pnts_cnt++] = right_pt_x;
                    new_pnts[new_pnts_cnt++] = right_pt_y;
                    new_pnts[new_pnts_cnt++] = left_pt_x;
                    new_pnts[new_pnts_cnt++] = left_pt_y;
                }

                prev_x = end_x;
                prev_y = end_y;

                if (i == data_len - 2u) {
                    new_cmds[new_cmds_cnt++] = CMD_NO_OP;
                    if (!closed) {
                        new_pnts[new_pnts_cnt++] = prev_x + (tmp_pt_x * half_thickness_x);
                        new_pnts[new_pnts_cnt++] = prev_y + (tmp_pt_y * half_thickness_y);
                        new_pnts[new_pnts_cnt++] = prev_x - (tmp_pt_x * half_thickness_x);
                        new_pnts[new_pnts_cnt++] = prev_y - (tmp_pt_y * half_thickness_y);
                    } else {
                        for (uint32_t j = 0u; j < 4u; j++) {
                            double v = (new_pnts_cnt > j) ? new_pnts[j] : NAN;
                            new_pnts[new_pnts_cnt++] = v;
                        }
                    }
                }
            }
        }

        /* Match TS reads past the end of the point array */
        for (uint32_t j = 0u; j < 4u; j++) {
            new_pnts[new_pnts_cnt + j] = NAN;
        }

        uint32_t pc = 0u;
        for (uint32_t ci = 0u; ci < new_cmds_cnt; ci++) {
            uint8_t cmd = new_cmds[ci];
            if (cmd == CMD_LINE_TO) {
                double sr_x = new_pnts[pc++];
                double sr_y = new_pnts[pc++];
                double sl_x = new_pnts[pc++];
                double sl_y = new_pnts[pc++];
                double er_x = new_pnts[pc];
                double er_y = new_pnts[pc + 1u];
                double el_x = new_pnts[pc + 2u];
                double el_y = new_pnts[pc + 3u];
                add_triangle(sr_x, sr_y, er_x, er_y, sl_x, sl_y, 0, curves);
                add_triangle(sl_x, sl_y, er_x, er_y, el_x, el_y, 0, curves);
            } else if (cmd >= CMD_BUILD_JOINT) {
                double er_x = new_pnts[pc++];
                double er_y = new_pnts[pc++];
                double sr_x = new_pnts[pc++];
                double sr_y = new_pnts[pc++];
                double sl_x = new_pnts[pc++];
                double sl_y = new_pnts[pc++];
                add_triangle(sr_x, sr_y, sl_x, sl_y, er_x, er_y, 0, curves);

                if (cmd == CMD_BUILD_ROUND_JOINT) {
                    double el_x = new_pnts[pc++];
                    double el_y = new_pnts[pc++];
                    sr_x = new_pnts[pc++];
                    sr_y = new_pnts[pc++];
                    sl_x = new_pnts[pc++];
                    sl_y = new_pnts[pc++];
                    tesselate_curve_filled(sr_x, sr_y, el_x, el_y, sl_x, sl_y, 0u, max_curve_iters);
                }
            }
        }

        if (!closed && new_pnts_cnt >= 4u) {
            last_dir_vec_x = data[2] - data[0];
            last_dir_vec_y = data[3] - data[1];
            normalize2d(&last_dir_vec_x, &last_dir_vec_y);
            create_cap(
                data[0], data[1],
                new_pnts[0], new_pnts[1],
                new_pnts[2], new_pnts[3],
                last_dir_vec_x, last_dir_vec_y,
                capstyle, -1.0,
                half_thickness_x, half_thickness_y,
                curves, max_curve_iters
            );

            last_dir_vec_x = data[data_len - 2u] - data[data_len - 4u];
            last_dir_vec_y = data[data_len - 1u] - data[data_len - 3u];
            normalize2d(&last_dir_vec_x, &last_dir_vec_y);
            create_cap(
                data[data_len - 2u], data[data_len - 1u],
                new_pnts[new_pnts_cnt - 4u], new_pnts[new_pnts_cnt - 3u],
                new_pnts[new_pnts_cnt - 2u], new_pnts[new_pnts_cnt - 1u],
                last_dir_vec_x, last_dir_vec_y,
                capstyle, 1.0,
                half_thickness_x, half_thickness_y,
                curves, max_curve_iters
            );
        }
    }

    if (g_tri_oom) {
        g_out_ptr = 0;
        g_out_len = 0;
        return STROKE_OOM;
    }

    g_out_ptr = g_tri_base;
    g_out_len = g_tri_count;
    return g_tri_count;
}
