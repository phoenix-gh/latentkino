"""Studio 的 SSH 任务入口。结果用标准输出返回，安装及运行日志保留在运行时。"""
import concurrent.futures
from contextlib import contextmanager
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import fcntl
import time
import urllib.request
import threading
import requests

ROOT = Path("/content/ComfyUI")
COMFY = ROOT / "ComfyUI"
LOCAL = Path("/content/mk-studio")
PYTHON = ROOT / "comfy_env/bin/python"
BUNDLE = LOCAL / "ComfyUI_bundle.tar.zst"
PROGRESS_LOCK = threading.Lock()

def progress(message):
    with PROGRESS_LOCK:
        print(json.dumps({"progress": message}), file=sys.stderr, flush=True)

def console_line(raw):
    line = raw.decode("utf-8", errors="replace").strip()
    line = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line)
    # pip 和插件可能打印带认证参数的源地址。完整输出仅保存在运行时。
    line = re.sub(r"(https?://)[^/\s]+@", r"\1***@", line, flags=re.I)
    line = re.sub(r"(https?://[^\s?#]+)\?[^\s]+", r"\1?***", line, flags=re.I)
    line = re.sub(r"(?i)\b(Bearer|Basic)\s+[^\s]+", r"\1 ***", line)
    if line:
        progress(line[:2000])

@contextmanager
def stream_log(path):
    # 子进程直接写文件；独立读句柄从本次起点转发，SSH 关闭后服务仍能继续写日志。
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

def run(*args, cwd=None, log_name="setup.log"):
    # 这里只展示本脚本的固定命令名；传输令牌和上传地址留在进程内。
    command = " ".join(Path(str(part)).name for part in args[:4] if not str(part).startswith("http"))
    progress("执行 " + command)
    log_path = LOCAL / log_name
    with stream_log(log_path) as log:
        try:
            started = time.monotonic()
            with subprocess.Popen(args, cwd=cwd, stdout=log, stderr=subprocess.STDOUT,
                                  env={**os.environ, "PYTHONUNBUFFERED": "1"}) as proc:
                while True:
                    try:
                        if proc.wait(timeout=15):
                            raise subprocess.CalledProcessError(proc.returncode, args)
                        break
                    except subprocess.TimeoutExpired:
                        progress(f"{command} · 已运行 {int(time.monotonic() - started)} 秒")
        except subprocess.CalledProcessError as error:
            # 只返回工具和阶段名，完整输出留在运行时，避免上传地址等信息进入提示。
            raise ValueError(f"{command} 退出码 {error.returncode}。详细输出见 {log_path}。") from error

def format_bytes(size):
    return f"{size / 2**30:.1f} GiB" if size >= 2**30 else f"{size / 2**20:.0f} MiB"

def transfer_message(label, done, total, started):
    """下载、校验和回存共用的进度文案：已处理量 / 总量 · 百分比 · 速度。"""
    elapsed = max(time.monotonic() - started, 0.001)
    amount = format_bytes(done) + (" / " + format_bytes(total) if total else "")
    percent = f" · {done * 100 // total}%" if total else ""
    return f"{label} · {amount}{percent} · {done / elapsed / 2**20:.1f} MiB/s"

def checksum(path, label=None):
    """label 存在时每 3 秒报告一次进度，大模型校验可能持续一分钟以上。"""
    digest = hashlib.md5()
    total = path.stat().st_size
    started = time.monotonic()
    last_report = started
    done = 0
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(4 * 1024 * 1024), b""):
            digest.update(chunk)
            done += len(chunk)
            now = time.monotonic()
            if label and now - last_report >= 3:
                progress(transfer_message(label, done, total, started))
                last_report = now
    return digest.hexdigest()

class ProgressReader:
    """供 requests 流式上传的文件包装，按实际读出的字节报告回存进度。"""

    def __init__(self, source, total, label):
        self.source = source
        self.len = total
        self.label = label
        self.done = 0
        self.started = time.monotonic()
        self.last_report = self.started

    def read(self, size=-1):
        block = self.source.read(size)
        self.done += len(block)
        now = time.monotonic()
        if now - self.last_report >= 3:
            progress(transfer_message(self.label, self.done, self.len, self.started))
            self.last_report = now
        return block

def download_bytes(url, headers, partial, expected):
    """快照与模型按服务器实际支持的 Range 分段写入，网络抖动或分块中断时自动断点续传重试。"""
    headers = {**headers, "Accept-Encoding": "identity"}
    started = time.monotonic()
    last_report = started
    received = 0
    length = 0
    guard = threading.Lock()
    retryable_statuses = {429, 500, 502, 503, 504}

    def copy_stream(response, target):
        nonlocal received, last_report
        count = 0
        for block in response.iter_content(4 * 1024 * 1024):
            if not block:
                continue
            target.write(block)
            count += len(block)
            with guard:
                received += len(block)
                now = time.monotonic()
                if now - last_report >= 3:
                    progress(transfer_message("下载 " + partial.name, received, length, started))
                    last_report = now
        return count

    def transfer_range(interval):
        first, last = interval
        cursor = first
        max_attempts = 6
        for attempt in range(1, max_attempts + 1):
            try:
                with requests.get(
                    url,
                    headers={**headers, "Range": f"bytes={cursor}-{last}"},
                    stream=True,
                    timeout=(15, 120),
                ) as response:
                    if response.status_code in retryable_statuses:
                        raise requests.HTTPError(f"HTTP {response.status_code}", response=response)
                    if (
                        response.status_code != 206
                        or response.headers.get("Content-Range") != f"bytes {cursor}-{last}/{length}"
                    ):
                        raise ValueError("服务端没有返回指定分片。")
                    with partial.open("r+b") as target:
                        target.seek(cursor)
                        try:
                            written = copy_stream(response, target)
                        except requests.RequestException:
                            # 记录已落盘的精确字节位置，下次重试从断点继续，避免丢弃已下载数据。
                            cursor = target.tell()
                            raise
                        cursor += written
                if cursor > last + 1:
                    raise ValueError("下载分片长度不匹配。")
                if cursor <= last:
                    raise requests.exceptions.ChunkedEncodingError("分片数据未完整接收。")
                return
            except requests.RequestException:
                if attempt >= max_attempts:
                    raise
                delay = min(30, 2 ** attempt)
                progress(
                    f"下载 {partial.name} 分片中断，{delay} 秒后第 {attempt}/{max_attempts - 1} 次续传"
                )
                time.sleep(delay)

    probe_attempts = 5
    for attempt in range(1, probe_attempts + 1):
        try:
            with requests.get(url, headers=headers, stream=True, timeout=(15, 120)) as response:
                if response.status_code in retryable_statuses:
                    raise requests.HTTPError(f"HTTP {response.status_code}", response=response)
                response.raise_for_status()
                length = int(expected or response.headers.get("Content-Length") or 0)
                if length < 32 * 1024**2 or response.headers.get("Accept-Ranges", "").lower() != "bytes":
                    with guard:
                        received = 0
                    with partial.open("wb") as target:
                        actual = copy_stream(response, target)
                    if not actual or (length and actual != length):
                        raise requests.exceptions.ChunkedEncodingError("文件大小不匹配。")
                    return
                break
        except requests.RequestException:
            if attempt >= probe_attempts:
                raise
            delay = min(20, 2 ** attempt)
            progress(f"下载 {partial.name} 连接中断，{delay} 秒后第 {attempt}/{probe_attempts - 1} 次重试")
            time.sleep(delay)

    part_size = max(16 * 1024**2, (length + 15) // 16)
    with partial.open("wb") as target:
        target.truncate(length)
    ranges = [(first, min(length - 1, first + part_size - 1)) for first in range(0, length, part_size)]
    # 限制单文件并发连接数，避免多模型同时下载时连接过多触发 CDN 限流断连。
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(ranges))) as pool:
        list(pool.map(transfer_range, ranges))


def fetch_snapshot(file, token):
    if BUNDLE.is_symlink():
        raise ValueError("快照路径是软链接，请检查运行时目录。")
    if BUNDLE.is_file() and checksum(BUNDLE) == file["md5Checksum"]:
        return
    if not token:
        raise ValueError("快照未就绪，请重新连接 Drive。")
    partial = BUNDLE.with_suffix(".part")
    try:
        download_bytes("https://www.googleapis.com/drive/v3/files/" + file["id"] + "?alt=media",
                       {"Authorization": "Bearer " + token}, partial, file["size"])
        if checksum(partial) != file["md5Checksum"]:
            raise ValueError("快照下载校验失败。")
        partial.replace(BUNDLE)
    finally:
        partial.unlink(missing_ok=True)

def install_tools():
    if not shutil.which("zstd"):
        run("apt-get", "update")
        run("apt-get", "-y", "install", "zstd")

def restore(params):
    progress("检查并恢复环境快照")
    install_tools()
    version_file = LOCAL / "environment-snapshot"
    if PYTHON.exists() and (COMFY / "main.py").is_file():
        run(str(PYTHON), "-c", "import torch")
        if not version_file.exists() or version_file.read_text() != params["snapshot"]["md5Checksum"]:
            raise ValueError("本机已有其他版本的环境，请使用新运行时恢复所选快照。")
        return
    fetch_snapshot(params["snapshot"], params.get("driveToken"))
    if ROOT.exists() and any(ROOT.iterdir()):
        raise ValueError("运行时有不完整的 ComfyUI 目录，请先检查文件。")
    # 先在独立目录展开。venv 的系统 Python 链接延后创建，解包期间禁止通过它写入系统文件。
    progress("正在解压快照")
    with tempfile.TemporaryDirectory(dir="/content") as stage:
        python_links = {}
        def filter_member(member, destination):
            relative = Path(member.name)
            if not relative.parts or relative.parts[0] != "ComfyUI" or ".." in relative.parts:
                raise ValueError("快照包含无效路径。")
            if member.issym() and relative.parent == Path("ComfyUI/comfy_env/bin") and relative.name in {"python","python3", "python%d.%d" % sys.version_info[:2]} and Path(member.linkname).is_absolute():
                if Path(member.linkname).resolve() != Path(sys.executable).resolve():
                    raise ValueError("快照使用的系统 Python 与本机不同。")
                python_links[relative] = member.linkname
                return None
            return tarfile.data_filter(member, destination)
        with subprocess.Popen(["zstd", "-dc", str(BUNDLE)],stdout=subprocess.PIPE) as unpack:
            try:
                with tarfile.open(fileobj=unpack.stdout, mode="r|") as archive:
                    archive.extractall(stage, filter=filter_member)
                while unpack.stdout.read(1024 * 1024):
                    pass
            finally:
                unpack.stdout.close()
            if unpack.wait():
                raise ValueError("快照解压失败。")
        for relative, target in python_links.items():
            link = Path(stage) / relative
            if link.parent.resolve() != Path(stage) / relative.parent:
                raise ValueError("快照 Python 路径无效。")
            link.symlink_to(target)
        (Path(stage) / "ComfyUI").replace(ROOT)
    run(str(PYTHON), "-c", "import torch")
    version_file.write_text(params["snapshot"]["md5Checksum"])

def bootstrap_venv(wheel_dir):
    env_dir = PYTHON.parents[1]
    run(sys.executable, "-m", "venv", "--without-pip", str(env_dir))
    wheels = sorted(wheel_dir.glob("pip-*-py3-none-any.whl"))
    if not wheels:
        raise ValueError("python3-pip-whl 安装后未找到 pip 安装包。")
    progress("从系统提供的 wheel 安装虚拟环境专用 pip")
    # 直接从 wheel 加载 pip，再安装到当前 venv。独立引导不依赖 Colab 的 ensurepip。
    run(str(PYTHON), "-I", "-c",
        "import pathlib,runpy,sys; wheel,env=sys.argv[1:]; "
        "assert sys.prefix != sys.base_prefix and pathlib.Path(sys.prefix).resolve() == pathlib.Path(env).resolve(); "
        "sys.path.insert(0,wheel); sys.argv=['pip','install','--no-index','--no-deps','--ignore-installed',wheel]; "
        "runpy.run_module('pip',run_name='__main__')", str(wheels[-1]), str(env_dir))
    run(str(PYTHON), "-Im", "pip", "--version")

def prepare_build_environment():
    if ROOT.is_symlink() or COMFY.is_symlink() or PYTHON.parents[1].is_symlink():
        raise ValueError("构建目录指向其他位置，请先检查 /content/ComfyUI。")
    ROOT.mkdir(exist_ok=True)
    # venv 可能在引导 pip 时中断，只有解释器和 pip 均可用时才复用。
    try:
        has_pip = PYTHON.is_file() and subprocess.run(
            [str(PYTHON), "-Im", "pip", "--version"], stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode == 0
    except OSError:
        has_pip = False
    if not has_pip or not shutil.which("git"):
        run("apt-get", "update")
        run("apt-get", "-y", "install", "python3-venv", "python3-pip-whl", "git")
    if has_pip:
        progress("复用运行时已有的 Python 虚拟环境")
    else:
        bootstrap_venv(Path("/usr/share/python-wheels"))

    if all((COMFY / name).is_file() for name in ("main.py", "requirements.txt")) and (COMFY / ".git").exists():
        progress("复用运行时已有的 ComfyUI 源码，继续安装和检查依赖")
        return
    # 先克隆到同一文件系统的临时目录。网络失败时原目录原样保留，成功后再切换。
    with tempfile.TemporaryDirectory(dir=ROOT.parent) as stage:
        checkout = Path(stage) / "ComfyUI"
        run("git", "clone", "--progress", "https://github.com/comfyanonymous/ComfyUI.git", str(checkout))
        if COMFY.exists():
            backup = Path(tempfile.mkdtemp(prefix="comfy-source-backup-", dir=ROOT.parent)) / "ComfyUI"
            COMFY.rename(backup)
            progress("原源码目录已保留在 " + str(backup))
        checkout.rename(COMFY)

def build(upgrade, resume_bundle=False):
    install_tools()
    if not upgrade:
        version_file = LOCAL / "environment-snapshot"
        if resume_bundle and BUNDLE.is_file() and version_file.is_file():
            progress("校验运行时上次生成的环境快照")
            digest = checksum(BUNDLE)
            if digest == version_file.read_text():
                progress("本地快照已就绪，继续上传到 Drive")
                return {"size": BUNDLE.stat().st_size, "md5": digest}
        prepare_build_environment()
    else:
        run("git", "pull", "--ff-only", cwd=COMFY)
    run(str(PYTHON), "-m", "pip", "install", "-U", "-r", str(COMFY / "requirements.txt"))
    run(str(PYTHON), "-m", "pip", "check")
    publish_pending_models()
    return pack_environment()

def pack_environment():
    # 「更新快照」直接读取当前部署目录，包括未提交的源码和自定义节点。
    if ROOT.is_symlink() or COMFY.is_symlink() or PYTHON.parents[1].is_symlink():
        raise ValueError("环境目录指向其他位置，请先检查 /content/ComfyUI。")
    if not PYTHON.is_file() or not (COMFY / "main.py").is_file():
        raise ValueError("运行时尚无完整的 ComfyUI 环境，请先部署或构建快照。")
    partial = BUNDLE.with_suffix(".new.zst")
    run("tar", "--exclude=ComfyUI/ComfyUI/models", "--exclude=ComfyUI/ComfyUI/output",
        "-I", "zstd -T0 -3", "-cf", str(partial), "-C", str(ROOT.parent), ROOT.name)
    run("zstd", "-t", str(partial))
    partial.replace(BUNDLE)
    digest = checksum(BUNDLE)
    (LOCAL / "environment-snapshot").write_text(digest)
    return {"size": BUNDLE.stat().st_size, "md5": digest}

def plugin(params):
    repo = params["repo"]
    if not re.fullmatch(r"https://github\.com/[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*", repo):
        raise ValueError("插件仓库地址无效。")
    root = COMFY / "custom_nodes"
    if root.is_symlink():
        raise ValueError("插件目录指向其他位置。")
    root.mkdir(exist_ok=True)
    target = root / repo.rsplit("/", 1)[1]
    if target.is_symlink():
        raise ValueError("插件目录是软链接：" + target.name)
    if target.exists():
        origin = subprocess.run(["git", "-C", str(target), "config", "--local", "--get", "remote.origin.url"], capture_output=True, text=True)
        if not (target / ".git").is_dir() or origin.returncode or origin.stdout.strip().rstrip("/").removesuffix(".git").lower() != repo.lower():
            if not params["installed"]:
                return {}
            raise ValueError("已有同名目录属于其他来源：" + target.name)
    stamp = LOCAL / ("plugin-" + hashlib.sha256(repo.lower().encode()).hexdigest())
    if not params["installed"]:
        if target.exists():
            shutil.rmtree(target)
        stamp.unlink(missing_ok=True)
        return {}
    freshly_cloned = not target.exists()
    if freshly_cloned:
        progress("安装插件 " + target.name)
        with tempfile.TemporaryDirectory(dir=root) as stage:
            checkout = Path(stage) / "repo"
            run("git", "clone", "--progress", repo, str(checkout))
            checkout.rename(target)
        stamp.unlink(missing_ok=True)
    requirements = target / "requirements.txt"
    if requirements.is_file():
        digest = checksum(requirements)
        if not freshly_cloned and not stamp.exists():
            # 快照中已自带该插件目录及对应虚拟环境依赖，补写标记跳过重复 pip install。
            stamp.write_text(digest)
        elif not stamp.exists() or stamp.read_text() != digest:
            run(str(PYTHON), "-m", "pip", "install", "-r", str(requirements), cwd=target)
            stamp.write_text(digest)
    return {}

def model_path(model):
    # 新运行时先暂存模型，保持部署目录为空，后续仍可正常解包环境快照。
    root = COMFY / "models" if (COMFY / "main.py").is_file() else LOCAL / "pending-models"
    category = model["category"]
    parts = model["name"].split("/")
    if "/" in category or any(not part or part.startswith(".") or "\\" in part or ":" in part for part in [category, *parts]):
        raise ValueError("模型路径无效。")
    directory = root
    for part in [category, *parts[:-1]]:
        if directory.is_symlink():
            raise ValueError("模型路径无效。")
        directory = directory / part
    path = directory / parts[-1]
    if directory.is_symlink() or path.is_symlink():
        raise ValueError("模型路径无效。")
    directory.mkdir(parents=True, exist_ok=True)
    return path

def publish_pending_models(selected=None):
    pending = LOCAL / "pending-models"
    if not pending.exists() or not (COMFY / "main.py").is_file():
        return
    if pending.is_symlink():
        raise ValueError("模型暂存目录指向其他位置。")
    for directory in pending.iterdir():
        if directory.is_symlink() or not directory.is_dir():
            continue
        for base, folders, files in os.walk(directory):
            folders[:] = [name for name in folders if not name.startswith(".") and not (Path(base) / name).is_symlink()]
            for filename in files:
                staged = Path(base) / filename
                name = staged.relative_to(directory).as_posix()
                if selected is not None and (directory.name, name) not in selected:
                    continue
                if staged.is_symlink() or not staged.is_file():
                    continue
                target = model_path({"category": directory.name, "name": name})
                # 同一运行时磁盘上用硬链接发布大文件，中断后可重试，保留用户自己的同名文件。
                try:
                    os.link(staged, target)
                except FileExistsError:
                    if staged.exists() and not staged.samefile(target) and checksum(staged) != checksum(target):
                        raise ValueError("部署目录和暂存目录存在不同的同名模型，请检查：" + staged.name)
                except FileNotFoundError:
                    continue
                staged.unlink(missing_ok=True)

def read_model_receipt(receipt):
    """兼容新版 JSON 回执（含 size/mtime_ns）与旧版纯文本 source+md5 回执。"""
    if not receipt.is_file():
        return None
    raw = receipt.read_text().strip()
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except ValueError:
        pass
    return {"legacy": raw}

def write_model_receipt(receipt, source, stat, md5=None):
    receipt.write_text(json.dumps({
        "source": source,
        "size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "md5": md5,
    }))

def verify_drive_model_async(path, receipt, expected_md5):
    """下载完成后在独立后台进程异步校验 MD5，不阻塞当前下载与 ComfyUI 启动；若校验失败则清理回执。"""
    script = (
        "import hashlib, pathlib, sys; "
        "p, r, expected = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3]; "
        "h = hashlib.md5();\n"
        "with p.open('rb') as f:\n"
        "    for chunk in iter(lambda: f.read(4*1024*1024), b''): h.update(chunk)\n"
        "if h.hexdigest() != expected:\n"
        "    r.unlink(missing_ok=True)\n"
    )
    subprocess.Popen(
        [sys.executable, "-c", script, str(path), str(receipt), expected_md5],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )

def stage_model(item, drive_token, origin_slots):
    model = item["model"]
    file = item.get("file")
    deployed_path = COMFY / "models" / model["category"] / model["name"]
    model_hash = hashlib.sha256(str(deployed_path).encode()).hexdigest()
    receipt = LOCAL / ("model-" + model_hash)
    source = hashlib.sha256(model["url"].encode()).hexdigest()
    # 按单个模型加互斥锁，允许不同模型与 ComfyUI 快照恢复并行，同时防止同一模型被重复下载。
    with (LOCAL / ("model-lock-" + model_hash)).open("a") as model_lock:
        fcntl.flock(model_lock, fcntl.LOCK_EX)
        path = model_path(model)
        if path.is_file():
            stat = path.stat()
            saved = read_model_receipt(receipt)
            if saved and "legacy" not in saved:
                size_matches = saved.get("size") == stat.st_size and saved.get("mtime_ns") == stat.st_mtime_ns
                if size_matches and (
                    (file and saved.get("md5") == file["md5Checksum"] and stat.st_size == int(file["size"]))
                    or (not file and saved.get("source") == source)
                ):
                    progress("复用本地模型 " + path.name)
                    result = {"size": stat.st_size}
                    if saved.get("md5"):
                        result["md5"] = saved["md5"]
                    return result
            elif saved and "legacy" in saved:
                digest = checksum(path, "校验本地模型 " + path.name)
                if (file and digest == file["md5Checksum"]) or (not file and saved["legacy"] == source + digest):
                    write_model_receipt(receipt, source, stat, digest)
                    progress("复用本地模型 " + path.name)
                    return {"size": stat.st_size, "md5": digest}
            if not saved:
                raise ValueError("本地存在同名模型，请检查后再下载：" + path.name)
        with tempfile.TemporaryDirectory(prefix=".download-", dir=path.parent) as stage:
            partial = Path(stage) / path.name
            cached = False
            digest = None
            if file and drive_token:
                progress("从 Drive 下载 " + path.name)
                try:
                    download_bytes("https://www.googleapis.com/drive/v3/files/" + file["id"] + "?alt=media",
                                   {"Authorization": "Bearer " + drive_token}, partial, file["size"])
                    if partial.stat().st_size == int(file["size"]):
                        cached = True
                        digest = file["md5Checksum"]
                except (requests.RequestException, ValueError):
                    pass
            if not cached:
                # Drive 回退也计入原地址通道的并发上限。
                with origin_slots:
                    progress("从原地址下载 " + path.name)
                    download_bytes(model["url"], {}, partial, None)
            partial.replace(path)
            stat = path.stat()
            write_model_receipt(receipt, source, stat, digest)
            # 若下载期间 ComfyUI 快照已完成解压，立即把暂存模型发布到 ComfyUI/models 目录。
            if path.is_relative_to(LOCAL / "pending-models") and (COMFY / "main.py").is_file():
                publish_pending_models({(model["category"], model["name"])})
                path = deployed_path
            if cached and digest:
                verify_drive_model_async(path, receipt, digest)
        result = {"size": stat.st_size}
        if digest:
            result["md5"] = digest
        return result

def stage_models(params):
    items = params["items"]
    publish_pending_models({(item["model"]["category"], item["model"]["name"]) for item in items})
    drive_token = params.get("driveToken")
    origin_limit = 3
    origin_slots = threading.BoundedSemaphore(origin_limit)
    if len(items) > 1:
        progress(f"并发准备 {len(items)} 个模型 · Drive 最多并发 4 个，原地址最多并发 3 个")
    # 两个来源分别排队，Drive 队列很长时也能立即开始原地址下载。
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as drive_pool, concurrent.futures.ThreadPoolExecutor(max_workers=origin_limit) as origin_pool:
        jobs = []
        for item in items:
            pool = drive_pool if item.get("file") and drive_token else origin_pool
            jobs.append(pool.submit(stage_model, item, drive_token, origin_slots))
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

def comfy_ready():
    try:
        with urllib.request.urlopen("http://127.0.0.1:8188/system_stats", timeout=3) as response:
            return "system" in json.load(response)
    except (ValueError, OSError):
        return False

def prepare_start(params, publish=True):
    # 开机直接复用快照中的 ComfyUI 与虚拟环境，不再每次 apt-get update / git pull / pip install；更新统一走「升级快照」。
    restore(params)
    if publish:
        publish_pending_models()

def start(params):
    if not comfy_ready():
        if params["device"] == "cpu":
            device_flags = ["--cpu"]
        elif params["device"] == "cuda":
            progress("检查 CUDA 显卡")
            run(str(PYTHON), "-c", "import torch, sys; sys.exit('当前运行时没有可用的 CUDA 显卡') if not torch.cuda.is_available() else torch.ones(1,device='cuda').sum().item()")
            device_flags = ["--highvram", "--fast"]
        else:
            raise ValueError("无法识别 ComfyUI 启动模式。")
        with stream_log(LOCAL / "comfy.log") as log:
            proc = subprocess.Popen([str(PYTHON), "-u", str(COMFY / "main.py"), "--listen", "127.0.0.1", "--port", "8188", "--disable-mmap", *device_flags], cwd=COMFY, stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
            for _ in range(120):
                if comfy_ready():
                    break
                if proc.poll() is not None:
                    raise ValueError("ComfyUI 启动失败，请查看 /content/mk-studio/comfy.log。")
                time.sleep(1)
            else:
                raise ValueError("ComfyUI 尚未就绪，请查看运行日志。")
    return {}

def upload(params, path=BUNDLE):
    with path.open("rb") as source:
        body = ProgressReader(source, path.stat().st_size, "回存 Drive " + path.name)
        response = requests.put(params["uploadUrl"], data=body, timeout=(20, 900))
        if not response.ok:
            raise ValueError("Drive 上传未完成（HTTP %s）。" % response.status_code)
        file = response.json()
    if file.get("md5Checksum") != params["md5"] or int(file.get("size", -1)) != params["size"]:
        raise ValueError("Drive 文件校验失败，本机文件已保留。")
    return {"id":file["id"]}

def main():
    params = json.load(sys.stdin)
    LOCAL.mkdir(exist_ok=True)
    action = params["action"]
    # 模型下载由单模型互斥锁协调，允许与 ComfyUI 快照恢复、启动并行执行；其余环境变更共用全局锁。
    if action != "models":
        lock = (LOCAL / "workflow.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("远端任务仍在执行，请稍后重试。")
    if action == "environment":
        return {"ready":PYTHON.exists() and (COMFY / "main.py").is_file()}
    if action == "runtimeReady":
        return {"ready":comfy_ready()}
    if action == "prepareGeneration":
        # 两个分支共用远端操作锁。所有下载临时文件关闭后才发布到恢复好的模型目录。
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            environment = pool.submit(prepare_start, params, False)
            models = pool.submit(stage_models, params)
            environment.result()
            results = models.result()
        publish_pending_models()
        return results
    if action == "build":
        return build(False, resume_bundle=not params.get("snapshot"))
    if action == "capture":
        return pack_environment()
    if action == "upgrade":
        restore(params)
        return build(True)
    if action == "prepareStart":
        prepare_start(params)
        return {}
    if action == "plugin":
        return plugin(params)
    if action == "models":
        return stage_models(params)
    if action == "uploadModel":
        path = model_path(params["model"])
        if path.stat().st_size != params["size"]:
            raise ValueError("模型文件在等待回存期间发生变化：" + params["model"]["name"])
        digest = checksum(path, "回存前校验 " + path.name)
        if params.get("md5") and digest != params["md5"]:
            raise ValueError("模型文件在等待回存期间发生变化：" + params["model"]["name"])
        uploaded = upload({**params, "md5": digest}, path)
        return {"id": uploaded["id"], "md5": digest}
    if action == "start":
        return start(params)
    if action == "upload":
        return upload(params)
    if action == "idle":
        try:
            with urllib.request.urlopen("http://127.0.0.1:8188/queue", timeout=5) as response:
                queue = json.load(response)
        except urllib.error.URLError as error:
            if isinstance(error.reason, ConnectionRefusedError):
                return {"idle":True}
            raise
        return {"idle":queue["queue_running"] == [] and queue["queue_pending"] == []}
    raise ValueError("未知操作")

if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as error:
        # 传输地址和令牌可能出现在底层异常中，只返回可安全展示的业务错误。
        message = str(error) if type(error) is ValueError else "远程操作失败（%s），请查看 /content/mk-studio/setup.log。" % type(error).__name__
        print(json.dumps({"error":message}))
        sys.exit(1)
