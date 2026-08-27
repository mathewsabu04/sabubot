export function createDecisionLookup(decisions, { kind }) {
  if (!Array.isArray(decisions)) throw new TypeError(`${kind} decisions must be an array`);
  const byId = new Map();
  for (const decision of decisions) {
    const id = String(decision?.post_id || '').trim();
    if (!id) throw new Error(`${kind} decision is missing post_id`);
    if (byId.has(id)) throw new Error(`Duplicate ${kind} decision for post ${id}`);
    const { post_id: _postId, ...payload } = decision;
    byId.set(id, payload);
  }
  return async post => {
    const id = String(post.post_id || post.id || '');
    if (!byId.has(id)) throw new Error(`Missing ${kind} decision for post ${id}`);
    return byId.get(id);
  };
}
