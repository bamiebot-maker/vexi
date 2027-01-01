import { handleProxyRequest } from "../src/server/proxy";

export const config = { runtime: "edge" };

export default async function handler(request: Request): Promise<Response> {
  return handleProxyRequest(request, {
    backendUrl: process.env.VEXI_BACKEND_URL ?? "",
    webhookSecret: process.env.VEXI_WEBHOOK_SECRET,
  });
}
