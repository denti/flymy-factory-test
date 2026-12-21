"""Deterministic multi-step Python-core Flow for Shard 4 flagship."""

import hashlib
import json


def _normalize_item(raw, idx):
    if not isinstance(raw, dict):
        raw = {"id": f"auto-{idx}", "text": str(raw), "score": 50}
    item_id = str(raw.get("id") or f"item-{idx}")
    text = " ".join(str(raw.get("text", "")).strip().split())
    score = raw.get("score", 50)
    try:
        score = float(score)
    except (TypeError, ValueError):
        score = 0.0
    score = max(0.0, min(100.0, score))
    return {"id": item_id, "text": text, "score": round(score, 2)}


def _classify(score):
    if score >= 85.0:
        return "priority_high"
    if score >= 60.0:
        return "priority_medium"
    return "priority_low"


def _step_digest(records):
    canonical = json.dumps(records, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def run(ctx, items):
    """Multi-step deterministic batch ETL pipeline: normalize -> classify -> aggregate."""
    payload = items if isinstance(items, dict) else {"items": items if isinstance(items, list) else []}

    if payload.get("force_fail"):
        raise ValueError("intentional_compute_failure_for_retry_test")

    batch_id = str(payload.get("batch_id") or "default-batch")
    raw_items = payload.get("items") or []
    if not isinstance(raw_items, list):
        raw_items = [raw_items]

    # Step 1: normalize records
    normalized = [_normalize_item(r, i) for i, r in enumerate(raw_items)]

    # Step 2: enrich with deterministic priority tier & token count
    enriched = []
    for rec in normalized:
        words = [w for w in rec["text"].split(" ") if w]
        enriched.append(
            {
                "id": rec["id"],
                "text": rec["text"],
                "score": rec["score"],
                "tier": _classify(rec["score"]),
                "word_count": len(words),
            }
        )

    # Step 3: aggregate summary & deterministic SHA-256 fingerprint
    scores = [r["score"] for r in enriched]
    avg_score = round(sum(scores) / len(scores), 2) if scores else 0.0
    tier_counts = {
        "priority_high": sum(1 for r in enriched if r["tier"] == "priority_high"),
        "priority_medium": sum(1 for r in enriched if r["tier"] == "priority_medium"),
        "priority_low": sum(1 for r in enriched if r["tier"] == "priority_low"),
    }

    return {
        "pipeline": "vg-s4-batch-etl-v1",
        "batch_id": batch_id,
        "steps_completed": ["normalize", "classify", "aggregate"],
        "count": len(enriched),
        "avg_score": avg_score,
        "tier_counts": tier_counts,
        "digest_sha256": _step_digest(enriched),
        "records": enriched,
    }
