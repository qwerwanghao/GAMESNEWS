// A proxy's daily authorization is not an image identity; its original and rendition are.
export function mediaIdentity(url: URL): string {
  const query = new URLSearchParams(url.search);
  if (url.pathname === "/api/img-proxy") {
    query.delete("exp");
    query.delete("sig");
  }
  query.sort();
  return url.pathname + (query.size ? `?${query}` : "");
}
