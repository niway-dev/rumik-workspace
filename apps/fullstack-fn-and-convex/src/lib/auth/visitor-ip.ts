import {
  PROXY_SECRET_HEADER,
  VISITOR_IP_HEADER,
} from "@rumik/convex-api/convex/lib/visitorAddress";

// See docs/features/auth.md.
export function withVisitorIp(request: Request, secret: string | undefined): Request {
  const headers = new Headers(request.headers);
  headers.delete(VISITOR_IP_HEADER);
  headers.delete(PROXY_SECRET_HEADER);
  const address = request.headers.get("cf-connecting-ip");
  const proof = secret?.trim();
  if (address && proof) {
    headers.set(VISITOR_IP_HEADER, address);
    headers.set(PROXY_SECRET_HEADER, proof);
  }
  return new Request(request, { headers });
}
