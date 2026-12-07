import { describe, expect, it } from "vitest";
import { createMondayClient } from "../src/lib/monday/client";

describe("monday uploadFile", () => {
  it("sends a GraphQL multipart request to /v2/file", async () => {
    let seen: { url: string; form: FormData; auth: string } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, form: init.body as FormData, auth: (init.headers as Record<string, string>).Authorization };
      return new Response(JSON.stringify({ data: { add_file_to_column: { id: "777" } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = createMondayClient("tok", fakeFetch);
    const id = await client.uploadFile("123", "invoice_file", "a.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
    expect(id).toBe("777");
    expect(seen!.url).toBe("https://api.monday.com/v2/file");
    expect(seen!.auth).toBe("tok");
    expect(seen!.form.get("query")).toContain('add_file_to_column(item_id: 123, column_id: "invoice_file", file: $file)');
    expect(seen!.form.get("map")).toBe('{"file":"variables.file"}');
    const file = seen!.form.get("file") as File;
    expect(file.name).toBe("a.pdf");
    expect(await file.text()).toBe("%PDF-1.4");
  });
  it("rejects unsafe ids (no GraphQL injection)", async () => {
    const client = createMondayClient("tok", (async () => new Response("{}")) as unknown as typeof fetch);
    await expect(client.uploadFile('1) { id } } mutation { x', "invoice_file", "a", Buffer.from(""), "x")).rejects.toThrow();
  });
});
