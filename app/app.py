import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

import history
from flask import Flask, abort, jsonify, request, send_file
from processing import APP, DEFAULTS, IMAGE_TYPES, VIDEO_TYPES, settings
from werkzeug.serving import make_server
from werkzeug.utils import secure_filename

app = Flask(__name__, static_folder=str(APP / "static"))
root = APP / "history"
executor = ThreadPoolExecutor(max_workers=1)
jobs = {}
lock = threading.Lock()
stopping = threading.Event()
worker = None
worker_interrupted = threading.Event()


@app.before_request
def local_requests():
    host = urlsplit(request.host_url).hostname or ""
    if host not in {"127.0.0.1", "localhost", "::1"} and not host.endswith(
        ".localhost"
    ):
        abort(403, "Use the local workspace URL.")
    if request.method == "POST":
        origin = request.headers.get("Origin")
        if request.headers.get("Sec-Fetch-Site") == "cross-site" or (
            origin and urlsplit(origin).netloc != request.host
        ):
            abort(403, "Open BEN3 to submit a job.")


@app.after_request
def protect_content(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(400)
@app.errorhandler(403)
@app.errorhandler(404)
@app.errorhandler(409)
@app.errorhandler(413)
def api_error(exc):
    return jsonify(error=exc.description), exc.code


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/api/settings")
def defaults():
    return jsonify(DEFAULTS)


def stop_worker():
    """Stop inference and any encoder it started. Caller holds the queue lock."""
    if worker is None or worker.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(worker.pid), "/T", "/F"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
        )
        if worker.poll() is None:
            worker.terminate()
    else:
        try:
            os.killpg(worker.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass


def discard_worker():
    """Reap a worker after its output reader has returned. Caller holds the lock."""
    global worker
    if worker is not None:
        stop_worker()
        worker.wait()
        try:
            worker.stdin.close()
        except BrokenPipeError:
            pass
        worker.stdout.close()
        worker = None


def run_worker(job, folder):
    global worker
    with lock:
        if stopping.is_set() or worker_interrupted.is_set():
            return None
        if worker is not None and worker.poll() is not None:
            discard_worker()
        if worker is None:
            worker = subprocess.Popen(
                [sys.executable, "-u", str(APP / "processing.py")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                encoding="utf-8", errors="replace", start_new_session=os.name != "nt",
            )
        process = worker
        process.stdin.write(json.dumps(str(folder)) + "\n")
        process.stdin.flush()

    active = None
    for line in process.stdout:
        if line.startswith("Processed ") and active is not None:
            progress = re.search(r"Processed (\d+)/(\d+|\?)", line)
            with lock:
                if progress and active["state"] == "processing" and not worker_interrupted.is_set():
                    active["frame"] = int(progress[1])
                    active["total"] = None if progress[2] == "?" else int(progress[2])
                    active["message"] = f"Processing frame {progress[1]} of {progress[2]}"
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("done"):
            return None
        if "fatal" in event:
            return event["fatal"]
        if "index" in event:
            with lock:
                active = job["items"][event["index"]]
                if worker_interrupted.is_set():
                    continue
                if active["state"] == "cancelled":
                    # Cancellation raced the child's final check before a batch.
                    if event["state"] == "processing":
                        worker_interrupted.set()
                        stop_worker()
                    continue
                active.update(state=event["state"], message=event["message"])
                history.store(folder, job)
    return "The processing worker stopped. Try a smaller inference size or batch."


def run_job(job_id):
    folder = root / job_id
    job = jobs[job_id]
    while not stopping.is_set():
        with lock:
            first = next((i for i in job["items"] if i["state"] == "queued"), None)
            if first is None:
                return
            worker_interrupted.clear()
            job["state"] = "processing"
            if worker is None or worker.poll() is not None:
                first.update(state="processing", message="Loading BEN3")
            history.store(folder, job)
        try:
            fatal = run_worker(job, folder)
        except OSError as exc:
            fatal = str(exc)
        with lock:
            retry = worker_interrupted.is_set() or stopping.is_set()
            if retry or fatal is not None:
                discard_worker()
            for item in job["items"]:
                if item["state"] == "cancelled":
                    history.discard_cancelled_outputs(folder, item["index"])
                elif item["state"] in ("queued", "processing"):
                    if retry:
                        item.update(state="queued", message="Queued")
                        item.pop("frame", None)
                        item.pop("total", None)
                    else:
                        item.update(state="error", message=fatal)
            job["state"] = "queued" if any(i["state"] == "queued" for i in job["items"]) else "finished"
            history.store(folder, job)
            if job["state"] == "finished":
                return


def register(job_id, folder, items, opts, draft=False):
    with lock:
        now = time.time()
        job = {
            "id": job_id, "created": now, "submitted": None if draft else now,
            "state": "draft" if draft else "queued", "items": items,
            "settings": opts, "format": opts["format"],
        }
        history.store(folder, job)
        jobs[job_id] = job
        if not draft:
            executor.submit(run_job, job_id)
    return jsonify(id=job_id), 202


def read_settings(raw):
    try:
        return settings(raw)
    except (ValueError, TypeError) as exc:
        abort(400, str(exc))


@app.post("/api/jobs")
def submit():
    try:
        opts = read_settings(json.loads(request.form.get("settings", "{}")))
    except ValueError as exc:
        abort(400, str(exc))
    uploads = request.files.getlist("files")
    if not uploads or any(not upload.filename for upload in uploads):
        abort(400, "Choose at least one image or video.")
    draft = request.form.get("draft") == "true"
    job_id = uuid.uuid4().hex
    folder = root / job_id
    folder.mkdir()
    items = []
    try:
        for i, upload in enumerate(uploads):
            name = upload.filename.replace("\\", "/").rsplit("/", 1)[-1]
            name = re.sub(r"[\x00-\x1f\x7f]", "_", name)
            ext = Path(name).suffix.lower()
            if ext not in IMAGE_TYPES | VIDEO_TYPES:
                abort(400, f"Unsupported file type for {name}.")
            filename = f"input-{i}{ext}"
            upload.save(folder / filename)
            items.append({
                "index": i, "name": name, "input": filename, "has_original": True,
                "kind": "image" if ext in IMAGE_TYPES else "video",
                "state": "draft" if draft else "queued",
                "message": "Ready to process" if draft else "Queued",
            })
        return register(job_id, folder, items, opts, draft)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@app.get("/api/jobs")
def queue():
    with lock:
        return jsonify([job for job in jobs.values() if any(not item.get("hidden") for item in job["items"])])


@app.post("/api/jobs/<job_id>/settings")
def draft_settings(job_id):
    opts = read_settings(request.get_json())
    with lock:
        job = jobs.get(job_id)
        if not job:
            abort(404, "Unknown job.")
        if job["state"] != "draft":
            abort(409, "This job has already been submitted.")
        job.update(settings=opts, format=opts["format"])
        history.store(root / job_id, job)
    return jsonify(id=job_id)


@app.post("/api/jobs/<job_id>/start")
def start_draft(job_id):
    opts = read_settings(request.get_json())
    with lock:
        job = jobs.get(job_id)
        if not job:
            abort(404, "Unknown job.")
        if job["state"] != "draft":
            abort(409, "This job has already been submitted.")
        if all(item.get("hidden") for item in job["items"]):
            abort(404, "This draft has been removed.")
        job.update(state="queued", submitted=time.time(), settings=opts, format=opts["format"])
        for item in job["items"]:
            if not item.get("hidden"):
                item.update(state="queued", message="Queued")
        history.store(root / job_id, job)
        executor.submit(run_job, job_id)
    return jsonify(id=job_id), 202


def find_item(job_id, index):
    job = jobs.get(job_id)
    if not job or type(index) is not int or not 0 <= index < len(job["items"]):
        abort(404, "Unknown file.")
    return job["items"][index]


@app.post("/api/jobs/<job_id>/<int:index>/rerun")
def rerun(job_id, index):
    opts = read_settings(request.get_json())
    source = find_item(job_id, index)
    original = root / job_id / source["input"]
    if not original.is_file():
        abort(409, "Import the original file to process it again.")
    new_id = uuid.uuid4().hex
    folder = root / new_id
    folder.mkdir()
    name = "input-0" + original.suffix
    try:
        try:
            os.link(original, folder / name)
        except OSError:
            shutil.copyfile(original, folder / name)
        item = dict(index=0, input=name, name=source["name"], kind=source["kind"],
                    has_original=True, state="queued", message="Queued")
        return register(new_id, folder, [item], opts)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@app.post("/api/jobs/<job_id>/<int:index>/cancel")
def cancel_item(job_id, index):
    with lock:
        item = find_item(job_id, index)
        if item["state"] == "cancelled":
            return "", 204
        if item["state"] not in ("queued", "processing"):
            abort(409, "Only waiting or running files can be cancelled.")
        was_running = item["state"] == "processing"
        item.update(state="cancelled", message="Cancelled")
        item.pop("frame", None)
        item.pop("total", None)
        job = jobs[job_id]
        if job["state"] == "queued" and not any(i["state"] == "queued" for i in job["items"]):
            job["state"] = "finished"
        history.store(root / job_id, job)
        if was_running:
            worker_interrupted.set()
            stop_worker()
    return "", 204


@app.post("/api/jobs/<job_id>/<int:index>/hide")
def hide(job_id, index):
    with lock:
        item = find_item(job_id, index)
        if item["state"] in ("processing", "queued"):
            abort(409, "This file is still in the queue.")
        item["hidden"] = True
        history.store(root / job_id, jobs[job_id])
    return "", 204


@app.get("/api/jobs/<job_id>")
def status(job_id):
    with lock:
        if job_id not in jobs:
            abort(404, "Unknown job.")
        return jsonify(jobs[job_id])


def artifact(job_id, index, variant):
    job = jobs.get(job_id)
    if not job or type(index) is not int or not 0 <= index < len(job["items"]):
        abort(404, "Unknown result.")
    item = job["items"][index]
    if item["state"] != "ready":
        abort(404, "The result is still unavailable.")
    if item["kind"] == "image" and variant in ("cutout", "mask"):
        suffix = "png"
    elif item["kind"] == "video" and variant == "video":
        suffix = job["format"]
    else:
        abort(404, "Unknown export format.")
    name = f"{Path(item['name']).stem}-{variant}.{suffix}"
    return root / job_id / f"{index}-{variant}.{suffix}", name


@app.get("/api/jobs/<job_id>/<int:index>/<variant>")
def get_artifact(job_id, index, variant):
    if variant == "original":
        item = find_item(job_id, index)
        path = root / job_id / item["input"]
        if not item["has_original"] or not path.is_file():
            abort(404, "Original unavailable.")
        response = send_file(path, download_name=item["name"], conditional=True)
        response.headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
        return response
    path, name = artifact(job_id, index, variant)
    return send_file(
        path,
        download_name=name,
        as_attachment=request.args.get("download") == "1",
        conditional=True,
    )


@app.post("/api/bundle")
def bundle():
    selection = request.get_json(silent=True)
    if not isinstance(selection, list) or not selection:
        abort(400, "Select processed files to download.")
    exports = []
    for ref in selection:
        if not isinstance(ref, dict) or not isinstance(ref.get("id"), str):
            abort(400, "Invalid result reference.")
        exports.append(artifact(ref["id"], ref.get("index"), ref.get("variant")))
    # A spooled file avoids keeping a batch of completed videos in memory.
    # send_file owns the handle until the response finishes streaming.
    output = tempfile.SpooledTemporaryFile(max_size=2**20)  # noqa: SIM115
    with zipfile.ZipFile(output, "w", allowZip64=True) as archive:
        for number, (path, name) in enumerate(exports, 1):
            archive.write(path, f"{number:03d}-{secure_filename(name) or path.name}")
    output.seek(0)
    return send_file(
        output,
        mimetype="application/zip",
        as_attachment=True,
        download_name="ben3-exports.zip",
    )


if __name__ == "__main__":
    owner = history.claim(root)
    server = make_server(
        "127.0.0.1", int(os.getenv("BEN3_PORT", os.getenv("CUTROOM_PORT", "0"))), app, threaded=True
    )
    for recovered in history.restore(root):
        jobs[recovered["id"]] = recovered
        if recovered["state"] == "queued":
            executor.submit(run_job, recovered["id"])
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f"BEN3 is running at http://127.0.0.1:{server.server_port}", flush=True)
    try:
        server.serve_forever()
    finally:
        stopping.set()
        with lock:
            stop_worker()
        executor.shutdown(wait=True, cancel_futures=True)
        with lock:
            discard_worker()
        server.server_close()
