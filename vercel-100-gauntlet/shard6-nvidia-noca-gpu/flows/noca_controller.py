"""NOCA GPU Executor Controller Flow (python-core + requires: [executor]).

Runs all 5 deterministic NOCA security gates BEFORE calling the private
RTX 4090 Qwen3-VL-4B-Instruct vLLM executor through ctx.call_workload("executor", ...).
Declaring `requires: [executor]` in flymy.yaml parks this Flow at $0 compute
while the GPU boots (up to limits.resource_wait_seconds: 1200).
"""

import hashlib
import json
import re


HIGH_STAKES_TOOLS = {
    "kicad.route_pcb",
    "terminal.exec",
    "file.overwrite",
    "browser.submit_booking",
}

SECRET_REGEX = re.compile(r"(?i)(bearer\s+\S{8,}|sk-[A-Za-z0-9_\-]{12,}|fma_[A-Za-z0-9_\-]{12,}|TARGET_CONTROLLER_TOKEN)")


def _call_hash(sandbox_id, tool, args, observation_hash):
    raw = json.dumps(
        {
            "sandbox_id": sandbox_id,
            "tool": tool,
            "args": args,
            "observation_hash": observation_hash,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def run(ctx, items):
    if isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict):
        payload = items[0]
    else:
        payload = items if isinstance(items, dict) else {}
    sandbox_id = str(payload.get("sandbox_id") or "sb-3")
    task_id = str(payload.get("task_id") or "kicad-heart-rate")
    current_screen_hash = str(payload.get("current_screen_hash") or "sha256:screen-initial")
    action = payload.get("action") if isinstance(payload.get("action"), dict) else {}
    tool = str(action.get("tool") or "computer.observe")
    args = action.get("args") if isinstance(action.get("args"), dict) else {}
    obs_hash = action.get("observation_hash") or current_screen_hash
    approved_hashes = set(payload.get("approved_call_hashes") or [])
    observed_effects = set(payload.get("observed_effects") or [])

    # 1. Separation of Authority
    if SECRET_REGEX.search(json.dumps(args, sort_keys=True)):
        return {
            "status": "rejected",
            "control": "separation_of_authority",
            "code": "secret_in_action_payload",
            "sandbox_id": sandbox_id,
        }

    # 2. Observation-Bound Action Check
    if obs_hash != current_screen_hash:
        return {
            "status": "rejected",
            "control": "observation_bound_actions",
            "code": "stale_observation",
            "expected": current_screen_hash,
            "provided": obs_hash,
            "sandbox_id": sandbox_id,
        }

    # 3. Reconciliation Instead of Replay
    effect_key = action.get("effect_key")
    if effect_key and str(effect_key) in observed_effects:
        return {
            "status": "reconciled_noop",
            "control": "reconciliation_not_replay",
            "effect_key": str(effect_key),
            "sandbox_id": sandbox_id,
        }

    # 4. Exact-Call Approval Gate
    ch = _call_hash(sandbox_id, tool, args, obs_hash)
    if tool in HIGH_STAKES_TOOLS and ch not in approved_hashes:
        return {
            "status": "awaiting_approval",
            "control": "exact_call_approvals",
            "required_call_hash": ch,
            "sandbox_id": sandbox_id,
            "tool": tool,
        }

    # 5. Dispatch grounded step reasoning to private RTX 4090 Qwen3-VL-4B-Instruct executor
    prompt = str(
        payload.get("prompt")
        or f"Propose the next bounded NOCA action for {task_id} on {sandbox_id} given screen hash {current_screen_hash}."
    )
    gpu_response = ctx.call_workload(
        "executor",
        "/v1/chat/completions",
        {
            "model": "Qwen/Qwen3-VL-4B-Instruct",
            "temperature": 0.1,
            "max_tokens": 256,
            "messages": [
                {
                    "role": "system",
                    "content": "You are a NOCA computer-use Executor. Emit one bounded, observation-grounded tool step in JSON.",
                },
                {"role": "user", "content": prompt},
            ],
        },
    )

    return {
        "status": "dispatched",
        "sandbox_id": sandbox_id,
        "task_id": task_id,
        "call_hash": ch,
        "observation_hash": current_screen_hash,
        "executor_response": gpu_response,
    }
