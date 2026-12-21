export interface Account {
  accountId: string;
  displayName: string;
  planType: string;
  status: string;
  primary?: WindowUsage | null;
  secondary?: WindowUsage | null;
}
interface WindowUsage { remainingPercent?: number | null; resetAt?: string | null }

function remaining(window?: WindowUsage | null) {
  if (typeof window?.remainingPercent !== "number") return "—";
  const reset = window.resetAt ? new Date(window.resetAt).toLocaleString(undefined, {dateStyle: "short", timeStyle: "short"}) : "";
  return window.remainingPercent + "%" + (reset ? " until " + reset : "");
}
export function describe(a: Account, index: number) {
  return [index + 1 + ".", a.displayName, a.planType, a.status, "· 5h", remaining(a.primary), "· week", remaining(a.secondary)].join(" ");
}

export function gatewayError(message: string) {
  const start = message.indexOf("{");
  if (start < 0 || !message.includes("502")) return;
  try {
    const body = JSON.parse(message.slice(start));
    if (body?.cloudflare_error !== true || body.status !== 502 || body.error_name !== "origin_bad_gateway") return;
    const wait = Number.isSafeInteger(body.retry_after) && body.retry_after > 0 ? body.retry_after : 60;
    const ray = typeof body.ray_id === "string" && /^[a-f0-9]{12,32}$/i.test(body.ray_id) ? " Ray: " + body.ray_id : "";
    return "Codex LB: Cloudflare gateway error (502). Wait at least " + wait + "s before retrying. " +
      "If the account changed, check /codex-lb-usage and start a new session with /new." + ray;
  } catch { return; }
}
