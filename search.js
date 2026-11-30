/* Search and exact catalog filters shared by the shop and the search API. */
(() => {
  'use strict';

  const queryLimit = 160;
  const priceLimit = 100000;
  const commonWords = new Set('a an and are can find for i in is me my of on or show some something that the to up want wear with'.split(' '));
  const sizeNames = { 'extra small': 'XS', small: 'S', medium: 'M', large: 'L', 'extra large': 'XL', 'one size': 'ONE SIZE' };
  const amount = '\\$?\\s*((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?)(?![\\w-]|[.,]\\d)';
  const normalize = (value) => String(value).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  const words = (value) => (normalize(value).match(/[\p{L}\p{N}]+/gu) || []).map((word) => word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1'));
  const terms = (value) => [...new Set(words(value).filter((word) => !commonWords.has(word)))];

  function priceCents(value) {
    if (typeof value !== 'string' || !/^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null;
    const cents = Number(value) * 100;
    const rounded = Math.round(cents);
    return cents <= priceLimit * 100 && Math.abs(cents - rounded) < 0.000001 ? rounded : null;
  }

  function parseQuery(query, sizes) {
    const filters = {};
    let phrase = query.slice(0, queryLimit).trim();
    const readAmount = (value) => priceCents(value.replaceAll(',', ''));
    const range = new RegExp(`\\bbetween\\s+${amount}\\s+(?:and|to)\\s+${amount}`, 'gi');
    phrase = phrase.replace(range, (match, from, to) => {
      const min = readAmount(from), max = readAmount(to);
      if (min === null || max === null || min > max) return match;
      filters.min = String(min / 100);
      filters.max = String(max / 100);
      return ' ';
    });
    for (const [key, prefix] of [['max', '(?:under|below|up to|at most|less than|max(?:imum)?|budget(?: of)?)'], ['min', '(?:over|above|at least|more than|min(?:imum)?)']]) {
      phrase = phrase.replace(new RegExp(`\\b${prefix}\\s+${amount}`, 'gi'), (match, value) => {
        const cents = readAmount(value);
        if (cents === null) return match;
        filters[key] = String(cents / 100);
        return ' ';
      });
    }
    const choices = new Map(sizes.map((size) => [size.toLowerCase(), size]));
    for (const [name, size] of Object.entries(sizeNames)) if (choices.has(size.toLowerCase())) choices.set(name, choices.get(size.toLowerCase()));
    const spellings = [...choices.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (spellings.length) {
      phrase = phrase.replace(new RegExp(`\\b(?:in(?:\\s+(?:a\\s+)?size)?|size)\\s+(${spellings.join('|')})(?!\\w|[.-]\\w)`, 'gi'), (_, size) => {
        filters.size = choices.get(size.toLowerCase());
        filters.stock = true;
        return ' ';
      });
    }
    phrase = phrase.replace(/\b(?:in[ -]stock|available now)\b/gi, () => {
      filters.stock = true;
      return ' ';
    });
    phrase = phrase.replace(/\s+/g, ' ').replace(/^[,\s]+|[,.;!?\s]+$/g, '');
    if (Object.keys(filters).length && !terms(phrase).length) phrase = '';
    return { phrase, filters };
  }

  function matchesFilters(product, { category, min, max, size, stock }) {
    const cents = Math.round(product.price * 100);
    return (!category || category === 'all' || product.category === category)
      && (min === null || min === undefined || cents >= min)
      && (max === null || max === undefined || cents <= max)
      && (!size || product.sizes.includes(size))
      && (!stock || product.variants?.some((variant) => (!size || variant.size === size) && variant.stock > 0));
  }

  function catalogText(product) {
    return [product.name, product.type, product.category, ...(product.features || []), product.description, product.details, product.fit].filter(Boolean).join('. ');
  }

  function createIndex(products) {
    return products.map((product) => ({
      product,
      headline: normalize(`${product.name} ${product.type} ${product.category}`),
      headlineWords: new Set(words(`${product.name} ${product.type} ${product.category}`)),
      documentWords: new Set(words(catalogText(product)))
    }));
  }

  function keywordScores(index, phrase) {
    const query = normalize(phrase).trim();
    const tokens = terms(query);
    return index.map(({ product, headline, headlineWords, documentWords }) => {
      if (!query) return { product, score: 1 };
      if (headline.includes(query)) return { product, score: 16 + tokens.length };
      const hits = tokens.filter((token) => documentWords.has(token));
      const headlineHits = hits.filter((token) => headlineWords.has(token)).length;
      const enoughHits = tokens.length === 1 ? hits.length === 1 : hits.length >= Math.max(2, Math.ceil(tokens.length * 0.6));
      return { product, score: enoughHits ? hits.length + headlineHits * 2 : 0 };
    });
  }

  function keywordResults(index, phrase) {
    return keywordScores(index, phrase).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).map(({ product }) => product);
  }

  const search = { queryLimit, priceCents, parseQuery, matchesFilters, catalogText, createIndex, keywordScores, keywordResults, terms };
  if (typeof module !== 'undefined' && module.exports) module.exports = search;
  if (typeof window !== 'undefined') window.AuroraSearch = search;
})();
