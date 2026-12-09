import { createServer, type Server } from "node:http";

// A stand-in for Docker Hub's search and tag list, so the tests don't depend
// on Docker Hub's answers (BOXFORGE_HUB_SEARCH, BOXFORGE_HUB_TAGS).
export const hubPort = 34196;

const both = [
  { architecture: "amd64", os: "linux", size: 20_000_000 },
  { architecture: "arm64", os: "linux", size: 19_000_000 },
  { architecture: "unknown", os: "unknown", size: 1 },
];
// Newest first, as Docker Hub's ordering=last_updated gives them.
const tags = [
  { name: "1.27-alpine", images: both },
  { name: "1.27", images: both },
  { name: "1.27-arm64-only", images: [{ architecture: "arm64", os: "linux", size: 30_000_000 }] },
  { name: "1.26-alpine", images: both },
  { name: "1.25", images: both },
].map((t, i) => ({ ...t, full_size: 25_000_000, last_updated: new Date(Date.now() - (i + 1) * 86_400_000).toISOString() }));

export function startHub(): Server {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://hub");
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/search/") {
      const q = u.searchParams.get("query") ?? "";
      const found = "nginx".includes(q) ? [{ repo_name: "nginx", short_description: "Official build of Nginx.", star_count: 21000, is_official: true }] : [];
      res.end(JSON.stringify({ results: found }));
      return;
    }
    if (u.pathname === "/repositories/library/nginx/tags") {
      const size = Number(u.searchParams.get("page_size")) || 50;
      const page = Number(u.searchParams.get("page")) || 1;
      const name = u.searchParams.get("name") ?? "";
      // Pages of 3 here, whatever was asked, to have a second page.
      const all = tags.filter((t) => t.name.includes(name));
      const per = Math.min(size, 3);
      const results = all.slice((page - 1) * per, page * per);
      res.end(JSON.stringify({ count: all.length, next: page * per < all.length ? "more" : null, results }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: "object not found" }));
  });
  server.listen(hubPort, "127.0.0.1");
  return server;
}
