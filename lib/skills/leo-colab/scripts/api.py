#!/usr/bin/env python3
"""Colab Public MCP/API client reusing colab-cli OAuth credentials and a GCP quota project."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Any

MCP_URL = "https://colaboratory.googleapis.com/mcp"
CONFIG_PATH = Path.home() / ".shrimp" / "skills" / "leo-colab" / "config.json"


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        return {}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(data: dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def resolve_project(cli_project: str | None = None) -> str:
    if cli_project:
        return cli_project.strip()
    env_proj = os.environ.get("COLAB_QUOTA_PROJECT", "").strip()
    if env_proj:
        return env_proj
    cfg_proj = str(load_config().get("quota_project", "")).strip()
    if cfg_proj:
        return cfg_proj
    raise SystemExit(
        "未配置 GCP 配额项目。请先运行: bash scripts/cli.sh api set-project <GCP_PROJECT_ID> "
        "或设置环境变量 COLAB_QUOTA_PROJECT"
    )


def get_mcp_session(quota_project: str):
    from colab_cli.common import state  # provided by google-colab-cli tool env

    client = state.client
    client.session.headers["X-Goog-User-Project"] = quota_project
    client.session.headers["Accept"] = "application/json, text/event-stream"
    return client.session


def parse_mcp_response(resp) -> dict[str, Any]:
    ctype = resp.headers.get("Content-Type", "")
    text = resp.text or ""
    if "text/event-stream" in ctype or text.lstrip().startswith("event:"):
        last_payload: dict[str, Any] | None = None
        for line in text.splitlines():
            if not line.startswith("data:"):
                continue
            raw = line[5:].strip()
            if not raw:
                continue
            msg = json.loads(raw)
            if msg.get("method") == "notifications/progress":
                chunk = msg.get("params", {}).get("message", "")
                if chunk:
                    sys.stdout.write(chunk)
                    sys.stdout.flush()
            if "result" in msg or "error" in msg:
                last_payload = msg
        if last_payload is None:
            raise RuntimeError(f"Empty SSE response from Colab MCP (status={resp.status_code})")
        return last_payload
    return resp.json()


def call_mcp(
    quota_project: str,
    tool_name: str,
    arguments: dict[str, Any] | None = None,
    timeout: int = 120,
) -> Any:
    session = get_mcp_session(quota_project)
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": arguments or {},
        },
    }
    resp = session.post(MCP_URL, json=payload, timeout=timeout)
    if not resp.ok:
        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:500]}")
    data = parse_mcp_response(resp)
    if "error" in data:
        raise RuntimeError(json.dumps(data["error"], ensure_ascii=False))
    result = data.get("result", {})
    if result.get("isError"):
        texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict)]
        raise RuntimeError("\n".join(texts) or json.dumps(result, ensure_ascii=False))
    if "structuredContent" in result:
        return result["structuredContent"]
    texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict)]
    joined = "\n".join(texts).strip()
    try:
        return json.loads(joined)
    except Exception:
        return {"text": joined}


def normalize_runtime_name(runtime: str) -> str:
    return runtime if runtime.startswith("runtimes/") else f"runtimes/{runtime}"


def create_runtime_with_wait(
    project: str,
    rid: str,
    variant: str,
    accel: str,
    shape: str,
    timeout: int,
    wait: bool,
    retries: int,
    interval: float,
) -> Any:
    req_id = str(uuid.uuid4())
    max_retries = retries if retries > 0 else (10 if wait else 0)
    base_interval = max(5.0, interval)
    rate_limit_hits = 0

    for attempt in range(max_retries + 1):
        try:
            return call_mcp(
                project,
                "create_runtime",
                {
                    "requestId": req_id,
                    "runtimeId": rid,
                    "runtime": {
                        "runtimeSpec": {
                            "variant": variant,
                            "accelerator": accel,
                            "shape": shape,
                        }
                    },
                },
                timeout=timeout,
            )
        except Exception as exc:
            msg = str(exc)
            lower = msg.lower()
            is_rate_limit = "resource_exhausted" in lower or "429" in lower
            is_retryable = (
                is_rate_limit
                or "precondition check failed" in lower
                or "failed_precondition" in lower
                or "deadline_exceeded" in lower
                or "timed out" in lower
                or "503" in lower
            )
            if not is_retryable or attempt >= max_retries:
                raise

            if "deadline_exceeded" not in lower and "timed out" not in lower:
                req_id = str(uuid.uuid4())

            if is_rate_limit:
                rate_limit_hits += 1
                delay = min(120.0, base_interval * (2**rate_limit_hits))
            else:
                delay = base_interval

            print(
                f"[colab-api] {accel} 暂不可用 ({msg.splitlines()[0]})，"
                f"{delay:.0f}s 后第 {attempt + 1}/{max_retries} 次重试...",
                file=sys.stderr,
                flush=True,
            )
            time.sleep(delay)


def main() -> int:
    parser = argparse.ArgumentParser(description="Colab Public MCP/API helper")
    parser.add_argument("--project", help="GCP quota project ID (overrides config)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_set = sub.add_parser("set-project", help="Save default GCP quota project ID")
    p_set.add_argument("project_id")

    sub.add_parser("get-project", help="Print configured GCP quota project ID")
    sub.add_parser("specs", help="List eligible runtime specs")
    sub.add_parser("runtimes", help="List active runtimes")
    sub.add_parser("subscription", help="Get Colab subscription tier")

    p_create = sub.add_parser("create", help="Create a Colab runtime via Public MCP/API")
    p_create.add_argument("--gpu", help="GPU accelerator (e.g. T4, L4, A100, G4, H100)")
    p_create.add_argument("--tpu", help="TPU accelerator (e.g. V5E1, V6E1)")
    p_create.add_argument("--high-mem", action="store_true", help="Request SHAPE_HIGHMEM")
    p_create.add_argument("--id", dest="runtime_id", help="Optional runtime ID")
    p_create.add_argument("--timeout", type=int, default=180)
    p_create.add_argument("--wait", action="store_true", help="Poll gently when capacity is temporarily unavailable")
    p_create.add_argument("--retries", type=int, default=0, help="Max retry attempts (implies --wait; default 10 with --wait)")
    p_create.add_argument("--interval", type=float, default=15.0, help="Polling interval in seconds (min 5, default 15)")

    p_get = sub.add_parser("get", help="Get runtime details")
    p_get.add_argument("runtime")

    p_del = sub.add_parser("delete", help="Delete a runtime")
    p_del.add_argument("runtime")

    p_sess = sub.add_parser("sessions", help="List sessions on a runtime")
    p_sess.add_argument("runtime")

    p_exec = sub.add_parser("exec", help="Execute Python code on a runtime")
    p_exec.add_argument("runtime")
    grp = p_exec.add_mutually_exclusive_group(required=True)
    grp.add_argument("--code", help="Inline Python code")
    grp.add_argument("--file", help="Path to local Python file")
    p_exec.add_argument("--session", help="Optional Jupyter session resource name")
    p_exec.add_argument("--timeout", type=int, default=600)

    args = parser.parse_args()

    if args.cmd == "set-project":
        cfg = load_config()
        cfg["quota_project"] = args.project_id.strip()
        save_config(cfg)
        print(json.dumps({"quota_project": cfg["quota_project"], "config": str(CONFIG_PATH)}, ensure_ascii=False))
        return 0

    if args.cmd == "get-project":
        print(resolve_project(args.project))
        return 0

    project = resolve_project(args.project)

    if args.cmd == "specs":
        out = call_mcp(project, "list_runtime_specs")
    elif args.cmd == "runtimes":
        out = call_mcp(project, "list_runtimes")
    elif args.cmd == "subscription":
        out = call_mcp(project, "get_subscription")
    elif args.cmd == "create":
        if args.gpu:
            variant, accel = "VARIANT_GPU", args.gpu.upper()
        elif args.tpu:
            variant, accel = "VARIANT_TPU", args.tpu.upper()
        else:
            variant, accel = "VARIANT_CPU", "NONE"
        shape = "SHAPE_HIGHMEM" if args.high_mem else "SHAPE_STANDARD"
        rid = args.runtime_id or f"leo-{uuid.uuid4().hex[:12]}"
        out = create_runtime_with_wait(
            project=project,
            rid=rid,
            variant=variant,
            accel=accel,
            shape=shape,
            timeout=args.timeout,
            wait=args.wait,
            retries=args.retries,
            interval=args.interval,
        )
    elif args.cmd == "get":
        out = call_mcp(project, "get_runtime", {"name": normalize_runtime_name(args.runtime)})
    elif args.cmd == "delete":
        out = call_mcp(project, "delete_runtime", {"name": normalize_runtime_name(args.runtime), "allowMissing": True})
    elif args.cmd == "sessions":
        out = call_mcp(project, "list_sessions", {"parent": normalize_runtime_name(args.runtime)})
    elif args.cmd == "exec":
        code = args.code if args.code is not None else Path(args.file).read_text(encoding="utf-8")
        exec_args: dict[str, Any] = {
            "runtime": normalize_runtime_name(args.runtime),
            "code": code,
        }
        if args.session:
            exec_args["session"] = args.session
        out = call_mcp(project, "execute_code", exec_args, timeout=args.timeout)
    else:
        parser.error(f"Unknown command: {args.cmd}")
        return 2

    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"[colab-api] ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
