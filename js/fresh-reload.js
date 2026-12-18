// Reloads the portal with fresh copies of the scripts and styles this page has loaded (not the whole site).
// If the website isn't answering (offline, or GitHub says "too many requests") it does NOT reload, so nobody lands on
// GitHub's error page: it returns false and the caller can try again later.
// extra: kept so older callers still work; not needed (this page's own files are all it uses)
// jitterMs: wait a random time first, so the clinic's devices don't all go at once
export async function freshReload(extra = [], { jitterMs = 0 } = {}) {
  if (jitterMs > 0) await new Promise((r) => setTimeout(r, Math.random() * jitterMs));

  // The page itself first: if GitHub isn't answering properly, stay on this working page
  const page = location.href.split("#")[0];
  const first = await fetch(page, { cache: "reload", credentials: "same-origin" }).catch(() => null);
  if (!first || !first.ok) {
    console.warn("Not refreshing: the website didn't answer", first ? first.status : "offline");
    return false;
  }
  first.arrayBuffer().catch(() => {});

  const urls = new Set();
  performance.getEntriesByType("resource").forEach((e) => {
    try {
      const u = new URL(e.name);
      if (u.origin === location.origin && /\.(js|css)$/i.test(u.pathname)) urls.add(u.href);
    } catch { /* not a normal address */ }
  });

  // 4 at a time; stops at the first "too many requests"
  const list = [...urls];
  let i = 0;
  let limited = false;
  const worker = async () => {
    while (i < list.length && !limited) {
      const u = list[i++];
      try {
        const r = await fetch(u, { cache: "reload", credentials: "same-origin" });
        if (r.status === 429) limited = true;
        await r.arrayBuffer();
      } catch { /* one file missed: the browser checks it again as the page loads */ }
    }
  };
  await Promise.race([
    Promise.all(Array.from({ length: Math.min(4, list.length) }, worker)),
    new Promise((r) => setTimeout(r, 20000)),   // a slow connection: reload anyway (the page itself answered)
  ]);
  if (limited) {
    console.warn("Not refreshing: GitHub said too many requests");
    return false;
  }
  location.reload();
  return true;
}