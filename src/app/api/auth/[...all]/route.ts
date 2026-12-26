import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth-server";

const handler = toNextJsHandler(auth);

export const GET = handler.GET;

export async function POST(request: Request): Promise<Response> {
  const response = await handler.POST(request);
  if (new URL(request.url).pathname.endsWith("/sign-out") && response.ok) {
    const headers = new Headers(response.headers);
    headers.set("Clear-Site-Data", '"cache"');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return response;
}
