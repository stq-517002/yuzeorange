/**
 * 鱼沢Orange 音声按钮站 · Cloudflare Worker + D1 播放统计后端
 *
 * 绑定要求：在 Cloudflare Worker 设置中添加一个 D1 数据库绑定，变量名填：DB
 * 免费额度：每天 500 万次读取 + 10 万次写入，个人音声站永久够用。
 */

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400"
};

let tableInitialized = false;

async function ensureTable(db) {
    if (tableInitialized) return;
    await db.prepare(
        "CREATE TABLE IF NOT EXISTS play_counts (id TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)"
    ).run();
    tableInitialized = true;
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...CORS_HEADERS,
            ...extraHeaders
        }
    });
}

function isValidKey(id) {
    return typeof id === "string" && /^[a-zA-Z0-9_:-]{1,80}$/.test(id);
}

export default {
    async fetch(request, env) {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }

        if (!env.DB) {
            return jsonResponse({ ok: false, error: "D1 database binding 'DB' is not configured." }, 500);
        }

        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "") || "/";

        try {
            await ensureTable(env.DB);

            // GET / 或 GET /stats -> 获取全站总播放数 + 每个按钮的播放数
            if (request.method === "GET" && (path === "/" || path === "/stats")) {
                const { results } = await env.DB.prepare(
                    "SELECT id, count FROM play_counts WHERE count > 0"
                ).all();

                const counts = {};
                let total = 0;
                for (const row of results || []) {
                    const c = Number(row.count) || 0;
                    counts[row.id] = c;
                    total += c;
                }

                return jsonResponse(
                    { ok: true, total, counts },
                    200,
                    { "Cache-Control": "no-store" }
                );
            }

            // POST /hit -> 记录一次或多次播放
            if (request.method === "POST" && path === "/hit") {
                let body = {};
                try {
                    body = await request.json();
                } catch (_) {
                    return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
                }

                const rawIds = Array.isArray(body.ids)
                    ? body.ids
                    : (body.id ? [body.id] : []);

                const validIds = rawIds.filter(isValidKey).slice(0, 20);
                if (validIds.length === 0) {
                    return jsonResponse({ ok: false, error: "Missing or invalid id" }, 400);
                }

                // 合并同一次批量请求中的重复 ID，减少写入次数
                const incMap = new Map();
                for (const id of validIds) {
                    incMap.set(id, (incMap.get(id) || 0) + 1);
                }

                const statements = [];
                for (const [id, delta] of incMap.entries()) {
                    statements.push(
                        env.DB.prepare(
                            "INSERT INTO play_counts (id, count) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET count = count + excluded.count"
                        ).bind(id, delta)
                    );
                }

                await env.DB.batch(statements);

                // 返回更新后的单个计数和全站总计
                const updated = {};
                const keys = [...incMap.keys()];
                const placeholders = keys.map(() => "?").join(",");
                const { results } = await env.DB.prepare(
                    `SELECT id, count FROM play_counts WHERE id IN (${placeholders})`
                ).bind(...keys).all();

                for (const row of results || []) {
                    updated[row.id] = Number(row.count) || 0;
                }

                const totalRow = await env.DB.prepare(
                    "SELECT COALESCE(SUM(count), 0) AS total FROM play_counts"
                ).first();

                return jsonResponse({
                    ok: true,
                    total: Number(totalRow?.total) || 0,
                    updated
                });
            }

            return jsonResponse({ ok: false, error: "Not Found" }, 404);
        } catch (err) {
            return jsonResponse({ ok: false, error: err?.message || "Internal Error" }, 500);
        }
    }
};
