"""Persistent job manifests and exclusive ownership of the local worker queue."""
import json
import os
from pathlib import Path


def claim(directory: Path):
    directory.mkdir(parents=True, exist_ok=True)
    handle = (directory / ".worker.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        handle.close()
        raise RuntimeError("Another BEN3 server is using this queue.") from exc
    return handle


def store(folder, job):
    temporary = folder / "job.json.tmp"
    temporary.write_text(json.dumps(job), encoding="utf-8")
    temporary.replace(folder / "job.json")


def discard_cancelled_outputs(folder, index):
    # Only worker-generated files use this prefix. Originals use "input-<index>".
    for path in folder.glob(f"{index}-*"):
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            print(f"Could not remove partial output {path.name}: {exc}", flush=True)


def restore(directory):
    jobs = []
    for path in directory.glob("*/job.json"):
        job = json.loads(path.read_text(encoding="utf-8"))
        for item in job["items"]:
            if item["state"] == "cancelled":
                discard_cancelled_outputs(path.parent, item["index"])
        if job["state"] in ("processing", "queued"):
            for item in job["items"]:
                if item["state"] in ("processing", "queued"):
                    item.update(state="queued", message="Queued")
                    item.pop("frame", None)
                    item.pop("total", None)
            unfinished = any(i["state"] == "queued" for i in job["items"])
            job["state"] = "queued" if unfinished else "finished"
            store(path.parent, job)
        jobs.append(job)
    return sorted(jobs, key=lambda j: (j["submitted"] or j["created"], j["id"]))
