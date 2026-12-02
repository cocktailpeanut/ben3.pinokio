# BEN3

[![Install with Pinokio](https://badges.pinokio.co/install.svg)](https://pinokio.co/resolve?url=https://github.com/cocktailpeanut/ben3.pinokio)

This app provides a local, preview-first workspace for the public [BEN3 background-removal model](https://github.com/PramaLLC/BEN3). It produces transparent foregrounds and grayscale masks from images, transparent VP9 WebM clips, and solid-background H.264 MP4 clips. Inference runs on the computer hosting Pinokio.

https://github.com/user-attachments/assets/ba1a2ae9-1d63-496e-935b-8a6f60645895

## Run with Pinokio

1. Open this launcher in Pinokio and choose **Install**. Pinokio installs a Python environment, the pinned BEN3 package and its dependencies, and downloads the official 465 MB checkpoint. The initial installation needs internet access.
2. Choose **Start**. **Open Web UI** opens the local address assigned at startup. The sample poppy includes an actual BEN3 result and works immediately.
3. Click **Import files** in the queue header (in the navbar on mobile), or drop images and videos onto the workspace. Images start processing immediately. Select a video, choose its output and audio settings, then click **Process video**.
4. Choose **Compare**, **Original**, **Cutout**, or **Mask** for an image. Drag the comparison handle or focus it and use the arrow keys. Choose a backdrop and zoom to inspect edges. Use the scrollbars or a trackpad to pan when zoomed in.
5. Export settings sit under the preview. The **Queue** scrolls independently on the right and shows active files first, then waiting files in submission order, unsubmitted videos, and completed, failed, or cancelled runs. On narrow screens the queue shows three rows below the editor. **View all** opens the full list. Video rows show frame progress when the model reports it. Use **Cancel** on a waiting or running row to stop that file. Its original stays available for **Retry**. Other files continue in queue order. Select any row to preview it. Use the download button on a finished row to save its export.
6. You can leave and return while BEN3 processes files. The queue, uploaded originals, and finished exports are saved in `app/history` and reopen across tabs, refreshes, and app restarts. After a server interruption, completed files stay ready and the unfinished file starts again from the beginning. **Process again** creates a separate run. The × button hides an item from the queue.

**Advanced settings** controls inference size (default 1024), images or frames per model batch, device, CUDA half precision, model compilation and mode, model source, output frame rate, and a source frame limit. A frame limit of 12 processes the first 12 source frames. Leave frame rate and limit blank for the entire clip at its original rate. Apply changes and reprocess to make a new export. The color picker applies to MP4. Preview backdrops only change the display.

BEN3 loads on the first job and stays in memory for later images and videos with the same model settings. Changing the export format or batch size reuses the model. Cancelling a running file stops the worker, so the next job loads BEN3 again.

Automatic device selection prefers CUDA, then Apple MPS, then CPU. Lower inference size or batch size if memory is limited. The default installed checkpoint works offline. Alternatively enter a Hugging Face repository and weights filename, or the absolute path to a compatible local BEN3 .pth checkpoint. Compilation adds startup time and depends on the PyTorch build, device, and system toolchain.

Pinokio supplies FFmpeg and FFprobe. MP4 export also requires its H.264 encoder and transparent WebM requires its VP9 encoder. Supported image extensions are PNG, JPEG, WebP, BMP, and TIFF. Video inputs are MP4, M4V, MOV, AVI, MKV, and WebM, subject to the codecs in OpenCV. The browser determines which original media it can display.

**Update** fast-forwards a checkout that has an upstream Git branch and refreshes the installation against the launcher's dependency manifest. A local checkout without an upstream refreshes its installation. Stop the running app in Pinokio before maintenance. **Reset** removes the environment, default checkpoint, and temporary processing data. Choose **Install** again to rebuild. Saved queue history and exports in `app/history` survive Reset.

## HTTP API

Use the address shown by **Open Web UI** as the base URL. All routes below are relative to it. Media uploads and processing stay local. Custom Hugging Face models require a network connection on their first download.

| Method and route | Request and result |
| --- | --- |
| GET /api/settings | Returns the full default settings object. |
| POST /api/jobs | Multipart form with one or more repeated **files** fields and an optional **settings** JSON string. Returns HTTP 202 and a job **id**. |
| GET /api/jobs | Lists saved jobs and their ordered items. Hidden items are flagged and completely hidden jobs are omitted. |
| POST /api/jobs/{id}/settings | Saves a JSON settings object for a draft. Create a draft with the **draft=true** multipart field on submission. |
| POST /api/jobs/{id}/start | Queues a draft with the supplied JSON settings. |
| POST /api/jobs/{id}/{index}/rerun | Creates a new run from a saved original and JSON settings. |
| POST /api/jobs/{id}/{index}/cancel | Cancels a queued or processing file, retaining its original. Returns 204, including on repeated cancellation, or 409 for other states. |
| POST /api/jobs/{id}/{index}/hide | Hides a draft, completed, failed, or cancelled item. |
| GET /api/jobs/{id}/{index}/original | Serves the saved original when **has_original** is true. |
| GET /api/jobs/{id} | Returns job state and ordered items with **index**, **name**, **kind**, **state**, and **message**. Submitted items end in **ready**, **error**, or **cancelled**. Job state ends in **finished**, including jobs with item errors. |
| GET /api/jobs/{id}/{index}/cutout | RGBA PNG for a ready image. |
| GET /api/jobs/{id}/{index}/mask | Grayscale PNG for a ready image. |
| GET /api/jobs/{id}/{index}/video | Processed WebM or MP4. Add **?download=1** to any output URL to request a download. |
| POST /api/bundle | JSON list of result references, each containing **id**, **index** and **variant** (cutout, mask or video). Returns a ZIP file. |

Supported settings include **device** (auto, cpu, mps, cuda), **size** (pixels in multiples of 16), **batch**, **fp16**, **compile**, **compile_mode**, **source** (installed, local, hub), **checkpoint** (local path), **repo** and **filename**. Video settings are **format** (webm or mp4), **color** (hex RGB), **audio** (boolean), **fps** and **limit**. Omit values to keep defaults. Jobs run serially, with batched inference within a job. Jobs, original uploads, and finished results are stored locally across server restarts. Video items include **frame** and **total** when the worker reports them.

### JavaScript

Run this in the workspace's browser console after choosing a file in a file input, or call it from another same-origin interface.

```js
async function removeBackground(file) {
  const body = new FormData()
  body.append("files", file)
  const submission = await fetch("/api/jobs", { method: "POST", body })
  if (!submission.ok) throw Error((await submission.json()).error)
  const { id } = await submission.json()
  for (;;) {
    const response = await fetch("/api/jobs/" + id)
    if (!response.ok) throw Error((await response.json()).error)
    const { items } = await response.json()
    if (["error", "cancelled"].includes(items[0].state)) throw Error(items[0].message)
    if (items[0].state === "ready") {
      return (await fetch("/api/jobs/" + id + "/0/cutout")).blob()
    }
    await new Promise(resolve => setTimeout(resolve, 750))
  }
}
```

### Python

This example uses the requests package. Set the BEN3_URL environment variable to the running app's address.

```python
import os
import time
from pathlib import Path

import requests

base = os.environ["BEN3_URL"].rstrip("/")
with open("input.jpg", "rb") as image:
    response = requests.post(f"{base}/api/jobs", files={"files": image})
response.raise_for_status()
job_id = response.json()["id"]
while True:
    response = requests.get(f"{base}/api/jobs/{job_id}")
    response.raise_for_status()
    item = response.json()["items"][0]
    if item["state"] == "ready":
        break
    if item["state"] in ("error", "cancelled"):
        raise RuntimeError(item["message"])
    time.sleep(0.75)
result = requests.get(f"{base}/api/jobs/{job_id}/0/mask")
result.raise_for_status()
Path("mask.png").write_bytes(result.content)
```

### curl

For this shell example, set BEN3_URL to the running app's address, then substitute the returned ID for JOB_ID. Poll until the item is ready before downloading.

```sh
curl -f -F 'files=@clip.mp4' -F 'settings={"format":"mp4","color":"#ffffff","audio":true}' "$BEN3_URL/api/jobs"
curl -f "$BEN3_URL/api/jobs/JOB_ID"
curl -f "$BEN3_URL/api/jobs/JOB_ID/0/video" -o foreground.mp4
```

## Credits

The original workspace and Pinokio launcher code are available under the [MIT License](LICENSE).

The public model and inference code are by Prama LLC. The proprietary fusion model is offered separately by its authors. See the [model card](https://huggingface.co/PramaLLC/BEN3) for model information and terms. The sample poppy is an AI-generated studio photograph. Its cutout and mask were exported with the installed public model at 1024 pixels. DM Sans is bundled under the [SIL Open Font License](app/static/font/OFL.txt).
