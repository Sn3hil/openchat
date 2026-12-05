export interface IpSource {
  requestIP(req: Request): { address: string } | null;
}

/**
 * Behind cloudflared every TCP peer is 127.0.0.1, so the real client address is
 * only available from CF-Connecting-IP. That header is spoofable by anyone who
 * can reach the port directly, which is why the server must bind to 127.0.0.1.
 */
export function getClientIp(req: Request, server: IpSource, trustCfHeader: boolean): string {
  if (trustCfHeader) {
    const h = req.headers.get("cf-connecting-ip")?.trim();
    if (h) return h;
  }
  return server.requestIP(req)?.address ?? "unknown";
}
