import { readError } from "./errors";

export async function call(method: string, url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function errorText(res: Response): Promise<string> {
  return (await readError(res)).text;
}
