const collapseWhitespace = value => String(value || '').replace(/\s+/g, ' ').trim();

export function accountKey(handle) {
  return String(handle || '').replace(/^@/, '').trim().toLowerCase();
}

export function normalizePost(raw, { collectedAt = new Date().toISOString() } = {}) {
  const postId = String(raw.id || raw.post_id || '').trim();
  const handle = accountKey(raw.handle || raw.author_handle);
  const text = collapseWhitespace(raw.text);
  if (!/^[0-9]+$/.test(postId)) throw new Error(`Invalid X post id: ${postId || '<blank>'}`);
  if (!handle) throw new Error(`Post ${postId} is missing an author handle`);
  if (!text) throw new Error(`Post ${postId} has no text`);

  const postedAt = raw.ts || raw.posted_at;
  const parsedTimestamp = new Date(postedAt);
  if (!postedAt || Number.isNaN(parsedTimestamp.getTime())) {
    throw new Error(`Post ${postId} has an invalid timestamp`);
  }

  return {
    schema_version: 1,
    post_id: postId,
    source_type: 'x',
    source_name: raw.source_name || `@${handle}`,
    author_handle: `@${handle}`,
    posted_at: parsedTimestamp.toISOString(),
    collected_at: new Date(collectedAt).toISOString(),
    text,
    url: raw.url || `https://x.com/${handle}/status/${postId}`,
    is_repost: Boolean(raw.repost || raw.is_repost),
    is_pinned: Boolean(raw.pinned || raw.is_pinned)
  };
}

export function normalizeWebsiteItem(raw, { collectedAt = new Date().toISOString() } = {}) {
  const itemId = String(raw.id || '').trim();
  const title = collapseWhitespace(raw.title);
  const description = collapseWhitespace(raw.description);
  if (!itemId.startsWith('web-')) throw new Error(`Invalid website item id: ${itemId || '<blank>'}`);
  if (!raw.source_name || !title || !raw.url) throw new Error(`${itemId} is missing website source metadata`);
  const timestamp = new Date(raw.published_at || raw.collected_at || collectedAt);
  if (Number.isNaN(timestamp.getTime())) throw new Error(`${itemId} has an invalid publication timestamp`);
  return {
    schema_version: 1,
    post_id: itemId,
    source_type: 'website',
    source_name: String(raw.source_name),
    source_id: String(raw.source_id || ''),
    source_accounts: Array.isArray(raw.x_accounts) ? raw.x_accounts.map(handle => `@${accountKey(handle)}`) : [],
    author_handle: null,
    posted_at: timestamp.toISOString(),
    collected_at: new Date(raw.collected_at || collectedAt).toISOString(),
    text: description ? `${title}. ${description}` : title,
    url: raw.url,
    is_repost: false,
    is_pinned: false
  };
}

export function normalizeUniquePosts(rawPosts, options) {
  const posts = new Map();
  const rejected = [];
  for (const raw of rawPosts) {
    try {
      const post = normalizePost(raw, options);
      if (posts.has(post.post_id)) {
        rejected.push({ post, reason_codes: ['DUPLICATE_EXACT'] });
      } else {
        posts.set(post.post_id, post);
      }
    } catch (error) {
      rejected.push({ raw, reason_codes: ['INVALID_POST'], detail: error.message });
    }
  }
  return { posts: [...posts.values()], rejected };
}
