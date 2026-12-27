import type { FetchFn } from "../src/lib/http.js";

export interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: any;
}

type Route = (call: Call) => Response | undefined;

/** A fake fetch that records calls and answers from the first matching route. */
export function mockFetch(...routes: Route[]): { fetch: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (input: any, init: any = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url: new URL(String(input)),
      headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])),
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    for (const r of routes) {
      const res = r(call);
      if (res) return res;
    }
    return new Response(`no route for ${call.method} ${call.url}`, { status: 599 });
  }) as FetchFn;
  return { fetch: fetchFn, calls };
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

export const on = (method: string, pathRe: RegExp, respond: (c: Call) => Response): Route => (c) =>
  c.method === method && pathRe.test(c.url.pathname) ? respond(c) : undefined;

export const PATCH = `@@ -1,4 +1,5 @@
 import os
-def load(path):
+def load(path, mode="r"):
+    f = open(path, mode)
     return f.read()
 # end`;
