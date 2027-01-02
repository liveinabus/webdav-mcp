import worker, { type SitesEnvironment } from "./sites-worker.ts";
import { authorizedCaller } from "../mcp/tool-adapter.ts";

/** Owner-private Site setup page. No secret values, no WebDAV requests. */
export default {
  async fetch(request: Request, env: SitesEnvironment): Promise<Response> {
    if (new URL(request.url).pathname !== "/") return worker.fetch(request, env);
    const headers = {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    };
    if (request.method !== "GET") return new Response("Method not allowed", {status:405, headers:{...headers,Allow:"GET"}});
    const caller = request.headers.get("oai-authenticated-user-id");
    if (!authorizedCaller(caller, caller)) return new Response("Sign in to your private Site with ChatGPT.", {status:401,headers});
    return new Response([
      "WebDAV MCP — private validation",
      "",
      "Site-scoped user ID (copy into WEBDAV_ALLOWED_USER_ID in the Site's private runtime settings):",
      caller,
      "",
      "Owner authorization: " + (authorizedCaller(caller,env?.WEBDAV_ALLOWED_USER_ID) ? "configured and matched" : "not configured or not matched"),
      "",
      "Use only the dedicated test root. Configure WebDAV settings privately; never paste them into chat or GitHub.",
      "No WebDAV requests are made by this page.",
    ].join("\n"),{headers});
  },
};
