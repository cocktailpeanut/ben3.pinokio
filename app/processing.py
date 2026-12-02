"""Shared job settings and the persistent BEN3 inference worker."""

import gc
import json
import math
import re
import subprocess
import sys
from itertools import groupby
from pathlib import Path

APP = Path(__file__).resolve().parent
DEFAULT_WEIGHTS = APP / "models/default/ben3.pth"
IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
VIDEO_TYPES = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"}

DEFAULTS = {
    "device": "auto",
    "size": 1024,
    "batch": 1,
    "fp16": True,
    "compile": False,
    "compile_mode": "reduce-overhead",
    "source": "installed",
    "repo": "PramaLLC/BEN3",
    "filename": "ben3.pth",
    "checkpoint": "",
    "format": "webm",
    "color": "#ffffff",
    "audio": True,
    "fps": None,
    "limit": None,
}


def settings(raw):
    if not isinstance(raw, dict) or raw.keys() - DEFAULTS.keys():
        raise ValueError("Unrecognized processing settings.")
    opts = {**DEFAULTS, **raw}
    choices = {
        "device": ("auto", "cpu", "cuda", "mps"),
        "source": ("installed", "hub", "local"),
        "format": ("mp4", "webm"),
        "compile_mode": (
            "default",
            "reduce-overhead",
            "max-autotune",
            "max-autotune-no-cudagraphs",
        ),
    }
    for key, allowed in choices.items():
        if opts[key] not in allowed:
            raise ValueError(f"Choose a supported {key}.")
    for key in ("size", "batch", "limit"):
        if key == "limit" and opts[key] is None:
            continue
        if type(opts[key]) is not int or opts[key] < 1:
            raise ValueError(f"{key.capitalize()} must be a positive whole number.")
    if opts["size"] < 16 or opts["size"] % 16:
        raise ValueError("Choose an inference size in multiples of 16 pixels.")
    fps = opts["fps"]
    if fps is not None and (
        type(fps) not in (int, float) or not math.isfinite(fps) or fps <= 0
    ):
        raise ValueError("Frame rate must be positive.")
    if any(type(opts[k]) is not bool for k in ("audio", "fp16", "compile")):
        raise ValueError("Invalid toggle setting.")
    if not isinstance(opts["color"], str) or not re.fullmatch(
        r"#[0-9a-fA-F]{6}", opts["color"]
    ):
        raise ValueError("Choose a six-digit background color.")
    for key in ("repo", "filename", "checkpoint"):
        if not isinstance(opts[key], str):
            raise TypeError(f"Invalid {key}.")
    if opts["source"] == "local":
        p = Path(opts["checkpoint"]).expanduser()
        if not p.is_absolute() or p.suffix.lower() != ".pth" or not p.is_file():
            raise ValueError("Enter the full path to an existing .pth checkpoint.")
    if opts["source"] == "hub" and not (
        opts["repo"].strip() and opts["filename"].strip()
    ):
        raise ValueError("Enter a model repository and a weights filename.")
    return opts


def emit(**event):
    print(json.dumps(event), flush=True)


def model_parameters(opts):
    """Return the effective BEN3 constructor arguments and local weights version."""
    import torch

    device = opts["device"]
    if device == "auto":
        device = (
            "cuda"
            if torch.cuda.is_available()
            else "mps"
            if torch.backends.mps.is_available()
            else "cpu"
        )
    if device == "cuda" and not torch.cuda.is_available():
        raise ValueError(
            "CUDA is unavailable. Choose Automatic or CPU in Advanced settings."
        )
    if device == "mps" and not torch.backends.mps.is_available():
        raise ValueError(
            "Apple GPU is unavailable. Choose Automatic or CPU in Advanced settings."
        )
    kwargs = {
        "device": device,
        "image_size": opts["size"],
        "use_fp16": device == "cuda" and opts["fp16"],
        "compile_model": opts["compile"],
    }
    if opts["compile"]:
        kwargs["compile_mode"] = opts["compile_mode"]
    if opts["source"] == "hub":
        kwargs.update(repo_id=opts["repo"].strip(), filename=opts["filename"].strip())
        return kwargs, None
    path = DEFAULT_WEIGHTS if opts["source"] == "installed" else Path(opts["checkpoint"]).expanduser()
    path = path.resolve()
    stamp = path.stat()
    kwargs["checkpoint_path"] = str(path)
    return kwargs, (stamp.st_dev, stamp.st_ino, stamp.st_size, stamp.st_mtime_ns)


def process_images(model, folder, items):
    from PIL import Image

    images, valid = [], []
    for item in items:
        try:
            with Image.open(folder / item["input"]) as source:
                images.append(source.copy())
            valid.append(item)
        except (OSError, ValueError, Image.DecompressionBombError):
            emit(
                index=item["index"],
                state="error",
                message="Cannot read this image. Try exporting it as PNG or JPEG.",
            )
    if not images:
        return
    foregrounds, masks = model.inference(images)
    for item, foreground, mask in zip(valid, foregrounds, masks):
        index = item["index"]
        foreground.save(folder / f"{index}-cutout.png")
        mask.save(folder / f"{index}-mask.png")
        emit(index=index, state="ready", message="Ready to export")


def process_video(model, folder, item, opts):
    index = item["index"]
    webm = opts["format"] == "webm"
    output = folder / f"{index}-video.{opts['format']}"
    raw = output if webm else folder / f"{index}-raw.mp4"
    color = tuple(int(opts["color"][i : i + 2], 16) for i in (1, 3, 5))
    model.segment_video(
        str(folder / item["input"]),
        output_path=str(raw),
        fps=opts["fps"],
        batch=opts["batch"],
        max_frames=opts["limit"],
        webm=webm,
        rgb_value=color,
        add_audio=opts["audio"],
    )
    if not webm:
        # BEN3 writes MPEG-4 Part 2. H.264 makes the exported MP4 playable in browsers.
        emit(index=index, state="processing", message="Encoding MP4")
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-i",
                str(raw),
                "-c:v",
                "libx264",
                "-vf",
                "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
                str(output),
            ],
            check=True,
        )
        raw.unlink()
    emit(index=index, state="ready", message="Ready to export")


def process_items(folder, opts, model, pending):
    healthy = True
    for kind, consecutive in groupby(pending, key=lambda item: item["kind"]):
        items = list(consecutive)
        size = opts["batch"] if kind == "image" else 1
        for start in range(0, len(items), size):
            # Waiting files may have been cancelled while earlier groups ran.
            current = json.loads((folder / "job.json").read_text(encoding="utf-8"))
            group = [item for item in items[start:start + size]
                     if current["items"][item["index"]]["state"] != "cancelled"]
            if not group:
                continue
            for item in group:
                emit(index=item["index"], state="processing", message="Removing background" if kind == "image" else "Processing video")
            try:
                if kind == "image":
                    process_images(model, folder, group)
                else:
                    process_video(model, folder, group[0], opts)
            except Exception as exc:  # noqa: BLE001 - report model errors per group
                healthy = False
                for item in group:
                    emit(index=item["index"], state="error", message=str(exc))
                gc.collect()
    return healthy


def run(folders):
    model = loaded_parameters = None
    for folder in folders:
        job = json.loads((folder / "job.json").read_text(encoding="utf-8"))
        pending = [
            item for item in job["items"]
            if item["state"] in ("queued", "processing") and not item.get("hidden")
        ]
        if pending:
            opts = job["settings"]
            parameters = model_parameters(opts)
            if parameters != loaded_parameters:
                emit(index=pending[0]["index"], state="processing", message="Loading BEN3")
                from ben3 import BEN3

                model = None
                gc.collect()
                kwargs, _ = parameters
                constructor = BEN3.from_pretrained if "repo_id" in kwargs else BEN3
                model = constructor(**kwargs)
                loaded_parameters = parameters
            if not process_items(folder, opts, model, pending):
                model = loaded_parameters = None
        emit(done=True)


if __name__ == "__main__":
    try:
        if sys.argv[1:]:
            folders = map(Path, sys.argv[1:])
        else:
            folders = (Path(json.loads(line)) for line in sys.stdin)
        run(folders)
    except Exception as exc:  # noqa: BLE001 - report backend failures across the worker boundary
        emit(fatal=str(exc) or type(exc).__name__)
        sys.exit(1)
