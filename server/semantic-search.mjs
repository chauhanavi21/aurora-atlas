import search from '../search.js';

const endpoint = 'http://127.0.0.1:11434/api/embed';
const dimensions = 256;

export function createSemanticSearch(model, fetchEmbeddings = fetch) {
  let catalog, indexing, retryAfter = 0;
  const queries = new Map();
  const pending = new Map();

  async function embed(input) {
    const response = await fetchEmbeddings(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input, dimensions })
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('The embedding service is unavailable.');
    }
    const { embeddings } = await response.json();
    if (!Array.isArray(embeddings) || embeddings.length !== input.length || embeddings.some((vector) => !Array.isArray(vector) || vector.length !== dimensions || !vector.every(Number.isFinite))) {
      throw new Error('The embedding service returned invalid vectors.');
    }
    return embeddings;
  }

  async function getCatalog(documents) {
    const key = JSON.stringify(documents);
    if (catalog?.key === key) return catalog.vectors;
    if (indexing) {
      await indexing;
      if (catalog?.key === key) return catalog.vectors;
      return null; // The catalog changed while it was being indexed. Retry on the next request.
    }
    indexing = (async () => {
      const vectors = new Map();
      const changed = documents.filter(([id, text]) => catalog?.vectors.get(id)?.text !== text);
      for (const [id, text] of documents) {
        const existing = catalog?.vectors.get(id);
        if (existing?.text === text) vectors.set(id, existing);
      }
      for (let start = 0; start < changed.length; start += 80) {
        const batch = changed.slice(start, start + 80);
        const embeddings = await embed(batch.map(([, text]) => text));
        batch.forEach(([id, text], index) => vectors.set(id, { text, value: embeddings[index] }));
      }
      catalog = { key, vectors };
      return vectors;
    })();
    try { return await indexing; }
    finally { indexing = null; }
  }

  async function getQuery(phrase) {
    if (queries.has(phrase)) return queries.get(phrase);
    if (pending.has(phrase)) return pending.get(phrase);
    if (pending.size >= 2) return null;
    const request = embed([`task: search result | query: ${phrase}`]).then(([value]) => {
      queries.set(phrase, value);
      if (queries.size > 64) queries.delete(queries.keys().next().value);
      return value;
    });
    pending.set(phrase, request);
    try { return await request; }
    finally { pending.delete(phrase); }
  }

  function describe(product) {
    return `title: ${product.name} | text: ${search.catalogText(product)}`;
  }

  return async (products, phrase) => {
    if (!model || Date.now() < retryAfter || !products.length || (phrase !== undefined && search.terms(phrase).length < 2)) return null;
    try {
      const documents = products.map((product) => [product.id, describe(product)]);
      const vectors = await getCatalog(documents);
      if (!vectors || phrase === undefined) return null;
      const query = await getQuery(phrase);
      if (!query) return null;
      return (product) => {
        const embedding = vectors.get(product.id);
        if (embedding?.text !== describe(product)) return 0;
        return query.reduce((total, component, index) => total + component * embedding.value[index], 0);
      };
    } catch {
      retryAfter = Date.now() + 30000;
      return null;
    }
  };
}

export function rankCatalog(products, phrase, similarity) {
  const scores = search.keywordScores(search.createIndex(products), phrase);
  const ranked = scores.map(({ product, score }) => ({ product, score, semantic: similarity?.(product) || 0 }));
  const cutoff = Math.max(0.37, ranked.reduce((best, item) => Math.max(best, item.semantic), 0) - 0.075);
  const relevance = ({ score, semantic }) => semantic + (score >= 16 ? 0.24 : Math.min(score, 9) * 0.012);
  const semantic = ranked.some((item) => item.semantic >= cutoff);
  const results = ranked.filter((item) => item.score > 0 || item.semantic >= cutoff)
    .sort(semantic ? (a, b) => relevance(b) - relevance(a) : (a, b) => b.score - a.score)
    .map(({ product }) => product.id);
  return { results, mode: semantic ? 'semantic' : 'keyword' };
}
