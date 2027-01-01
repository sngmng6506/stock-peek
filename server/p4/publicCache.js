// Scope cache identifiers to public metadata. Never pass an HTTP request,
// credential-bearing URL, memo, model response or user identifier here.
export async function publicDigest(identity) {
  const bytes = new TextEncoder().encode(JSON.stringify(identity))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function reuseOfficial(cache, identity, ttl, load, valid) {
  if (!cache) return load()
  let key
  try {
    key = 'https://stock-peek.invalid/official-v2/' + (await publicDigest(identity))
    const hit = await cache.match(key)
    if (hit) {
      const { saved, value } = await hit.json()
      const age = Date.now() - saved
      if (age >= 0 && age < ttl * 1000 && valid(value)) return value
    }
  } catch {
    /* Continue with official source. */
  }
  const value = await load()
  if (key && valid(value)) {
    try {
      await cache.put(
        key,
        Response.json(
          { saved: Date.now(), value },
          { headers: { 'Cache-Control': 'public, max-age=' + ttl } }
        )
      )
    } catch {
      /* best effort */
    }
  }
  return value
}
