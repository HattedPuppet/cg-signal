interface Material {
  id: string;
  title: string;
  topic: string;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET") {
      return Response.json(
        { error: "Method not allowed" },
        { status: 405, headers: { Allow: "GET" } },
      );
    }

    const url = new URL(request.url);

    switch (url.pathname) {
      case "/":
      case "/api/health":
        return Response.json({ status: "ok", dataset: "synthetic" });
      case "/api/materials": {
        const query = normalizeSearch(url.searchParams.get("q") ?? "");
        const { results: materials } = await env.CATALOG_DB.prepare(
          "SELECT id, title, topic FROM materials WHERE instr(search_text, ?1) > 0 ORDER BY position",
        ).bind(query).all<Material>();
        return Response.json({ dataset: "synthetic", materials });
      }
      default:
        return Response.json({ error: "Not found" }, { status: 404 });
    }
  },
} satisfies ExportedHandler<Pick<Required<Env>, "CATALOG_DB">>;
