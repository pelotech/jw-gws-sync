/** Shared shell for the small admin pages (OAuth connect, webapp session) */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Relative redirect: keeps whatever scheme and host the browser used. */
export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

/** Redirect to `path` with a success or error banner. */
export function redirectWith(
  path: string,
  kind: "success" | "error",
  message: string,
): Response {
  return redirect(`${path}?${new URLSearchParams({ [kind]: message })}`);
}

/** An HTML page; `?success=` / `?error=` in `query` become banners. `body` must already be escaped. */
export function htmlPage(
  title: string,
  query: URLSearchParams,
  body: string,
): Response {
  const banner = (kind: "success" | "error") => {
    const text = query.get(kind);
    return text ? `<div class="msg ${kind}">${escapeHtml(text)}</div>` : "";
  };
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f5f5f5; color: #333; padding: 2rem; }
    .container { max-width: 560px; margin: 0 auto; background: #fff; border-radius: 8px; padding: 2rem; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    h1 { font-size: 1.25rem; margin-bottom: 1rem; }
    .msg, .status { padding: 0.75rem 1rem; border-radius: 6px; margin-bottom: 1rem; font-size: 0.9rem; }
    .msg.success, .status.ok { background: #e6f9e6; border: 1px solid #4caf50; }
    .msg.error, .status.missing { background: #fce4e4; border: 1px solid #e53935; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin: 0.75rem 0 0.25rem; }
    input, textarea { width: 100%; padding: 0.5rem; border: 1px solid #ccc; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; }
    textarea { min-height: 5rem; resize: vertical; }
    form { margin-top: 1rem; }
    .btn { display: inline-block; padding: 0.6rem 1.2rem; border: none; border-radius: 6px; font-size: 0.9rem; cursor: pointer; text-decoration: none; color: #fff; background: #1976d2; }
    .btn.danger { background: #e53935; }
    .hint { font-size: 0.8rem; color: #666; margin-top: 1rem; line-height: 1.4; }
  </style>
</head>
<body>
  <div class="container">
    <h1>${escapeHtml(title)}</h1>
    ${banner("success")}${banner("error")}
    ${body}
  </div>
</body>
</html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
