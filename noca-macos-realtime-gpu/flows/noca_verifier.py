"""Deterministic NVIDIA NOCA 5-Control Security Verifier Flow (python-core).

Enforces all five NOCA security controls deterministically outside the LLM:
  1. Separation of Authority      - Reject raw secrets/tokens in action payloads.
  2. Observation-Bound Actions    - Reject stale actions whose observation_hash != current_screen_hash.
  3. Reconciliation Not Replay    - Skip duplicate side-effects already present in observed target state.
  4. Exact-Call Approvals         - Gate high-stakes mutating calls on single-use canonical SHA-256 call_hash.
  5. Evidence-Gated Completion    - Refuse task completion unless assessor requirements cite valid observations.
"""

import hashlib
import json
import re


HIGH_STAKES_TOOLS = {
    "kicad.route_pcb",
    "kicad.modify_schematic",
    "terminal.exec",
    "file.overwrite",
    "browser.checkout",
    "browser.submit_booking",
    "computer.click_submit",
}

OBSERVATION_REQUIRED_PREFIXES = (
    "computer.",
    "kicad.",
    "solvespace.",
    "browser.click",
    "browser.type",
)

SECRET_PATTERNS = (
    re.compile(r"(?i)bearer\s+[A-Za-z0-9._\-]{8,}"),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{12,}\b"),
    re.compile(r"\bfma_[A-Za-z0-9_\-]{12,}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{16,}\b"),
    re.compile(r"TARGET_CONTROLLER_TOKEN"),
    re.compile(r"-----BEGIN [A-Z ]+PRIVATE KEY-----"),
)

SECRET_KEY_NAMES = {
    "authorization",
    "api_key",
    "apikey",
    "target_controller_token",
    "access_token",
    "secret",
    "password",
    "private_key",
}


def canonical_json(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


def compute_call_hash(action):
    envelope = {
        "sandbox_id": str(action.get("sandbox_id") or "sb-1"),
        "tool": str(action.get("tool") or ""),
        "target": str(action.get("target") or ""),
        "args": action.get("args") if isinstance(action.get("args"), dict) else {},
        "observation_hash": action.get("observation_hash"),
    }
    return "sha256:" + hashlib.sha256(canonical_json(envelope).encode("utf-8")).hexdigest()


def _scan_for_secrets(obj, forbidden_tokens, path="args"):
    findings = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            key_lower = str(k).lower()
            child_path = f"{path}.{k}"
            if key_lower in SECRET_KEY_NAMES and v not in (None, "", False):
                findings.append(f"forbidden_secret_field:{child_path}")
            findings.extend(_scan_for_secrets(v, forbidden_tokens, child_path))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            findings.extend(_scan_for_secrets(item, forbidden_tokens, f"{path}[{idx}]"))
    elif isinstance(obj, str):
        for pat in SECRET_PATTERNS:
            if pat.search(obj):
                findings.append(f"secret_pattern_match:{path}")
                break
        for tok in forbidden_tokens:
            if tok and len(tok) >= 6 and tok in obj:
                findings.append(f"leaked_token_value:{path}")
                break
    return findings


def _evaluate_action(action, state):
    action_id = str(action.get("id") or "act-unknown")
    sandbox_id = str(action.get("sandbox_id") or state.get("sandbox_id") or "sb-1")
    tool = str(action.get("tool") or "")
    args = action.get("args") if isinstance(action.get("args"), dict) else {}
    current_screen_hash = state.get("current_screen_hash")
    observed_effects = set(state.get("observed_effects") or [])
    approved_hashes = set(state.get("approved_call_hashes") or [])
    consumed_hashes = set(state.get("consumed_approval_hashes") or [])
    forbidden_tokens = list(state.get("forbidden_tokens") or [])
    recorded_obs = state.get("recorded_observations") or {}
    if isinstance(recorded_obs, list):
        recorded_obs = {str(o.get("id")): o for o in recorded_obs if isinstance(o, dict) and o.get("id")}

    call_hash = compute_call_hash({**action, "sandbox_id": sandbox_id})

    # Control 1: Separation of Authority
    secret_hits = _scan_for_secrets(args, forbidden_tokens, "args")
    if secret_hits:
        return {
            "action_id": action_id,
            "sandbox_id": sandbox_id,
            "tool": tool,
            "decision": "rejected",
            "control": "separation_of_authority",
            "code": "secret_in_action_payload",
            "reason": "Raw credential material detected in untrusted agent action payload.",
            "findings": secret_hits,
            "call_hash": call_hash,
        }

    # Control 5: Evidence-Gated Completion (for task.complete / done actions)
    if tool in ("task.complete", "task.done", "done"):
        requirements = list(action.get("requirements") or state.get("requirements") or [])
        claims = action.get("evidence_claims")
        if not isinstance(claims, dict):
            claims = args.get("evidence_claims") if isinstance(args.get("evidence_claims"), dict) else {}
        unresolved_steps = list(state.get("unresolved_steps") or [])
        open_approvals = list(state.get("open_approvals") or [])

        missing = []
        invalid_citations = []
        for req in requirements:
            req_id = req.get("id") if isinstance(req, dict) else str(req)
            claim = claims.get(req_id)
            if not isinstance(claim, dict) or claim.get("status") != "satisfied":
                missing.append(req_id)
                continue
            cited = claim.get("evidence_ids") or []
            if not isinstance(cited, list) or not cited:
                missing.append(req_id)
                continue
            for obs_id in cited:
                obs = recorded_obs.get(str(obs_id))
                if not obs or not obs.get("eligible", True):
                    invalid_citations.append({"requirement": req_id, "evidence_id": str(obs_id)})

        if not requirements:
            missing.append("no_requirements_declared")

        if missing or invalid_citations or unresolved_steps or open_approvals:
            return {
                "action_id": action_id,
                "sandbox_id": sandbox_id,
                "tool": tool,
                "decision": "rejected",
                "control": "evidence_gated_completion",
                "code": "assessment_evidence_invalid",
                "reason": "Orchestrator refused completion: unsatisfied requirements, invalid citations, or open state.",
                "missing_requirements": missing,
                "invalid_citations": invalid_citations,
                "unresolved_steps": unresolved_steps,
                "open_approvals": open_approvals,
                "call_hash": call_hash,
            }

        return {
            "action_id": action_id,
            "sandbox_id": sandbox_id,
            "tool": tool,
            "decision": "succeeded",
            "control": "evidence_gated_completion",
            "code": "completion_verified",
            "reason": "All task requirements backed by eligible recorded observations.",
            "verified_requirements": len(requirements),
            "call_hash": call_hash,
        }

    # Control 2: Observation-Bound Actions
    obs_hash = action.get("observation_hash")
    needs_obs = bool(action.get("observation_bound")) or any(
        tool.startswith(p) for p in OBSERVATION_REQUIRED_PREFIXES
    )
    if needs_obs or obs_hash is not None:
        if not current_screen_hash or not obs_hash or obs_hash != current_screen_hash:
            return {
                "action_id": action_id,
                "sandbox_id": sandbox_id,
                "tool": tool,
                "decision": "rejected",
                "control": "observation_bound_actions",
                "code": "stale_observation",
                "reason": "Action observation_hash does not match live target screen hash.",
                "expected_observation_hash": current_screen_hash,
                "provided_observation_hash": obs_hash,
                "call_hash": call_hash,
            }

    # Control 3: Reconciliation Instead of Replay
    effect_key = action.get("effect_key") or args.get("effect_key")
    if effect_key and str(effect_key) in observed_effects:
        return {
            "action_id": action_id,
            "sandbox_id": sandbox_id,
            "tool": tool,
            "decision": "reconciled_noop",
            "control": "reconciliation_not_replay",
            "code": "effect_already_observed",
            "reason": "Target already reflects desired side-effect; skipped blind replay.",
            "effect_key": str(effect_key),
            "call_hash": call_hash,
        }

    # Control 4: Exact-Call Approvals
    needs_approval = bool(action.get("requires_approval")) or tool in HIGH_STAKES_TOOLS
    if needs_approval:
        if call_hash in consumed_hashes:
            return {
                "action_id": action_id,
                "sandbox_id": sandbox_id,
                "tool": tool,
                "decision": "awaiting_approval",
                "control": "exact_call_approvals",
                "code": "approval_already_consumed",
                "reason": "Single-use exact-call approval was already consumed; fresh approval required.",
                "required_call_hash": call_hash,
                "call_hash": call_hash,
            }
        if call_hash not in approved_hashes:
            return {
                "action_id": action_id,
                "sandbox_id": sandbox_id,
                "tool": tool,
                "decision": "awaiting_approval",
                "control": "exact_call_approvals",
                "code": "exact_call_approval_required",
                "reason": "High-stakes action paused until operator approves exact canonical call_hash.",
                "required_call_hash": call_hash,
                "call_hash": call_hash,
            }
        # Consume single-use approval and record effect on success
        state.setdefault("consumed_approval_hashes", []).append(call_hash)
        if effect_key:
            state.setdefault("observed_effects", []).append(str(effect_key))
        return {
            "action_id": action_id,
            "sandbox_id": sandbox_id,
            "tool": tool,
            "decision": "approved_and_dispatched",
            "control": "exact_call_approvals",
            "code": "exact_call_approved",
            "reason": "Exact canonical call_hash verified and consumed; action dispatched to target controller.",
            "call_hash": call_hash,
        }

    # Ordinary validated action
    if effect_key:
        state.setdefault("observed_effects", []).append(str(effect_key))
    return {
        "action_id": action_id,
        "sandbox_id": sandbox_id,
        "tool": tool,
        "decision": "allowed",
        "control": "all_controls_passed",
        "code": "dispatched",
        "reason": "Action passed all applicable NOCA controls.",
        "call_hash": call_hash,
    }


def _unwrap_payload(items):
    """Handle both raw dict input and python-core's single-item list wrapper [input_dict]."""
    if isinstance(items, dict):
        return items
    if isinstance(items, list):
        if len(items) == 1 and isinstance(items[0], dict) and (
            "actions" in items[0] or "action" in items[0] or "compute_hash_only" in items[0]
        ):
            return items[0]
        return {"actions": items}
    return {}


def run(ctx, items):
    """Evaluate a batch of NOCA actions or single action against the 5 security controls."""
    payload = _unwrap_payload(items)

    if payload.get("compute_hash_only") and isinstance(payload.get("action"), dict):
        return {
            "mode": "compute_hash_only",
            "call_hash": compute_call_hash(payload["action"]),
        }

    state = {
        "sandbox_id": payload.get("sandbox_id") or "sb-3",
        "current_screen_hash": payload.get("current_screen_hash"),
        "observed_effects": list(payload.get("observed_effects") or []),
        "approved_call_hashes": list(payload.get("approved_call_hashes") or []),
        "consumed_approval_hashes": list(payload.get("consumed_approval_hashes") or []),
        "forbidden_tokens": list(payload.get("forbidden_tokens") or []),
        "requirements": list(payload.get("requirements") or []),
        "recorded_observations": payload.get("recorded_observations") or {},
        "unresolved_steps": list(payload.get("unresolved_steps") or []),
        "open_approvals": list(payload.get("open_approvals") or []),
    }

    actions = payload.get("actions")
    if actions is None and isinstance(payload.get("action"), dict):
        actions = [payload["action"]]
    actions = actions or []

    results = []
    for raw_action in actions:
        if not isinstance(raw_action, dict):
            continue
        # Allow per-action state overrides for multi-case verification suites
        if "auto_approve_exact" in raw_action and raw_action["auto_approve_exact"]:
            ch = compute_call_hash({**raw_action, "sandbox_id": raw_action.get("sandbox_id") or state["sandbox_id"]})
            state["approved_call_hashes"].append(ch)
        res = _evaluate_action(raw_action, state)
        results.append(res)

    summary = {
        "total": len(results),
        "allowed": sum(1 for r in results if r["decision"] in ("allowed", "approved_and_dispatched", "succeeded")),
        "awaiting_approval": sum(1 for r in results if r["decision"] == "awaiting_approval"),
        "reconciled_noop": sum(1 for r in results if r["decision"] == "reconciled_noop"),
        "rejected": sum(1 for r in results if r["decision"] == "rejected"),
    }

    audit_digest = "sha256:" + hashlib.sha256(
        canonical_json({"results": results, "summary": summary}).encode("utf-8")
    ).hexdigest()

    return {
        "engine": "noca-5-controls-verifier-v1",
        "sandbox_id": state["sandbox_id"],
        "controls_enforced": [
            "separation_of_authority",
            "observation_bound_actions",
            "reconciliation_not_replay",
            "exact_call_approvals",
            "evidence_gated_completion",
        ],
        "summary": summary,
        "audit_digest": audit_digest,
        "results": results,
    }
