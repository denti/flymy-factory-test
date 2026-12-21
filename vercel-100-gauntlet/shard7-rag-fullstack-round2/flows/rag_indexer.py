"""Deterministic RAG chunker & indexer Flow for denis8/vg-r2-rag-fullstack."""

import hashlib
import json


def _chunk_text(text: str, max_words: int = 32):
    words = [w for w in str(text or "").strip().split() if w]
    if not words:
        return []
    chunks = []
    for i in range(0, len(words), max_words):
        chunks.append(" ".join(words[i : i + max_words]))
    return chunks


def run(ctx, items):
    if isinstance(items, dict):
        raw_docs = items.get("items") or []
    elif isinstance(items, list):
        raw_docs = items
    else:
        raw_docs = []

    indexed = []
    total_chunks = 0
    for idx, doc in enumerate(raw_docs):
        if not isinstance(doc, dict):
            doc = {"doc_id": f"doc-{idx}", "title": "Untitled", "body": str(doc), "tags": []}
        doc_id = str(doc.get("doc_id") or f"doc-{idx}")
        title = str(doc.get("title") or "Untitled").strip()
        body = str(doc.get("body") or "").strip()
        tags = doc.get("tags") if isinstance(doc.get("tags"), list) else []
        chunks = _chunk_text(body)
        total_chunks += len(chunks)
        indexed.append(
            {
                "doc_id": doc_id,
                "title": title,
                "chunk_count": len(chunks),
                "tags": [str(t) for t in tags],
                "preview": chunks[0][:100] if chunks else "",
            }
        )

    canonical = json.dumps(indexed, sort_keys=True, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(canonical).hexdigest()
    return {
        "pipeline": "vg-r2-rag-indexer-v1",
        "doc_count": len(indexed),
        "chunk_count": total_chunks,
        "digest_sha256": digest,
        "documents": indexed,
    }
