interface Env {
  ASSETS: Fetcher;
  AUDIO: R2Bucket;
  DB: D1Database;
  MODAL_PROXY_KEY: string;
  MODAL_PROXY_SECRET: string;
  MODAL_API_URL: string;
  AUDIO_TRANSFER_SECRET: string;
}
const json = (value: unknown, status = 200) => Response.json(value, { status });
const key = (id: string, path: string) => `projects/${id}/${path}`;

async function modalJob(env: Env, path: string, input?: unknown) {
  const response = await fetch(
    `${env.MODAL_API_URL.replace(/\/$/, "")}/${path}`,
    {
      method: input ? "POST" : "GET",
      headers: {
        "Modal-Key": env.MODAL_PROXY_KEY,
        "Modal-Secret": env.MODAL_PROXY_SECRET,
        "Content-Type": "application/json",
      },
      body: input ? JSON.stringify({ input }) : undefined,
    },
  );
  if (!response.ok) throw Error(`Modal returned HTTP ${response.status}`);
  return response.json<{
    id: string;
    status: string;
    output?: unknown;
    error?: string;
  }>();
}

async function transferSignature(env: Env, id: string, expires: string) {
  const encoder = new TextEncoder();
  const secret = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.AUDIO_TRANSFER_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return { secret, message: encoder.encode(id + ":" + expires) };
}

async function submit(
  env: Env,
  origin: string,
  input: { id: string; action: string; [key: string]: unknown },
) {
  if (!env.AUDIO_TRANSFER_SECRET)
    throw Error("Audio transfer is not configured");
  const expires = String(Date.now() + 2 * 3600 * 1000);
  const { secret, message } = await transferSignature(env, input.id, expires);
  const signature = btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.sign("HMAC", secret, message)),
    ),
  );
  const query = new URLSearchParams({ expires, signature });
  const transfer = origin + "/api/transfer/" + input.id;
  const job = await modalJob(env, "run", {
    ...input,
    transfer,
    transferQuery: query.toString(),
  });
  await env.DB.prepare("INSERT INTO jobs(id) VALUES(?)").bind(job.id).run();
  return json({ jobId: job.id }, 202);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname: path, origin } = url;
    const { method } = request;
    const relay = path.match(
      /^\/api\/transfer\/([a-f0-9]{32})\/(assets\/[a-f0-9]{32}\.wav|exports\/[a-f0-9]{32}\.(?:wav|mp3)|uploads\/[a-f0-9-]{36})$/,
    );
    if (relay) {
      const [, id, file] = relay;
      const expires = url.searchParams.get("expires") ?? "";
      const signature = url.searchParams.get("signature") ?? "";
      if (
        !env.AUDIO_TRANSFER_SECRET ||
        !/^\d{13}$/.test(expires) ||
        Number(expires) <= Date.now() ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature)
      )
        return json({ detail: "Invalid transfer authorization" }, 403);
      const { secret, message } = await transferSignature(env, id, expires);
      if (
        !(await crypto.subtle.verify(
          "HMAC",
          secret,
          Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)),
          message,
        ))
      )
        return json({ detail: "Invalid transfer authorization" }, 403);
      const objectKey = key(id, file);
      if (method === "GET" && !file.startsWith("exports/")) {
        const object = await env.AUDIO.get(objectKey);
        return object
          ? new Response(object.body, {
              headers: {
                "Content-Length": String(object.size),
                "Cache-Control": "no-store",
              },
            })
          : json({ detail: "File not found" }, 404);
      }
      if (method === "PUT" && !file.startsWith("uploads/") && request.body) {
        const length = Number(request.headers.get("Content-Length"));
        if (!Number.isSafeInteger(length) || length <= 0)
          return json({ detail: "Content-Length required" }, 411);
        const stream = new FixedLengthStream(length);
        await Promise.all([
          request.body.pipeTo(stream.writable),
          env.AUDIO.put(objectKey, stream.readable),
        ]);
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE" && file.startsWith("uploads/")) {
        await env.AUDIO.delete(objectKey);
        return new Response(null, { status: 204 });
      }
      return json({ detail: "Method not allowed" }, 405);
    }
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (
      !["GET", "HEAD"].includes(method) &&
      request.headers.get("Origin") !== origin
    )
      return json({ detail: "Invalid origin" }, 403);
    try {
      if (path === "/api/plugins")
        return method === "GET"
          ? json([])
          : json({ detail: "Native plugins are available in local mode" }, 400);
      if (path === "/api/projects" && method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT id,name FROM projects ORDER BY updated_at DESC",
        ).all();
        return json(results);
      }
      if (path === "/api/projects" && method === "POST") {
        const p = await request.json<Record<string, unknown>>();
        p.id = crypto.randomUUID().replaceAll("-", "");
        await env.DB.prepare("INSERT INTO projects VALUES(?,?,?,?)")
          .bind(p.id, p.name || "Untitled", JSON.stringify(p), Date.now())
          .run();
        return json(p, 201);
      }
      const status = path.match(/^\/api\/jobs\/([\w-]+)$/);
      if (status && method === "GET") {
        if (
          !(await env.DB.prepare("SELECT id FROM jobs WHERE id=?")
            .bind(status[1])
            .first())
        )
          return json({ detail: "Job not found" }, 404);
        const job = await modalJob(env, "status/" + status[1]);
        if (job.status === "COMPLETED")
          return json({ progress: 100, result: job.output });
        if (["FAILED", "CANCELLED", "TIMED_OUT"].includes(job.status))
          return json({ error: job.error || job.status });
        return json({ progress: job.status === "IN_PROGRESS" ? 30 : 0 });
      }
      const route = path.match(/^\/api\/projects\/([0-9a-f]{32})(?:\/(.*))?$/);
      if (!route) return json({ detail: "Not found" }, 404);
      const [, id, action] = route;
      const row = await env.DB.prepare(
        "SELECT document FROM projects WHERE id=?",
      )
        .bind(id)
        .first<{ document: string }>();
      if (!row) return json({ detail: "Project not found" }, 404);
      if (!action && method === "GET") return json(JSON.parse(row.document));
      if (!action && method === "PUT") {
        const p = await request.json<Record<string, unknown>>();
        p.id = id;
        await env.DB.prepare(
          "UPDATE projects SET name=?,document=?,updated_at=? WHERE id=?",
        )
          .bind(p.name || "Untitled", JSON.stringify(p), Date.now(), id)
          .run();
        return json({ saved: true });
      }
      if (action === "assets" && method === "POST") {
        const file = (await request.formData()).get("file");
        if (
          !(file instanceof File) ||
          !/\.(wav|flac|aiff?|mp3|m4a)$/i.test(file.name)
        )
          return json({ detail: "Unsupported audio" }, 415);
        const inputKey = key(id, "uploads/" + crypto.randomUUID());
        await env.AUDIO.put(inputKey, file);
        try {
          return await submit(env, origin, {
            action: "import",
            id,
            inputKey,
            filename: file.name,
          });
        } catch (error) {
          await env.AUDIO.delete(inputKey);
          throw error;
        }
      }
      if (
        method === "POST" &&
        ["stems", "cleanup", "master", "preview"].includes(action)
      ) {
        return await submit(env, origin, {
          action,
          id,
          payload: await request.json(),
        });
      }
      if (
        ["GET", "HEAD"].includes(method) &&
        /^(assets|exports)\/[\w-]+\.(wav|mp3)$/.test(action)
      ) {
        const objectKey = key(id, action);
        const meta = await env.AUDIO.head(objectKey);
        if (!meta) return json({ detail: "File not found" }, 404);
        const headers = new Headers({
          "Content-Type": action.endsWith(".mp3") ? "audio/mpeg" : "audio/wav",
          "Accept-Ranges": "bytes",
          "Content-Length": String(meta.size),
          "Cache-Control": "private, no-store",
        });
        if (method === "HEAD") return new Response(null, { headers });
        const range = request.headers.get("Range");
        const match = range?.match(/^bytes=(\d+)-(\d*)$/);
        const offset = match ? Number(match[1]) : 0;
        const end = match?.[2]
          ? Math.min(Number(match[2]), meta.size - 1)
          : meta.size - 1;
        if (range && (!match || offset > end))
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${meta.size}` },
          });
        const length = end - offset + 1;
        const obj = await env.AUDIO.get(
          objectKey,
          range ? { range: { offset, length } } : undefined,
        );
        if (!obj) return json({ detail: "File not found" }, 404);
        if (range)
          headers.set("Content-Range", `bytes ${offset}-${end}/${meta.size}`);
        headers.set("Content-Length", String(length));
        return new Response(obj.body, { headers, status: range ? 206 : 200 });
      }
      return json({ detail: "Not found" }, 404);
    } catch (error) {
      return json(
        { detail: error instanceof Error ? error.message : "Request failed" },
        500,
      );
    }
  },
};
