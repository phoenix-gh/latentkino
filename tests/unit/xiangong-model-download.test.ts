/** 验证仙宫云远端脚本的模型加速域名改写、内网代理绕过与失败回退原始源行为。 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

const WORKER_PATH = resolve('src/features/cloud/xiangong-worker.py');

function findPythonExecutable(): string | undefined {
  const home = homedir();
  const candidates = [
    process.env.PYTHON,
    'python3',
    'python',
    join(home, 'miniconda3', 'python.exe'),
    join(home, 'anaconda3', 'python.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'Python', 'Python313', 'python.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'python.exe'),
    join(home, 'AppData', 'Local', 'Programs', 'Python', 'Python311', 'python.exe'),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (candidate.includes('\\') || candidate.includes('/')) {
      if (!existsSync(candidate)) continue;
    }
    const probe = spawnSync(
      candidate,
      ['-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 8) else 1)'],
      { encoding: 'utf8' },
    );
    if (probe.status === 0) return candidate;
  }
  return undefined;
}

const PYTHON_BIN = findPythonExecutable();

function runWorkerPythonScript(scriptBody: string) {
  if (!PYTHON_BIN) {
    throw new Error('未找到可用的 Python 3 运行时，无法执行 xiangong-worker.py 单元测试。');
  }
  const loader = [
    'import importlib.util, json, sys, types',
    // Windows 测试环境缺少 Linux 专用的 fcntl 模块，加载脚本前注入轻量桩模块。
    'if "fcntl" not in sys.modules:',
    '    stub = types.ModuleType("fcntl")',
    '    stub.LOCK_EX = 2',
    '    stub.LOCK_NB = 4',
    '    stub.flock = lambda *args, **kwargs: None',
    '    sys.modules["fcntl"] = stub',
    `spec = importlib.util.spec_from_file_location("xiangong_worker", ${JSON.stringify(WORKER_PATH)})`,
    'worker = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(worker)',
    scriptBody,
  ].join('\n');

  const result = spawnSync(PYTHON_BIN, ['-c', loader], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `Python 断言失败 (exit ${result.status}):\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );
  }
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines.at(-1) ?? 'null');
}

test('resolve_download_candidates 按仙宫云官方文档改写 HuggingFace 域名并正确处理 HF_ENDPOINT 与去重', () => {
  const result = runWorkerPythonScript(`
import os

def resolve_with_env(url, hf_endpoint=None):
    if hf_endpoint is None:
        os.environ.pop("HF_ENDPOINT", None)
    else:
        os.environ["HF_ENDPOINT"] = hf_endpoint
    return worker.resolve_download_candidates(url)

hf_url = "https://huggingface.co/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true"
www_hf_url = "https://www.huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/video.safetensors"
hf_mirror_url = "https://hf-mirror.com/Comfy-Org/MiniMax-H3/resolve/main/vae/video.safetensors"
civitai_url = "https://civitai.com/api/download/models/12345"

payload = {
    "default_hf": resolve_with_env(hf_url, None),
    "same_xgpu_env": resolve_with_env(hf_url, "http://hf.x-gpu.com/"),
    "external_env": resolve_with_env(hf_url, "https://hf-mirror.com"),
    "custom_xgpu_env": resolve_with_env(hf_url, "http://hf2.x-gpu.com"),
    "origin_env": resolve_with_env(hf_url, "https://huggingface.co"),
    "www_hf": resolve_with_env(www_hf_url, None),
    "hf_mirror_input": resolve_with_env(hf_mirror_url, None),
    "non_hf": resolve_with_env(civitai_url, "https://hf-mirror.com"),
}
print(json.dumps(payload, ensure_ascii=False))
`);

  expect(result.default_hf).toEqual([
    {
      url: 'http://hf.x-gpu.com/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
      label: '仙宫云加速源',
      accelerated: true,
    },
    {
      url: 'https://huggingface.co/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
      label: '原始源',
      accelerated: false,
    },
  ]);

  expect(result.same_xgpu_env).toEqual(result.default_hf);

  expect(result.external_env).toEqual([
    {
      url: 'http://hf.x-gpu.com/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
      label: '仙宫云加速源',
      accelerated: true,
    },
    {
      url: 'https://hf-mirror.com/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
      label: '环境镜像源',
      accelerated: true,
    },
    {
      url: 'https://huggingface.co/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
      label: '原始源',
      accelerated: false,
    },
  ]);

  expect(result.custom_xgpu_env.map((item: { url: string }) => item.url)).toEqual([
    'http://hf2.x-gpu.com/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
    'http://hf.x-gpu.com/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
    'https://huggingface.co/Wan-AI/Wan2.2-Animate-14B/resolve/main/model.safetensors?download=true',
  ]);

  expect(result.origin_env).toEqual(result.default_hf);
  expect(result.www_hf[0].url).toBe(
    'http://hf.x-gpu.com/Comfy-Org/MiniMax-H3/resolve/main/vae/video.safetensors',
  );
  expect(result.hf_mirror_input[0].url).toBe(
    'http://hf.x-gpu.com/Comfy-Org/MiniMax-H3/resolve/main/vae/video.safetensors',
  );
  expect(result.non_hf).toEqual([
    {
      url: 'https://civitai.com/api/download/models/12345',
      label: '原始源',
      accelerated: false,
    },
  ]);
});

test('XiangongProxyHandler 对仙宫云内网域名和私有节点直连，对外网原始源保持代理配置', () => {
  const result = runWorkerPythonScript(`
import urllib.request

handler = worker.XiangongProxyHandler({"http": "http://127.0.0.1:18888", "https": "http://127.0.0.1:18888"})
called = []

def fake_super(self, req, proxy, kind):
    called.append((req.full_url, proxy, kind))
    return "PROXIED"

orig_proxy_open = urllib.request.ProxyHandler.proxy_open
urllib.request.ProxyHandler.proxy_open = fake_super
try:
    r_hf_mirror = handler.proxy_open(urllib.request.Request("http://hf.x-gpu.com/org/repo/resolve/main/a.safetensors"), "http://127.0.0.1:18888", "http")
    r_cache_node = handler.proxy_open(urllib.request.Request("http://10.8.0.12/cache/a.safetensors"), "http://127.0.0.1:18888", "http")
    r_origin = handler.proxy_open(urllib.request.Request("https://huggingface.co/org/repo/resolve/main/a.safetensors"), "http://127.0.0.1:18888", "https")
    r_loopback = handler.proxy_open(urllib.request.Request("http://127.0.0.1:9999/test"), "http://127.0.0.1:18888", "http")
finally:
    urllib.request.ProxyHandler.proxy_open = orig_proxy_open

print(json.dumps({
    "hf_mirror": r_hf_mirror,
    "cache_node": r_cache_node,
    "origin": r_origin,
    "loopback": r_loopback,
    "proxied_urls": [item[0] for item in called],
}, ensure_ascii=False))
`);

  expect(result.hf_mirror).toBeNull();
  expect(result.cache_node).toBeNull();
  expect(result.origin).toBe('PROXIED');
  expect(result.loopback).toBe('PROXIED');
  expect(result.proxied_urls).toEqual([
    'https://huggingface.co/org/repo/resolve/main/a.safetensors',
    'http://127.0.0.1:9999/test',
  ]);
});

test('download_bytes 优先走仙宫云加速源（支持分片与冷缓存 200 单流），并在 401/HTML/分片失败/连接拒绝时自动回退原始源', () => {
  const result = runWorkerPythonScript(`
import errno
import http.server
import os
from pathlib import Path
import socket
import socketserver
import tempfile
import threading
import time

payload = bytes((i * 31 + 7) % 256 for i in range(128 * 1024))
worker.MULTIPART_THRESHOLD_BYTES = 64 * 1024
worker.MULTIPART_MIN_PART_BYTES = 32 * 1024
worker.time.sleep = lambda _seconds: None

class ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

def start_mock_server(handler_fn):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            handler_fn(self)
        def log_message(self, format, *args):
            pass
    server = ThreadedServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"

def serve_range_ok(handler, data, hits):
    hits.append(handler.headers.get("Range") or "GET")
    range_header = handler.headers.get("Range")
    if range_header and range_header.startswith("bytes="):
        start_str, end_str = range_header[6:].split("-", 1)
        start = int(start_str)
        end = int(end_str) if end_str else len(data) - 1
        chunk = data[start : end + 1]
        handler.send_response(206)
        handler.send_header("Content-Type", "application/octet-stream")
        handler.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        handler.send_header("Content-Length", str(len(chunk)))
        handler.end_headers()
        handler.wfile.write(chunk)
        return
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)

logs = []
worker.progress = lambda message: logs.append(message)
original_resolve = worker.resolve_download_candidates

def run_case(candidates, suffix=".safetensors"):
    logs.clear()
    worker.resolve_download_candidates = lambda _url: candidates
    with tempfile.TemporaryDirectory() as tmp:
        partial = Path(tmp) / ("demo" + suffix)
        worker.download_bytes("https://huggingface.co/org/repo/resolve/main/demo" + suffix, partial)
        return partial.read_bytes(), list(logs)

# 1. 加速源正常分片下载，绝不触发原始源
mirror_hits_1 = []
origin_hits_1 = []
s_m1, u_m1 = start_mock_server(lambda h: serve_range_ok(h, payload, mirror_hits_1))
s_o1, u_o1 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_1))

# 2. 加速源冷缓存忽略 Range 直接返回 200 单流，直接完成不回退
mirror_hits_2 = []
def serve_200_only(handler):
    mirror_hits_2.append(handler.headers.get("Range") or "GET")
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Content-Length", str(len(payload)))
    handler.end_headers()
    handler.wfile.write(payload)
s_m2, u_m2 = start_mock_server(serve_200_only)

# 3. 加速源返回 401（仙宫云文档明确提到的常见报错）立即回退原始源
mirror_hits_3 = []
origin_hits_3 = []
def serve_401(handler):
    mirror_hits_3.append(handler.path)
    handler.send_response(401)
    handler.end_headers()
s_m3, u_m3 = start_mock_server(serve_401)
s_o3, u_o3 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_3))

# 4. 加速源返回 200 text/html 维护页，拦截并回退原始源
origin_hits_4 = []
def serve_html_200(handler):
    body = b"<html><body>mirror error</body></html>"
    handler.send_response(200)
    handler.send_header("Content-Type", "text/html; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)
s_m4, u_m4 = start_mock_server(serve_html_200)
s_o4, u_o4 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_4))

# 5. 加速源探测 206 成功，但实际分片返回非 206（200），并发池中止并回退原始源
origin_hits_5 = []
def serve_broken_range(handler):
    if handler.headers.get("Range") == "bytes=0-0":
        serve_range_ok(handler, payload, [])
        return
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Content-Length", "10")
    handler.end_headers()
    handler.wfile.write(b"0123456789")
s_m5, u_m5 = start_mock_server(serve_broken_range)
s_o5, u_o5 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_5))

# 6. 三级回退：仙宫云 404 -> 环境镜像 500 -> 原始源成功
env_hits_6 = []
origin_hits_6 = []
def serve_status(code, hits):
    def inner(handler):
        hits.append(code)
        handler.send_response(code)
        handler.end_headers()
    return inner
s_m6a, u_m6a = start_mock_server(serve_status(404, []))
s_m6b, u_m6b = start_mock_server(serve_status(500, env_hits_6))
s_o6, u_o6 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_6))

# 7. 获取一个已关闭端口，验证连接被拒绝时仅尝试 1 次立即快速失败并回退
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
closed_port = sock.getsockname()[1]
sock.close()
origin_hits_7 = []
s_o7, u_o7 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_7))

# 8. 全部源均失败时，报错同时交代原始源和加速源原因
s_o8, u_o8 = start_mock_server(serve_status(404, []))

# 10. 小文件（小于分片阈值）与 416 Range Not Satisfiable 均在同源自动切换为单流下载
small_payload = b"small-safetensors-header-and-weights"
small_hits = []
s_small, u_small = start_mock_server(lambda h: serve_range_ok(h, small_payload, small_hits))
hits_416 = []
def serve_416_then_get(handler):
    range_header = handler.headers.get("Range")
    hits_416.append(range_header or "GET")
    if range_header:
        handler.send_response(416)
        handler.end_headers()
        return
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Content-Length", str(len(small_payload)))
    handler.end_headers()
    handler.wfile.write(small_payload)
s_416, u_416 = start_mock_server(serve_416_then_get)

try:
    b1, logs1 = run_case([
        {"url": u_m1 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o1 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])
    b2, logs2 = run_case([
        {"url": u_m2 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o1 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])
    b3, logs3 = run_case([
        {"url": u_m3 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o3 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])
    case3_mirror_hits = len(mirror_hits_3)
    b4, logs4 = run_case([
        {"url": u_m4 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o4 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])
    b5, logs5 = run_case([
        {"url": u_m5 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o5 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])
    b6, logs6 = run_case([
        {"url": u_m6a + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_m6b + "/model.safetensors", "label": "环境镜像源", "accelerated": True},
        {"url": u_o6 + "/model.safetensors", "label": "原始源", "accelerated": False},
    ])

    refused_attempts = [0]
    orig_open_url = worker.open_url
    def counting_open_url(target_url, headers, timeout=120):
        if f":{closed_port}/" in target_url:
            refused_attempts[0] += 1
        return orig_open_url(target_url, headers, timeout=timeout)
    worker.open_url = counting_open_url
    try:
        b7, logs7 = run_case([
            {"url": f"http://127.0.0.1:{closed_port}/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
            {"url": u_o7 + "/model.safetensors", "label": "原始源", "accelerated": False},
        ])
    finally:
        worker.open_url = orig_open_url

    all_failed_error = None
    try:
        run_case([
            {"url": u_m3 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
            {"url": u_o8 + "/model.safetensors", "label": "原始源", "accelerated": False},
        ])
    except ValueError as err:
        all_failed_error = str(err)

    # 9. 本地磁盘满（ENOSPC）不得回退到原始源
    disk_full_error = None
    origin_hits_9 = []
    s_o9, u_o9 = start_mock_server(lambda h: serve_range_ok(h, payload, origin_hits_9))
    orig_download_candidate = worker.download_from_candidate
    def fake_enospc(*_args, **_kwargs):
        worker.check_local_write_error(OSError(errno.ENOSPC, "No space left on device"))
    worker.download_from_candidate = fake_enospc
    try:
        run_case([
            {"url": u_m1 + "/model.safetensors", "label": "仙宫云加速源", "accelerated": True},
            {"url": u_o9 + "/model.safetensors", "label": "原始源", "accelerated": False},
        ])
    except ValueError as err:
        disk_full_error = str(err)
    finally:
        worker.download_from_candidate = orig_download_candidate
        s_o9.shutdown()
        s_o9.server_close()

    b_small, _ = run_case([
        {"url": u_small + "/small.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o1 + "/small.safetensors", "label": "原始源", "accelerated": False},
    ])
    b_416, _ = run_case([
        {"url": u_416 + "/no-range.safetensors", "label": "仙宫云加速源", "accelerated": True},
        {"url": u_o1 + "/no-range.safetensors", "label": "原始源", "accelerated": False},
    ])

    print(json.dumps({
        "case1_ok": b1 == payload,
        "case1_mirror_hits": len(mirror_hits_1),
        "case1_origin_hits": len(origin_hits_1),
        "case1_logs": logs1,
        "case2_ok": b2 == payload,
        "case2_mirror_hits": len(mirror_hits_2),
        "case2_origin_hits": len(origin_hits_1),
        "case3_ok": b3 == payload,
        "case3_mirror_hits": case3_mirror_hits,
        "case3_origin_hits": len(origin_hits_3),
        "case3_logs": logs3,
        "case4_ok": b4 == payload,
        "case4_origin_hits": len(origin_hits_4),
        "case4_logs": logs4,
        "case5_ok": b5 == payload,
        "case5_origin_hits": len(origin_hits_5),
        "case5_logs": logs5,
        "case6_ok": b6 == payload,
        "case6_env_hits": len(env_hits_6),
        "case6_origin_hits": len(origin_hits_6),
        "case6_logs": logs6,
        "case7_ok": b7 == payload,
        "case7_origin_hits": len(origin_hits_7),
        "case7_refused_attempts": refused_attempts[0],
        "case8_error": all_failed_error,
        "case9_error": disk_full_error,
        "case9_origin_hits": len(origin_hits_9),
        "case10_small_ok": b_small == small_payload,
        "case10_small_hits": small_hits,
        "case10_416_ok": b_416 == small_payload,
        "case10_416_hits": hits_416,
    }, ensure_ascii=False))
finally:
    worker.resolve_download_candidates = original_resolve
    for server in (s_m1, s_o1, s_m2, s_m3, s_o3, s_m4, s_o4, s_m5, s_o5, s_m6a, s_m6b, s_o6, s_o7, s_o8, s_small, s_416):
        server.shutdown()
        server.server_close()
`);

  expect(result.case1_ok).toBe(true);
  expect(result.case1_mirror_hits).toBeGreaterThanOrEqual(5);
  expect(result.case1_origin_hits).toBe(0);
  expect(result.case1_logs[0]).toContain('仙宫云加速源');

  expect(result.case2_ok).toBe(true);
  expect(result.case2_mirror_hits).toBe(1);
  expect(result.case2_origin_hits).toBe(0);

  expect(result.case3_ok).toBe(true);
  expect(result.case3_mirror_hits).toBe(1);
  expect(result.case3_origin_hits).toBeGreaterThanOrEqual(5);
  expect(
    result.case3_logs.some(
      (line: string) => line.includes('HTTP 401') && line.includes('回退到原始源'),
    ),
  ).toBe(true);

  expect(result.case4_ok).toBe(true);
  expect(result.case4_origin_hits).toBeGreaterThanOrEqual(5);
  expect(
    result.case4_logs.some(
      (line: string) => line.includes('text/html') && line.includes('回退到原始源'),
    ),
  ).toBe(true);

  expect(result.case5_ok).toBe(true);
  expect(result.case5_origin_hits).toBeGreaterThanOrEqual(5);
  expect(
    result.case5_logs.some(
      (line: string) => line.includes('服务端没有返回指定分片') && line.includes('回退到原始源'),
    ),
  ).toBe(true);

  expect(result.case6_ok).toBe(true);
  expect(result.case6_env_hits).toBe(2);
  expect(result.case6_origin_hits).toBeGreaterThanOrEqual(5);
  expect(result.case6_logs.some((line: string) => line.includes('回退到环境镜像源'))).toBe(true);
  expect(result.case6_logs.some((line: string) => line.includes('回退到原始源'))).toBe(true);

  expect(result.case7_ok).toBe(true);
  expect(result.case7_origin_hits).toBeGreaterThanOrEqual(5);
  expect(result.case7_refused_attempts).toBe(1);

  expect(result.case8_error).toContain('原始源下载失败（HTTP 404）');
  expect(result.case8_error).toContain('仙宫云加速源同样失败（HTTP 401）');

  expect(result.case9_error).toContain('磁盘空间不足');
  expect(result.case9_origin_hits).toBe(0);

  expect(result.case10_small_ok).toBe(true);
  expect(result.case10_small_hits).toEqual(['bytes=0-0', 'GET']);
  expect(result.case10_416_ok).toBe(true);
  expect(result.case10_416_hits).toEqual(['bytes=0-0', 'GET']);
});
