"""仙宫云 ComfyUI 的 SSH 远端任务脚本。零第三方依赖，结果通过标准输出 JSON 返回。"""
import concurrent.futures
from contextlib import contextmanager
import errno
import fcntl
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

LOCAL = Path.home() / ".mk-studio"
PROGRESS_LOCK = threading.Lock()
COMMON_COMFY_DIRS = [
    "/root/ComfyUI",
    "/root/comfyui",
    "/workspace/ComfyUI",
    "/opt/ComfyUI",
    "/app/ComfyUI",
    "/ComfyUI",
    "/root/autodl-tmp/ComfyUI",
    str(Path.home() / "ComfyUI"),
]
MODEL_CATEGORIES = [
    "checkpoints",
    "diffusion_models",
    "text_encoders",
    "vae",
    "loras",
    "embeddings",
    "upscale_models",
    "latent_upscale_models",
    "controlnet",
    "clip_vision",
    "unet",
    "clip",
]
SAFE_ENV_KEYS = {
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "all_proxy",
    "ALL_PROXY",
    "no_proxy",
    "NO_PROXY",
    "HF_ENDPOINT",
    "PIP_INDEX_URL",
    "PIP_EXTRA_INDEX_URL",
    "PIP_TRUSTED_HOST",
}
RETRYABLE_STATUSES = {429, 500, 502, 503, 504}
USER_AGENT = "MK-Video-Studio/1.0"
# 仙宫云官方文档指定的内网 HuggingFace 加速域名（仅容器实例内网可达，使用 HTTP）。
XIANGONG_HF_MIRROR = "http://hf.x-gpu.com"
XIANGONG_INTERNAL_DOMAIN = "x-gpu.com"
HF_SOURCE_HOSTS = {"huggingface.co", "www.huggingface.co", "hf-mirror.com"}
INVALID_BINARY_CONTENT_TYPES = {"text/html", "application/xhtml+xml", "application/json"}
DISK_FULL_ERRNOS = {
    code for code in (errno.ENOSPC, getattr(errno, "EDQUOT", None)) if code is not None
}
MULTIPART_THRESHOLD_BYTES = 32 * 1024**2
MULTIPART_MIN_PART_BYTES = 16 * 1024**2


def ensure_local_dir():
    global LOCAL
    try:
        LOCAL.mkdir(parents=True, exist_ok=True)
    except OSError:
        LOCAL = Path(tempfile.gettempdir()) / "mk-studio-xiangong"
        LOCAL.mkdir(parents=True, exist_ok=True)


def progress(message):
    with PROGRESS_LOCK:
        print(json.dumps({"progress": message}, ensure_ascii=False), file=sys.stderr, flush=True)


def console_line(raw):
    line = raw.decode("utf-8", errors="replace").strip()
    line = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line)
    # 脱敏 URL 中的认证信息，避免凭据进入界面日志。
    line = re.sub(r"(https?://)[^/\s]+@", r"\1***@", line, flags=re.I)
    line = re.sub(r"(https?://[^\s?#]+)\?[^\s]+", r"\1?***", line, flags=re.I)
    line = re.sub(r"(?i)\b(Bearer|Basic)\s+[^\s]+", r"\1 ***", line)
    if line:
        progress(line[:2000])


@contextmanager
def stream_log(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab") as writer, path.open("rb") as reader:
        reader.seek(0, os.SEEK_END)
        stopped = threading.Event()

        def follow():
            pending = b""
            while True:
                finished = stopped.is_set()
                chunk = reader.read(65536)
                if chunk:
                    lines = re.split(b"[\r\n]", pending + chunk)
                    pending = lines.pop()
                    for line in lines:
                        console_line(line)
                    pending = pending[:8192]
                elif finished:
                    console_line(pending)
                    return
                else:
                    stopped.wait(0.25)

        thread = threading.Thread(target=follow, daemon=True)
        thread.start()
        try:
            yield writer
        finally:
            stopped.set()
            thread.join()


def run_cmd(*args, cwd=None, log_name="xiangong-setup.log", env=None):
    command = " ".join(Path(str(part)).name for part in args[:4] if not str(part).startswith("http"))
    progress("执行 " + command)
    log_path = LOCAL / log_name
    run_env = {**os.environ, **(env or {}), "PYTHONUNBUFFERED": "1"}
    with stream_log(log_path) as log:
        try:
            started = time.monotonic()
            with subprocess.Popen(
                args,
                cwd=cwd,
                stdout=log,
                stderr=subprocess.STDOUT,
                env=run_env,
            ) as proc:
                while True:
                    try:
                        if proc.wait(timeout=15):
                            raise subprocess.CalledProcessError(proc.returncode, args)
                        break
                    except subprocess.TimeoutExpired:
                        progress(f"{command} · 已运行 {int(time.monotonic() - started)} 秒")
        except subprocess.CalledProcessError as error:
            raise ValueError(f"{command} 退出码 {error.returncode}。详细输出见 {log_path}。") from error


def format_bytes(size):
    return f"{size / 2**30:.1f} GiB" if size >= 2**30 else f"{size / 2**20:.0f} MiB"


def transfer_message(label, done, total, started):
    elapsed = max(time.monotonic() - started, 0.001)
    amount = format_bytes(done) + (" / " + format_bytes(total) if total else "")
    percent = f" · {done * 100 // total}%" if total else ""
    return f"{label} · {amount}{percent} · {done / elapsed / 2**20:.1f} MiB/s"


def checksum(path):
    digest = hashlib.md5()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(4 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_flag_values(cmdline, flag):
    values = []
    index = 0
    while index < len(cmdline):
        arg = cmdline[index]
        if arg == flag and index + 1 < len(cmdline):
            values.append(cmdline[index + 1])
            index += 2
            continue
        if arg.startswith(flag + "="):
            values.append(arg.split("=", 1)[1])
        index += 1
    return values


def read_proc_environ(pid):
    env = {}
    try:
        raw = Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return env
    for item in raw.split(b"\x00"):
        if b"=" not in item:
            continue
        key, value = item.split(b"=", 1)
        try:
            env[key.decode("utf-8")] = value.decode("utf-8")
        except UnicodeDecodeError:
            continue
    return env


def looks_like_comfy_dir(directory):
    return (
        directory.is_dir()
        and (directory / "main.py").is_file()
        and ((directory / "comfy").is_dir() or (directory / "custom_nodes").is_dir() or (directory / "nodes.py").is_file())
    )


def find_comfy_process():
    proc_root = Path("/proc")
    if not proc_root.is_dir():
        return None
    current_pid = os.getpid()
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        if pid == current_pid:
            continue
        try:
            raw_cmdline = (entry / "cmdline").read_bytes()
            if not raw_cmdline:
                continue
            cmdline = [part.decode("utf-8", errors="replace") for part in raw_cmdline.split(b"\x00") if part]
            if len(cmdline) < 2:
                continue
            exe_name = Path(cmdline[0]).name.lower()
            if "python" not in exe_name:
                continue
            cwd = Path(os.readlink(entry / "cwd"))
            script_path = None
            for arg in cmdline[1:]:
                if arg.startswith("-"):
                    continue
                if Path(arg).name == "main.py":
                    candidate = Path(arg)
                    if not candidate.is_absolute():
                        candidate = cwd / candidate
                    if looks_like_comfy_dir(candidate.parent):
                        script_path = candidate
                        break
            if not script_path:
                continue
            comfy_dir = script_path.parent
            try:
                real_exe = os.readlink(entry / "exe")
            except OSError:
                real_exe = cmdline[0]
            proc_environ = read_proc_environ(pid)
            # 优先保留 cmdline[0] 指向的 venv/conda python，按原进程的 PATH 解析，避免丢失虚拟环境。
            python_cmd = Path(cmdline[0])
            if not python_cmd.is_absolute():
                resolved = shutil.which(cmdline[0], path=proc_environ.get("PATH")) or shutil.which(
                    cmdline[0]
                )
                python_path = resolved or real_exe
            elif python_cmd.exists():
                python_path = str(python_cmd)
            else:
                python_path = real_exe
            port_values = parse_flag_values(cmdline, "--port")
            port = 8188
            if port_values:
                try:
                    parsed_port = int(port_values[-1])
                    if 1 <= parsed_port <= 65535:
                        port = parsed_port
                except ValueError:
                    pass
            base_values = parse_flag_values(cmdline, "--base-directory")
            base_dir = Path(base_values[-1]) if base_values else None
            if base_dir and not base_dir.is_absolute():
                base_dir = cwd / base_dir
            extra_configs = []
            for item in parse_flag_values(cmdline, "--extra-model-paths-config"):
                cfg = Path(item)
                if not cfg.is_absolute():
                    cfg = cwd / cfg
                extra_configs.append(cfg)
            return {
                "pid": pid,
                "cmdline": cmdline,
                "cwd": str(cwd),
                "exe": real_exe,
                "python": python_path,
                "comfy_dir": comfy_dir,
                "base_dir": base_dir,
                "extra_configs": extra_configs,
                "port": port,
                "environ": proc_environ,
            }
        except OSError:
            continue
    return None


def inherit_network_env(proc_info):
    """非交互 SSH 不会加载登录 profile；补齐容器或 ComfyUI 进程里的代理与镜像变量。"""
    if proc_info:
        for key in SAFE_ENV_KEYS:
            if key not in os.environ and proc_info["environ"].get(key):
                os.environ[key] = proc_info["environ"][key]
    env_file = Path("/etc/environment")
    if env_file.is_file():
        try:
            for line in env_file.read_text(errors="replace").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key in SAFE_ENV_KEYS and key not in os.environ and value:
                    os.environ[key] = value
        except OSError:
            pass


def parse_extra_model_paths(config_paths):
    """轻量解析 extra_model_paths.yaml，识别额外挂载目录中已有的模型文件。"""
    category_dirs = {}
    for cfg in config_paths:
        if not cfg.is_file():
            continue
        try:
            lines = cfg.read_text(errors="replace").splitlines()
        except OSError:
            continue
        current_base = None
        current_indent = None
        multiline_key = None
        for raw in lines:
            stripped = raw.split("#", 1)[0].rstrip()
            if not stripped.strip():
                continue
            indent = len(stripped) - len(stripped.lstrip(" "))
            content = stripped.strip()
            if indent == 0 and content.endswith(":"):
                current_base = None
                current_indent = None
                multiline_key = None
                continue
            if multiline_key and current_indent is not None and indent > current_indent:
                target = Path(content)
                if not target.is_absolute() and current_base:
                    target = current_base / target
                category_dirs.setdefault(multiline_key, []).append(target)
                continue
            multiline_key = None
            if ":" not in content:
                continue
            key, raw_value = content.split(":", 1)
            key = key.strip()
            value = raw_value.strip().strip('"').strip("'")
            if key == "base_path" and value:
                base_candidate = Path(value)
                current_base = base_candidate if base_candidate.is_absolute() else (cfg.parent / base_candidate)
                continue
            if value == "|":
                multiline_key = key
                current_indent = indent
                continue
            if not value:
                continue
            target = Path(value)
            if not target.is_absolute() and current_base:
                target = current_base / target
            category_dirs.setdefault(key, []).append(target)
    return category_dirs


def guess_python(comfy_dir):
    candidates = [
        comfy_dir / "venv/bin/python",
        comfy_dir / ".venv/bin/python",
        comfy_dir.parent / "venv/bin/python",
        comfy_dir.parent / ".venv/bin/python",
        comfy_dir.parent / "comfy_env/bin/python",
        Path("/opt/conda/bin/python"),
        Path("/root/miniconda3/bin/python"),
        Path("/root/anaconda3/bin/python"),
    ]
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    found = shutil.which("python3")
    return found or sys.executable


def detect_environment(configured_comfy_dir=None):
    proc_info = find_comfy_process()
    inherit_network_env(proc_info)

    comfy_dir = None
    if configured_comfy_dir:
        candidate = Path(configured_comfy_dir).expanduser()
        if not candidate.is_dir() or not (candidate / "main.py").is_file():
            raise ValueError(f"指定的 ComfyUI 目录无效，未找到 main.py：{configured_comfy_dir}")
        comfy_dir = candidate
    elif proc_info:
        comfy_dir = proc_info["comfy_dir"]
    else:
        for raw_dir in COMMON_COMFY_DIRS:
            candidate = Path(raw_dir)
            if looks_like_comfy_dir(candidate):
                comfy_dir = candidate
                break
    if not comfy_dir:
        raise ValueError("未能自动探测到 ComfyUI 目录，请在实例连接配置中手动填写 ComfyUI 目录。")

    same_comfy = (
        proc_info is not None
        and proc_info["comfy_dir"].resolve() == comfy_dir.resolve()
    )
    python_path = proc_info["python"] if same_comfy else guess_python(comfy_dir)
    base_dir = proc_info["base_dir"] if same_comfy and proc_info["base_dir"] else comfy_dir
    models_dir = base_dir / "models"
    custom_nodes_dir = (
        base_dir / "custom_nodes"
        if (base_dir / "custom_nodes").exists()
        else comfy_dir / "custom_nodes"
    )
    extra_configs = [comfy_dir / "extra_model_paths.yaml"]
    if same_comfy:
        extra_configs.extend(proc_info["extra_configs"])
    extra_model_dirs = parse_extra_model_paths(extra_configs)

    return {
        "comfy_dir": comfy_dir,
        "python_path": python_path,
        "models_dir": models_dir,
        "custom_nodes_dir": custom_nodes_dir,
        "extra_model_dirs": extra_model_dirs,
        "proc": proc_info if same_comfy else None,
        "port": proc_info["port"] if same_comfy else 8188,
    }


def normalize_github_repo(url):
    raw = (url or "").strip()
    ssh_match = re.fullmatch(
        r"git@github\.com:([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9_][A-Za-z0-9_.-]*?)(?:\.git)?/?",
        raw,
        flags=re.I,
    )
    if ssh_match:
        return f"https://github.com/{ssh_match.group(1)}/{ssh_match.group(2)}"
    https_match = re.fullmatch(
        r"https?://(?:[^/@]+@)?github\.com/([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9_][A-Za-z0-9_.-]*?)(?:\.git)?/?",
        raw,
        flags=re.I,
    )
    if https_match:
        return f"https://github.com/{https_match.group(1)}/{https_match.group(2)}"
    return None


def scan_installed_plugins(custom_nodes_dir):
    repos = []
    folders = []
    if not custom_nodes_dir.is_dir():
        return repos, folders
    for entry in sorted(custom_nodes_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.name.startswith(".") or entry.name == "__pycache__" or not entry.is_dir():
            continue
        folders.append(entry.name.lower())
        if (entry / ".git").exists():
            origin = subprocess.run(
                ["git", "-C", str(entry), "config", "--local", "--get", "remote.origin.url"],
                capture_output=True,
                text=True,
            )
            if origin.returncode == 0:
                normalized = normalize_github_repo(origin.stdout)
                if normalized:
                    repos.append(normalized.lower())
    return sorted(set(repos)), sorted(set(folders))


def inspect_env(env):
    repos, folders = scan_installed_plugins(env["custom_nodes_dir"])
    return {
        "comfyDir": str(env["comfy_dir"]),
        "pythonPath": str(env["python_path"]),
        "modelsDir": str(env["models_dir"]),
        "customNodesDir": str(env["custom_nodes_dir"]),
        "installedRepos": repos,
        "installedFolders": folders,
        "comfyRunning": env["proc"] is not None,
    }


def apply_plugin(env, repo, installed, allow_existing_untracked=False):
    if not re.fullmatch(r"https://github\.com/[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*", repo):
        raise ValueError("插件仓库地址无效。")
    root = env["custom_nodes_dir"]
    root.mkdir(parents=True, exist_ok=True)
    folder_name = repo.rsplit("/", 1)[1]
    if "/" in folder_name or "\\" in folder_name or folder_name in {".", ".."}:
        raise ValueError("插件目录名无效。")
    target = root / folder_name
    stamp = LOCAL / ("xiangong-plugin-" + hashlib.sha256((str(root) + ":" + repo.lower()).encode()).hexdigest())

    if target.exists():
        origin_repo = None
        if (target / ".git").exists():
            origin = subprocess.run(
                ["git", "-C", str(target), "config", "--local", "--get", "remote.origin.url"],
                capture_output=True,
                text=True,
            )
            if origin.returncode == 0:
                origin_repo = normalize_github_repo(origin.stdout)
        same_origin = origin_repo is not None and origin_repo.lower() == repo.lower()
        if not installed:
            if not same_origin and origin_repo is not None:
                return {"changed": False}
            if not same_origin and not (target / ".git").exists():
                return {"changed": False}
            progress("移除插件 " + folder_name)
            shutil.rmtree(target)
            stamp.unlink(missing_ok=True)
            return {"changed": True}
        if not same_origin:
            if origin_repo is not None:
                if allow_existing_untracked:
                    progress("跳过已存在同名插件目录 " + folder_name)
                    return {"changed": False}
                raise ValueError("已有同名目录属于其他来源：" + folder_name)
            # 镜像预装或手动解压的同名插件目录（无 .git），直接复用避免覆盖用户环境。
            progress("复用已有插件 " + folder_name)
            return {"changed": False}
        # 同源插件目录已存在：只在之前由 Studio 跟踪过且 requirements 变动时补装依赖。
        requirements = target / "requirements.txt"
        if requirements.is_file() and stamp.exists():
            digest = checksum(requirements)
            if stamp.read_text().strip() != digest:
                run_cmd(env["python_path"], "-m", "pip", "install", "-r", str(requirements), cwd=target)
                stamp.write_text(digest)
                return {"changed": True}
        progress("复用已有插件 " + folder_name)
        return {"changed": False}

    if not installed:
        stamp.unlink(missing_ok=True)
        return {"changed": False}

    if not shutil.which("git"):
        raise ValueError("实例未安装 git，无法克隆插件仓库。")

    progress("安装插件 " + folder_name)
    with tempfile.TemporaryDirectory(prefix=".plugin-", dir=root) as stage:
        checkout = Path(stage) / "repo"
        run_cmd("git", "clone", "--progress", repo, str(checkout))
        checkout.rename(target)
    stamp.unlink(missing_ok=True)
    requirements = target / "requirements.txt"
    if requirements.is_file():
        digest = checksum(requirements)
        run_cmd(env["python_path"], "-m", "pip", "install", "-r", str(requirements), cwd=target)
        stamp.write_text(digest)
    return {"changed": True}


def sync_plugins(env, plugins):
    installed_now = []
    skipped = []
    for item in plugins:
        if not item.get("installed"):
            continue
        repo = item["repo"]
        result = apply_plugin(env, repo, True, allow_existing_untracked=True)
        if result.get("changed"):
            installed_now.append(repo)
        else:
            skipped.append(repo)
    return {
        "changed": len(installed_now) > 0,
        "installed": installed_now,
        "skipped": skipped,
        "environment": inspect_env(env),
    }


def validate_model_parts(category, name):
    parts = name.split("/")
    if (
        not category
        or "/" in category
        or "\\" in category
        or any(
            not part or part.startswith(".") or "\\" in part or ":" in part or any(ord(ch) < 32 for ch in part)
            for part in [category, *parts]
        )
    ):
        raise ValueError("模型路径无效。")
    return parts


def primary_model_path(env, category, name, create_parent=False):
    parts = validate_model_parts(category, name)
    directory = env["models_dir"] / category
    for part in parts[:-1]:
        directory = directory / part
    if create_parent:
        directory.mkdir(parents=True, exist_ok=True)
    return directory / parts[-1]


def find_existing_model(env, category, name):
    categories = [category] if category else MODEL_CATEGORIES
    for cat in categories:
        try:
            parts = validate_model_parts(cat, name)
        except ValueError:
            continue
        search_roots = [env["models_dir"] / cat, *env["extra_model_dirs"].get(cat, [])]
        for base in search_roots:
            candidate = base
            for part in parts:
                candidate = candidate / part
            try:
                if candidate.is_file() and candidate.stat().st_size > 0:
                    return candidate, cat
            except OSError:
                continue
    return None, None


def check_models(env, dependencies):
    existing = []
    missing = []
    for item in dependencies:
        name = item["name"]
        category = item.get("category")
        found, matched_category = find_existing_model(env, category, name)
        if found:
            existing.append({"name": name, "category": matched_category or category})
        else:
            missing.append({"name": name, "category": category})
    return {"existing": existing, "missing": missing}


class LocalDownloadError(Exception):
    """本地落盘异常（如磁盘空间不足），不应重试或回退到其他下载源。"""


def is_xiangong_internal_host(host):
    normalized = (host or "").strip().lower().rstrip(".")
    if not normalized:
        return False
    if normalized == XIANGONG_INTERNAL_DOMAIN or normalized.endswith("." + XIANGONG_INTERNAL_DOMAIN):
        return True
    try:
        address = ipaddress.ip_address(normalized)
        # 内网镜像可能 302 跳转到机房私有 IP 缓存节点；放行非回环私有地址，不影响本机回环测试。
        return (address.is_private or address.is_link_local) and not address.is_loopback
    except ValueError:
        return False


class XiangongProxyHandler(urllib.request.ProxyHandler):
    """仙宫云内网镜像直连，避免容器里启用的外网代理拦截 hf.x-gpu.com 请求。"""

    def proxy_open(self, req, proxy, type):
        host = urllib.parse.urlsplit(req.full_url).hostname
        if is_xiangong_internal_host(host):
            return None
        return super().proxy_open(req, proxy, type)


def canonical_url_key(target_url):
    parts = urllib.parse.urlsplit(target_url)
    return urllib.parse.urlunsplit(
        (parts.scheme.lower(), parts.netloc.lower(), parts.path, parts.query, parts.fragment)
    )


def rewrite_url_origin(parsed_url, target_base):
    target = urllib.parse.urlsplit((target_base or "").strip().rstrip("/"))
    if target.scheme.lower() not in {"http", "https"} or not target.netloc:
        return None
    base_path = target.path.rstrip("/")
    return urllib.parse.urlunsplit(
        (
            target.scheme.lower(),
            target.netloc,
            base_path + parsed_url.path,
            parsed_url.query,
            parsed_url.fragment,
        )
    )


def resolve_download_candidates(url):
    """为 HuggingFace 模型构造下载候选链：优先仙宫云内网加速源，失败依次回退环境镜像与原始源。"""
    parsed = urllib.parse.urlsplit(url)
    host = (parsed.hostname or "").lower()
    is_hf_url = (
        parsed.scheme.lower() in {"http", "https"}
        and host in HF_SOURCE_HOSTS
        and parsed.port is None
        and not parsed.username
        and not parsed.password
        and parsed.path.startswith("/")
    )
    if not is_hf_url:
        return [{"url": url, "label": "原始源", "accelerated": False}]

    original_key = canonical_url_key(url)
    candidates = []
    seen = set()

    def add_candidate(candidate_url, label, accelerated):
        if not candidate_url:
            return
        key = canonical_url_key(candidate_url)
        if key in seen:
            return
        seen.add(key)
        candidates.append({"url": candidate_url, "label": label, "accelerated": accelerated})

    hf_endpoint = os.environ.get("HF_ENDPOINT", "").strip().rstrip("/")
    env_url = rewrite_url_origin(parsed, hf_endpoint) if hf_endpoint else None
    env_host = urllib.parse.urlsplit(env_url).hostname if env_url else None
    env_is_original = env_url is not None and canonical_url_key(env_url) == original_key
    xiangong_url = rewrite_url_origin(parsed, XIANGONG_HF_MIRROR)

    # 若容器显式配置了仙宫云内网 HF_ENDPOINT（*.x-gpu.com），优先使用它；
    # 否则优先官方文档指定的 http://hf.x-gpu.com，再回退环境镜像和原始源。
    if env_url and not env_is_original and is_xiangong_internal_host(env_host):
        add_candidate(env_url, "仙宫云加速源", True)
        add_candidate(xiangong_url, "仙宫云加速源", True)
    else:
        add_candidate(xiangong_url, "仙宫云加速源", True)
        if env_url and not env_is_original:
            add_candidate(env_url, "环境镜像源", True)

    add_candidate(url, "原始源", False)
    return candidates


def open_url(url, headers, timeout=120):
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, **headers},
        method="GET",
    )
    opener = urllib.request.build_opener(XiangongProxyHandler())
    return opener.open(request, timeout=timeout)


def validate_binary_response(response, partial):
    content_type = (response.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
    if (
        content_type in INVALID_BINARY_CONTENT_TYPES
        and partial.suffix.lower() not in {".html", ".htm", ".json"}
    ):
        raise ValueError(f"响应类型异常（{content_type}）")


def is_fast_fail_network_error(error):
    reason = error.reason if isinstance(error, urllib.error.URLError) else error
    if isinstance(reason, (socket.gaierror, ConnectionRefusedError, ssl.SSLError)):
        return True
    if isinstance(reason, OSError) and reason.errno in {
        errno.ENETUNREACH,
        errno.EHOSTUNREACH,
        errno.ECONNREFUSED,
    }:
        return True
    return False


def check_local_write_error(error):
    if isinstance(error, OSError) and error.errno in DISK_FULL_ERRNOS:
        raise LocalDownloadError("实例磁盘空间不足，请清理空间或扩容后再试。") from error


def describe_download_error(error):
    if isinstance(error, (ValueError, LocalDownloadError)):
        return str(error)
    if isinstance(error, urllib.error.HTTPError):
        return f"HTTP {error.code}"
    if isinstance(error, urllib.error.URLError):
        reason = error.reason
        if isinstance(reason, socket.gaierror):
            return "域名无法解析"
        if isinstance(reason, ConnectionRefusedError):
            return "连接被拒绝"
        if isinstance(reason, (TimeoutError, socket.timeout)):
            return "连接超时"
        if isinstance(reason, ssl.SSLError):
            return "TLS 握手失败"
        if isinstance(reason, OSError) and reason.errno in {errno.ENETUNREACH, errno.EHOSTUNREACH}:
            return "网络不可达"
        return "网络连接失败"
    if isinstance(error, (TimeoutError, socket.timeout)):
        return "连接超时"
    if isinstance(error, ConnectionRefusedError):
        return "连接被拒绝"
    if isinstance(error, http.client.HTTPException):
        return "HTTP 响应异常"
    if isinstance(error, OSError):
        return "连接中断"
    return type(error).__name__


def download_from_candidate(url, partial, source_label, has_fallback):
    """从单个下载源拉取文件，支持 1 字节 Range 探测、单流兼容、分片并发与快速失败。"""
    base_headers = {"Accept-Encoding": "identity"}
    started = time.monotonic()
    last_report = started
    received = 0
    length = 0
    guard = threading.Lock()
    abort_event = threading.Event()

    # 有回退源时缩短探测超时和重试次数，避免镜像异常时长时间卡死才切回原始源。
    probe_timeout = 30 if has_fallback else 120
    range_timeout = 60 if has_fallback else 120
    probe_attempts = 2 if has_fallback else 5
    range_attempts = 3 if has_fallback else 6
    max_probe_delay = 4 if has_fallback else 20
    max_range_delay = 8 if has_fallback else 30

    def copy_stream(response, target):
        nonlocal received, last_report
        count = 0
        while True:
            if abort_event.is_set():
                raise OSError("下载已中止。")
            block = response.read(4 * 1024 * 1024)
            if not block:
                break
            try:
                target.write(block)
            except OSError as error:
                check_local_write_error(error)
                raise
            count += len(block)
            with guard:
                received += len(block)
                now = time.monotonic()
                if now - last_report >= 3:
                    progress(
                        transfer_message(
                            f"下载 {partial.name}（{source_label}）",
                            received,
                            length,
                            started,
                        )
                    )
                    last_report = now
        return count

    def download_single_stream():
        nonlocal length, received
        for attempt in range(1, probe_attempts + 1):
            try:
                with open_url(url, base_headers, timeout=range_timeout) as response:
                    validate_binary_response(response, partial)
                    length = int(response.headers.get("Content-Length") or 0)
                    with guard:
                        received = 0
                    with partial.open("wb") as target:
                        actual = copy_stream(response, target)
                    if not actual or (length and actual != length):
                        raise OSError("文件大小不匹配。")
                    return
            except LocalDownloadError:
                raise
            except ValueError:
                raise
            except urllib.error.HTTPError as error:
                if error.code not in RETRYABLE_STATUSES or attempt >= probe_attempts:
                    raise ValueError(f"HTTP {error.code}") from error
                delay = min(max_probe_delay, 2**attempt)
                progress(
                    f"下载 {partial.name}（{source_label}）遇到 HTTP {error.code}，{delay} 秒后第 {attempt}/{probe_attempts - 1} 次重试"
                )
                time.sleep(delay)
            except (OSError, http.client.HTTPException, urllib.error.URLError) as error:
                check_local_write_error(error)
                if (has_fallback and is_fast_fail_network_error(error)) or attempt >= probe_attempts:
                    raise
                delay = min(max_probe_delay, 2**attempt)
                progress(
                    f"下载 {partial.name}（{source_label}）连接中断，{delay} 秒后第 {attempt}/{probe_attempts - 1} 次重试"
                )
                time.sleep(delay)

    def transfer_range(interval):
        first, last = interval
        cursor = first
        for attempt in range(1, range_attempts + 1):
            if abort_event.is_set():
                return
            try:
                with open_url(
                    url,
                    {**base_headers, "Range": f"bytes={cursor}-{last}"},
                    timeout=range_timeout,
                ) as response:
                    validate_binary_response(response, partial)
                    status = getattr(response, "status", 200)
                    content_range = (response.headers.get("Content-Range") or "").strip()
                    if status != 206 or content_range.lower() != f"bytes {cursor}-{last}/{length}":
                        abort_event.set()
                        raise ValueError("服务端没有返回指定分片。")
                    with partial.open("r+b") as target:
                        target.seek(cursor)
                        try:
                            written = copy_stream(response, target)
                        except LocalDownloadError:
                            abort_event.set()
                            raise
                        except (OSError, http.client.HTTPException, urllib.error.URLError) as error:
                            check_local_write_error(error)
                            cursor = target.tell()
                            raise
                        cursor += written
                if cursor > last + 1:
                    abort_event.set()
                    raise ValueError("下载分片长度不匹配。")
                if cursor <= last:
                    raise OSError("分片数据未完整接收。")
                return
            except LocalDownloadError:
                abort_event.set()
                raise
            except ValueError:
                abort_event.set()
                raise
            except urllib.error.HTTPError as error:
                if abort_event.is_set():
                    return
                if error.code not in RETRYABLE_STATUSES or attempt >= range_attempts:
                    abort_event.set()
                    raise ValueError(f"HTTP {error.code}") from error
                delay = min(max_range_delay, 2**attempt)
                progress(
                    f"下载 {partial.name}（{source_label}）遇到 HTTP {error.code}，{delay} 秒后第 {attempt}/{range_attempts - 1} 次续传"
                )
                if abort_event.wait(delay):
                    return
            except (OSError, http.client.HTTPException, urllib.error.URLError) as error:
                check_local_write_error(error)
                if abort_event.is_set():
                    return
                if (has_fallback and is_fast_fail_network_error(error)) or attempt >= range_attempts:
                    abort_event.set()
                    raise
                delay = min(max_range_delay, 2**attempt)
                progress(
                    f"下载 {partial.name}（{source_label}）分片中断，{delay} 秒后第 {attempt}/{range_attempts - 1} 次续传"
                )
                if abort_event.wait(delay):
                    return

    # 优先发送 1 字节 Range 探测：避免拉起整文件再断开，同时识别缓存代理首次回源返回 200 的场景。
    mode = "range"
    for attempt in range(1, probe_attempts + 1):
        try:
            with open_url(
                url,
                {**base_headers, "Range": "bytes=0-0"},
                timeout=probe_timeout,
            ) as response:
                validate_binary_response(response, partial)
                status = getattr(response, "status", 200)
                if status == 206:
                    content_range = (response.headers.get("Content-Range") or "").strip()
                    range_match = re.fullmatch(r"bytes\s+0-0/(\d+)", content_range, flags=re.I)
                    if range_match:
                        length = int(range_match.group(1))
                        if length <= 0:
                            raise ValueError("文件为空。")
                        if length == 1:
                            data = response.read(2)
                            if len(data) != 1:
                                raise OSError("文件大小不匹配。")
                            try:
                                partial.write_bytes(data)
                            except OSError as error:
                                check_local_write_error(error)
                                raise
                            return
                        response.read(1)
                        mode = "range" if length >= MULTIPART_THRESHOLD_BYTES else "single"
                        break
                    mode = "single"
                    break
                # 服务端忽略 Range 直接返回 200，复用当前响应流完成单流下载。
                length = int(response.headers.get("Content-Length") or 0)
                with guard:
                    received = 0
                with partial.open("wb") as target:
                    actual = copy_stream(response, target)
                if not actual or (length and actual != length):
                    raise OSError("文件大小不匹配。")
                return
        except LocalDownloadError:
            raise
        except ValueError:
            raise
        except urllib.error.HTTPError as error:
            if error.code in {400, 416, 501}:
                mode = "single"
                break
            if error.code not in RETRYABLE_STATUSES or attempt >= probe_attempts:
                raise ValueError(f"HTTP {error.code}") from error
            delay = min(max_probe_delay, 2**attempt)
            progress(
                f"下载 {partial.name}（{source_label}）遇到 HTTP {error.code}，{delay} 秒后第 {attempt}/{probe_attempts - 1} 次重试"
            )
            time.sleep(delay)
        except (OSError, http.client.HTTPException, urllib.error.URLError) as error:
            check_local_write_error(error)
            if (has_fallback and is_fast_fail_network_error(error)) or attempt >= probe_attempts:
                raise
            delay = min(max_probe_delay, 2**attempt)
            progress(
                f"下载 {partial.name}（{source_label}）连接中断，{delay} 秒后第 {attempt}/{probe_attempts - 1} 次重试"
            )
            time.sleep(delay)

    if mode == "single":
        download_single_stream()
        return

    part_size = max(MULTIPART_MIN_PART_BYTES, (length + 15) // 16)
    try:
        with partial.open("wb") as target:
            target.truncate(length)
    except OSError as error:
        check_local_write_error(error)
        raise
    ranges = [(first, min(length - 1, first + part_size - 1)) for first in range(0, length, part_size)]
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(ranges)))
    futures = [pool.submit(transfer_range, interval) for interval in ranges]
    try:
        for future in concurrent.futures.as_completed(futures):
            future.result()
    except Exception:
        abort_event.set()
        for future in futures:
            future.cancel()
        raise
    finally:
        pool.shutdown(wait=True)


def download_bytes(url, partial):
    """按优先级尝试加速源并在失败时自动回退原始源，支持分片并发与断点续传。"""
    candidates = resolve_download_candidates(url)
    failures = []
    for index, candidate in enumerate(candidates):
        has_fallback = index + 1 < len(candidates)
        candidate_url = candidate["url"]
        source_label = candidate["label"]
        if index == 0:
            if candidate["accelerated"]:
                progress(f"下载模型 {partial.name}（{source_label}）")
            else:
                progress("下载模型 " + partial.name)
        else:
            previous_label = failures[-1][0]
            previous_reason = failures[-1][1]
            progress(
                f"{previous_label}下载 {partial.name} 失败（{previous_reason}），回退到{source_label}重试"
            )
        try:
            download_from_candidate(candidate_url, partial, source_label, has_fallback)
            return
        except LocalDownloadError as error:
            partial.unlink(missing_ok=True)
            raise ValueError(str(error)) from error
        except Exception as error:
            partial.unlink(missing_ok=True)
            reason = describe_download_error(error)
            failures.append((source_label, reason))
            if not has_fallback:
                if len(failures) > 1:
                    first_label = failures[0][0]
                    first_reason = failures[0][1]
                    raise ValueError(
                        f"{source_label}下载失败（{reason}）；{first_label}同样失败（{first_reason}）"
                    ) from error
                raise ValueError(reason) from error


def stage_model(env, model, origin_slots):
    category = model["category"]
    name = model["name"]
    target = primary_model_path(env, category, name, create_parent=True)
    model_hash = hashlib.sha256(str(target).encode()).hexdigest()
    receipt = LOCAL / ("xiangong-model-" + model_hash)
    source = hashlib.sha256(model["url"].encode()).hexdigest()

    with (LOCAL / ("xiangong-model-lock-" + model_hash)).open("a") as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        existing, _ = find_existing_model(env, category, name)
        if existing is not None:
            stat = existing.stat()
            progress("复用已有模型 " + existing.name)
            return {"size": stat.st_size, "reused": True}
        with tempfile.TemporaryDirectory(prefix=".download-", dir=target.parent) as stage:
            partial = Path(stage) / target.name
            with origin_slots:
                download_bytes(model["url"], partial)
            partial.replace(target)
            stat = target.stat()
            receipt.write_text(
                json.dumps(
                    {
                        "source": source,
                        "size": stat.st_size,
                        "mtime_ns": stat.st_mtime_ns,
                    }
                )
            )
            return {"size": stat.st_size, "reused": False}


def stage_models(env, items):
    origin_limit = 3
    origin_slots = threading.BoundedSemaphore(origin_limit)
    if len(items) > 1:
        progress(f"并发准备 {len(items)} 个模型 · 最多并发 {origin_limit} 个")
    with concurrent.futures.ThreadPoolExecutor(max_workers=origin_limit) as pool:
        jobs = [pool.submit(stage_model, env, item["model"], origin_slots) for item in items]
        results = [None] * len(items)
        positions = {job: index for index, job in enumerate(jobs)}
        for count, job in enumerate(concurrent.futures.as_completed(jobs), start=1):
            index = positions[job]
            item = items[index]
            try:
                results[index] = job.result()
                progress(f"准备模型 {count}/{len(items)} · {item['model']['name']}")
            except Exception as error:
                detail = str(error) if type(error) is ValueError else type(error).__name__
                raise ValueError(f"模型 {item['model']['name']} 准备失败：{detail}") from error
    return results


def comfy_ready(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/system_stats", timeout=3) as response:
            return "system" in json.load(response)
    except (ValueError, OSError):
        return False


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def restart_comfy(env):
    proc = env["proc"]
    port = env["port"]
    if not proc:
        if comfy_ready(port):
            raise ValueError("检测到 ComfyUI 正在运行但未找到进程信息，请手动重启 ComfyUI。")
        progress("启动 ComfyUI")
        log_path = LOCAL / "xiangong-comfy.log"
        with log_path.open("ab") as log:
            subprocess.Popen(
                [env["python_path"], "-u", str(env["comfy_dir"] / "main.py"), "--port", str(port)],
                cwd=str(env["comfy_dir"]),
                stdout=log,
                stderr=log,
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
    else:
        old_pid = proc["pid"]
        cmdline = proc["cmdline"]
        cwd = proc["cwd"]
        proc_env = proc["environ"] or dict(os.environ)
        progress("正在重启 ComfyUI 以加载插件变更")
        try:
            os.kill(old_pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        for _ in range(30):
            if not pid_alive(old_pid):
                break
            time.sleep(0.5)
        if pid_alive(old_pid):
            try:
                os.kill(old_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            for _ in range(10):
                if not pid_alive(old_pid):
                    break
                time.sleep(0.5)

        # 仙宫云镜像通常自带守护进程自动拉起 ComfyUI；先等待 6 秒观察，未自动拉起再按原参数补拉。
        respawned = False
        for _ in range(12):
            current = find_comfy_process()
            if current and current["pid"] != old_pid:
                respawned = True
                break
            time.sleep(0.5)

        if not respawned:
            progress("守护进程未自动拉起，按原启动参数重新启动 ComfyUI")
            log_path = LOCAL / "xiangong-comfy.log"
            spawn_cmd = [proc["python"], *cmdline[1:]] if proc.get("python") else cmdline
            with log_path.open("ab") as log:
                subprocess.Popen(
                    spawn_cmd,
                    cwd=cwd,
                    env=proc_env,
                    stdout=log,
                    stderr=log,
                    stdin=subprocess.DEVNULL,
                    start_new_session=True,
                )

    for _ in range(120):
        if comfy_ready(port):
            progress("ComfyUI 重启完成")
            return {"restarted": True, "port": port}
        time.sleep(1)
    raise ValueError("ComfyUI 重启超时，请在仙宫云查看实例运行状态。")


def main():
    ensure_local_dir()
    params = json.load(sys.stdin)
    action = params["action"]
    configured_dir = params.get("comfyDir") or None

    # 模型检测与下载使用单模型文件锁，可与常规巡检并发；插件安装与重启使用全局锁。
    if action not in {"models", "checkModels", "inspect"}:
        lock = (LOCAL / "xiangong-workflow.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("远端 ComfyUI 管理任务仍在执行，请稍后重试。")

    env = detect_environment(configured_dir)

    if action == "inspect":
        return inspect_env(env)
    if action == "checkModels":
        return check_models(env, params.get("dependencies", []))
    if action == "models":
        return stage_models(env, params.get("items", []))
    if action == "plugin":
        result = apply_plugin(env, params["repo"], bool(params["installed"]))
        result["environment"] = inspect_env(env)
        return result
    if action == "syncPlugins":
        return sync_plugins(env, params.get("plugins", []))
    if action == "restartComfy":
        return restart_comfy(env)
    raise ValueError("未知操作：" + str(action))


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as error:
        message = (
            str(error)
            if type(error) is ValueError
            else "远程操作失败（%s），请检查实例日志。" % type(error).__name__
        )
        print(json.dumps({"error": message}, ensure_ascii=False))
        sys.exit(1)
