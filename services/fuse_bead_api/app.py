from __future__ import annotations

import asyncio
import atexit
import io
import json
import math
import os
import shutil
import signal
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Callable, TypeVar

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener


register_heif_opener()


MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_SOURCE_PIXELS = 25_000_000
MIN_FIXED_SIZE = 1
MAX_GRID_CELLS = 20_000
MAX_GRID_EDGE = 400
MAX_PREVIEW_EDGE = 1600
MAX_QUEUED_TASKS = 5
GENERATION_TIMEOUT_SECONDS = 30
ALLOWED_MODES = {"cm", "cms", "cs", "bw"}
ALLOWED_FORMATS = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "HEIF": ".heif"}

Image.MAX_IMAGE_PIXELS = MAX_SOURCE_PIXELS

DEFAULT_GENERATOR_PATH = (
    Path(__file__).resolve().parents[2]
    / "vendor"
    / "fuse-bead-pattern-generator"
    / "fuse_bead_pattern_generator.py"
)

app = FastAPI(title="Fuse-bead Pattern API", docs_url=None, redoc_url=None)
processing_slot = asyncio.Semaphore(1)
waiting_tasks = 0
image_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="fuse-bead-img")
atexit.register(image_executor.shutdown, wait=False, cancel_futures=True)

T = TypeVar("T")


class SlotLease:
    def __init__(self, queued: bool) -> None:
        self.queued = queued
        self.deferred_future: asyncio.Future[Any] | None = None

    def defer_release_until(self, future: asyncio.Future[Any]) -> None:
        self.deferred_future = future


def _release_slot_on_done(done_future: asyncio.Future[Any]) -> None:
    try:
        if not done_future.cancelled():
            done_future.exception()
    finally:
        processing_slot.release()


def validate_image_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise HTTPException(status_code=400, detail="无法读取这张图片。")
    if width * height > MAX_SOURCE_PIXELS:
        raise HTTPException(
            status_code=400,
            detail="图片分辨率过大，请缩小图片尺寸后重试。",
        )


def generator_path() -> Path:
    configured = os.environ.get("FUSE_BEAD_GENERATOR_PATH")
    return Path(configured).expanduser().resolve() if configured else DEFAULT_GENERATOR_PATH


def python_executable() -> str:
    configured = os.environ.get("FUSE_BEAD_PYTHON")
    if configured:
        candidate = Path(configured).expanduser().resolve()
        if candidate.is_file():
            return str(candidate)
        raise HTTPException(status_code=503, detail="生成器 Python 解释器配置无效。")
    if sys.executable and Path(sys.executable).is_file():
        return sys.executable
    discovered = shutil.which("python3") or shutil.which("python")
    if discovered:
        return discovered
    raise HTTPException(status_code=503, detail="未找到可用的 Python 解释器。")


def find_visible_bounds(image: Image.Image) -> tuple[int, int, int, int] | None:
    if "A" not in image.getbands():
        return (0, 0, image.width, image.height)
    alpha = image.getchannel("A")
    extrema = alpha.getextrema()
    if isinstance(extrema, tuple) and len(extrema) == 2:
        min_alpha, max_alpha = extrema
        if max_alpha <= 1:
            return None
        if min_alpha > 1:
            return (0, 0, image.width, image.height)
    return alpha.point(lambda value: 255 if value > 1 else 0).getbbox()


def resolve_grid(fixed_side: str, size: int, source_width: int, source_height: int) -> tuple[int, int]:
    if fixed_side == "width":
        width = size
        height = max(1, math.floor(source_height * size / source_width + 0.5))
    else:
        height = size
        width = max(1, math.floor(source_width * size / source_height + 0.5))

    if width > MAX_GRID_EDGE or height > MAX_GRID_EDGE:
        raise HTTPException(status_code=400, detail="图纸任一边不能超过 400 格。")
    if width * height > MAX_GRID_CELLS:
        raise HTTPException(status_code=400, detail="按当前比例计算后超出图纸尺寸限制，请减小格数。")
    return width, height


def prepare_generation_source(
    temp_dir: Path,
    source_data: bytes,
    fixed_side: str,
    size: int,
) -> tuple[Path, int, int]:
    """Decode, validate, resolve grid dimensions, and prepare generator input in a single pass."""
    try:
        with Image.open(io.BytesIO(source_data)) as image:
            if getattr(image, "is_animated", False) and getattr(image, "n_frames", 1) > 1:
                raise HTTPException(status_code=400, detail="不支持动画或多帧图片。")
            image_format = (image.format or "").upper()
            if image_format not in ALLOWED_FORMATS:
                raise HTTPException(status_code=400, detail="仅支持 JPEG、PNG、WebP 和 HEIF 图片。")
            validate_image_dimensions(*image.size)
            orientation = image.getexif().get(274, 1)
            oriented_image = ImageOps.exif_transpose(image)
            cropped_image: Image.Image | None = None
            try:
                source_width, source_height = oriented_image.size
                visible_bounds = find_visible_bounds(oriented_image)
                if not visible_bounds:
                    raise HTTPException(status_code=400, detail="图片没有可见内容。")
                effective_width = visible_bounds[2] - visible_bounds[0]
                effective_height = visible_bounds[3] - visible_bounds[1]
                resolved_width, resolved_height = resolve_grid(
                    fixed_side,
                    size,
                    effective_width,
                    effective_height,
                )
                needs_crop = visible_bounds != (0, 0, source_width, source_height)
                needs_preparation = orientation not in (None, 1) or image_format == "HEIF" or needs_crop
                if needs_preparation:
                    input_path = temp_dir / "source.png"
                    if needs_crop:
                        cropped_image = oriented_image.crop(visible_bounds)
                        cropped_image.save(input_path, format="PNG")
                    else:
                        oriented_image.save(input_path, format="PNG")
                else:
                    input_path = temp_dir / f"source{ALLOWED_FORMATS[image_format]}"
                    input_path.write_bytes(source_data)
                return input_path, resolved_width, resolved_height
            finally:
                if cropped_image is not None:
                    cropped_image.close()
                if oriented_image is not image:
                    oriented_image.close()
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=400, detail="无法读取这张图片。") from exc


async def run_image_work(
    lease: SlotLease,
    fn: Callable[..., T],
    *args: Any,
    on_deferred_done: Callable[[], None] | None = None,
) -> T:
    loop = asyncio.get_running_loop()
    future = loop.run_in_executor(image_executor, fn, *args)
    try:
        return await asyncio.shield(future)
    except BaseException:
        if not future.done():
            if on_deferred_done is not None:
                future.add_done_callback(lambda _f: on_deferred_done())
            lease.defer_release_until(future)
        raise


async def _terminate_process(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is None:
        if os.name == "posix" and proc.pid is not None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
        else:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
    while proc.returncode is None:
        try:
            await asyncio.shield(proc.wait())
        except asyncio.CancelledError:
            continue


async def run_generator(
    lease: SlotLease,
    source_data: bytes,
    fixed_side: str,
    size: int,
    mode: str,
) -> tuple[bytes, int, int, int]:
    script = generator_path()
    if not script.is_file():
        raise HTTPException(status_code=503, detail="生成器源码尚未配置。")
    temp_dir_obj = tempfile.TemporaryDirectory(prefix="fuse-bead-")
    cleanup_deferred = False
    try:
        temp_dir = Path(temp_dir_obj.name)
        output_dir = temp_dir / "output"

        def cleanup_temp_dir() -> None:
            try:
                temp_dir_obj.cleanup()
            except OSError:
                pass

        try:
            input_path, resolved_width, resolved_height = await run_image_work(
                lease,
                prepare_generation_source,
                temp_dir,
                source_data,
                fixed_side,
                size,
                on_deferred_done=cleanup_temp_dir,
            )
        except BaseException:
            if lease.deferred_future is not None:
                cleanup_deferred = True
            raise

        width_arg = str(size) if fixed_side == "width" else "auto"
        height_arg = str(size) if fixed_side == "height" else "auto"
        runner = Path(__file__).with_name("runner.py")
        command = [
            python_executable(),
            str(runner),
            "--generator",
            str(script),
            "--input",
            str(input_path),
            "--width",
            width_arg,
            "--height",
            height_arg,
            "--mode",
            mode,
            "--output-dir",
            str(output_dir),
        ]
        proc = await asyncio.create_subprocess_exec(
            *command,
            cwd=str(script.parent),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=(os.name == "posix"),
        )
        try:
            stdout_bytes, _stderr_bytes = await asyncio.wait_for(
                proc.communicate(),
                timeout=GENERATION_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError as exc:
            await _terminate_process(proc)
            raise HTTPException(status_code=504, detail="生成超时，请减小图纸尺寸。") from exc
        except BaseException:
            await _terminate_process(proc)
            raise

        if proc.returncode != 0:
            raise HTTPException(status_code=500, detail="生成器执行失败。")
        try:
            stdout_text = stdout_bytes.decode("utf-8", errors="replace").strip()
            metadata = json.loads(stdout_text.splitlines()[-1])
            colour_count = int(metadata["colour_count"])
            output_path = Path(metadata["output_path"])
        except (IndexError, KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=500, detail="无法读取生成结果统计。") from exc
        if not output_path.is_file():
            raise HTTPException(status_code=500, detail="未找到生成结果。")
        return output_path.read_bytes(), colour_count, resolved_width, resolved_height
    finally:
        if not cleanup_deferred:
            temp_dir_obj.cleanup()


def render_heif_preview(data: bytes) -> tuple[bytes, int, int, int, int]:
    try:
        with Image.open(io.BytesIO(data)) as image:
            if (image.format or "").upper() != "HEIF":
                raise HTTPException(status_code=400, detail="预览接口仅支持 HEIF 图片。")
            if getattr(image, "is_animated", False) and getattr(image, "n_frames", 1) > 1:
                raise HTTPException(status_code=400, detail="不支持动画或多帧图片。")
            validate_image_dimensions(*image.size)
            preview = ImageOps.exif_transpose(image)
            cropped: Image.Image | None = None
            try:
                source_width, source_height = preview.size
                visible_bounds = find_visible_bounds(preview)
                if not visible_bounds:
                    raise HTTPException(status_code=400, detail="图片没有可见内容。")
                visible_width = visible_bounds[2] - visible_bounds[0]
                visible_height = visible_bounds[3] - visible_bounds[1]
                target = preview
                if visible_bounds != (0, 0, source_width, source_height):
                    cropped = preview.crop(visible_bounds)
                    target = cropped
                target.thumbnail((MAX_PREVIEW_EDGE, MAX_PREVIEW_EDGE), Image.Resampling.LANCZOS)
                output = io.BytesIO()
                target.save(output, format="PNG", compress_level=6)
                return output.getvalue(), source_width, source_height, visible_width, visible_height
            finally:
                if cropped is not None:
                    cropped.close()
                if preview is not image:
                    preview.close()
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=400, detail="无法读取这张图片。") from exc


@asynccontextmanager
async def processing_queue_slot() -> AsyncIterator[SlotLease]:
    global waiting_tasks
    queued = processing_slot.locked() or waiting_tasks > 0
    if queued:
        if waiting_tasks >= MAX_QUEUED_TASKS:
            raise HTTPException(
                status_code=429,
                detail="当前处理队列已满，请稍后重试。",
                headers={"Retry-After": "10"},
            )
        waiting_tasks += 1
    acquired = False
    queued_decremented = False
    lease = SlotLease(queued)
    try:
        await processing_slot.acquire()
        acquired = True
        if queued:
            waiting_tasks -= 1
            queued_decremented = True
        yield lease
    finally:
        if queued and not queued_decremented:
            waiting_tasks -= 1
        if acquired:
            pending = lease.deferred_future
            if pending is not None:
                pending.add_done_callback(_release_slot_on_done)
            else:
                processing_slot.release()


@app.get("/api/v1/fuse-bead/health")
def health() -> dict[str, str]:
    return {"status": "ok", "generator": "ready" if generator_path().is_file() else "missing"}


@app.post("/api/v1/fuse-bead/preview")
async def preview(image: UploadFile = File(...)) -> Response:
    async with processing_queue_slot() as lease:
        source_data = await image.read(MAX_UPLOAD_BYTES + 1)
        if len(source_data) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="图片不能超过 20 MB。")
        if not source_data:
            raise HTTPException(status_code=400, detail="上传图片为空。")
        output_data, source_width, source_height, visible_width, visible_height = await run_image_work(
            lease,
            render_heif_preview,
            source_data,
        )
    return Response(
        content=output_data,
        media_type="image/png",
        headers={
            "Cache-Control": "no-store",
            "X-Source-Width": str(source_width),
            "X-Source-Height": str(source_height),
            "X-Visible-Width": str(visible_width),
            "X-Visible-Height": str(visible_height),
            "X-Queue-Waited": "true" if lease.queued else "false",
        },
    )


@app.post("/api/v1/fuse-bead/generate")
async def generate(
    image: UploadFile = File(...),
    fixed_side: str = Form(...),
    size: int = Form(...),
    mode: str = Form(...),
) -> Response:
    if fixed_side not in {"width", "height"}:
        raise HTTPException(status_code=400, detail="固定边参数无效。")
    if size < MIN_FIXED_SIZE:
        raise HTTPException(status_code=400, detail=f"图纸尺寸不能小于 {MIN_FIXED_SIZE} 格。")
    if size > MAX_GRID_EDGE:
        raise HTTPException(status_code=400, detail=f"图纸任一边不能超过 {MAX_GRID_EDGE} 格。")
    mode = mode.lower()
    if mode not in ALLOWED_MODES:
        raise HTTPException(status_code=400, detail="颜色模式仅支持 CM、CMS、CS 和 BW。")

    async with processing_queue_slot() as lease:
        source_data = await image.read(MAX_UPLOAD_BYTES + 1)
        if len(source_data) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="图片不能超过 20 MB。")
        if not source_data:
            raise HTTPException(status_code=400, detail="上传图片为空。")
        output_data, colour_count, resolved_width, resolved_height = await run_generator(
            lease,
            source_data,
            fixed_side,
            size,
            mode,
        )
    headers = {
        "Cache-Control": "no-store",
        "Content-Disposition": f'attachment; filename="fuse-bead-{resolved_width}x{resolved_height}-{mode}.png"',
        "X-Pattern-Width": str(resolved_width),
        "X-Pattern-Height": str(resolved_height),
        "X-Grid-Cell-Count": str(resolved_width * resolved_height),
        "X-Colour-Count": str(colour_count),
        "X-Queue-Waited": "true" if lease.queued else "false",
    }
    return Response(content=output_data, media_type="image/png", headers=headers)
