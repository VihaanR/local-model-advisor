# Local Model Advisor

Find local AI models that **actually fit your machine** — from inside VS Code.

One scan reads your CPU, RAM and GPU, cross-references the most-downloaded
GGUF models on Hugging Face, and ranks what your hardware can really run:

- **GPU TURBO** — fits entirely in VRAM (fastest)
- **HYBRID** — partial GPU offload
- **CPU OK** — fits in system RAM

Each recommendation ships with a one-click `ollama run hf.co/<model>` command.

![screenshot](media/screenshot.png)
## Usage

1. Click the **Local Model Advisor** icon in the activity bar (the left-hand
   strip). The view opens idle — nothing runs until you ask it to.
2. Hit **SCAN**. Re-opening the sidebar later replays the last results instead
   of re-scanning.
3. Work through the results:
   - **Filter** by tier — All / GPU TURBO / HYBRID / CPU OK.
   - **Sort** by Recommended, params (↓/↑), downloads, size, name, source site,
     company of origin, or model family.
   - **Page** through every model that fits, 25 at a time — there is no top-N cut.
   - Click a model name to open its Hugging Face page, **⧉ ollama run** to
     copy its command, or **▶ pull & run** to run it in an integrated terminal.
     Models Ollama already has are marked **installed**.

The command palette still works: **Local Model Advisor: Scan Hardware &
Recommend Models** focuses the sidebar and starts a scan.

Company of origin and model family are read from each model's Hugging Face
`base_model:` lineage, not from the repository owner — most popular GGUF repos
belong to re-packagers rather than the lab that trained the model. When the
lineage does not resolve, the company reads `Unknown` rather than a guess.

## Optional: Hugging Face token

The advisor works without any account. If you hit API rate limits, add a free
`read` token from <https://huggingface.co/settings/tokens> via
**Local Model Advisor: Set Hugging Face Token** — it is stored in your OS
keychain (VS Code SecretStorage), never in settings or on disk in plain text.

## Privacy

Hardware details never leave your machine. Each scan makes two public,
read-only catalog requests: the model listing from `huggingface.co`, and the
GPT4All catalog from `gpt4all.io/models/models3.json`. Neither request includes
anything about your hardware. If you set a Hugging Face token, it is sent only
to `huggingface.co`. For the top results it also reads each repository's
public file list on `huggingface.co`, to get real file sizes.

The model list is cached on this machine for 6 hours, so rescans skip the catalog download.
When the catalog can't be reached, the last list fetched (up to 30 days old) is
shown, and failing that, a bundled catalog.

If Ollama is running, the advisor asks it, on `127.0.0.1` only, which models
you have already pulled, and marks them as installed.

## How sizes are estimated

Each row picks the best quantization your machine can run: the highest
quality that fits fully on the GPU (capped at Q8_0), or Q4_K_M when the model
has to run from system RAM, where a bigger file means fewer tokens per second.
Quants below ~3.5 bits per weight (Q2 and lower) are never offered.

- **Parameter counts** come from Hugging Face's own GGUF metadata, cross-checked
  against the repository name.
- **File sizes** are the real sizes of the files in the repository for the top
  results. When a size is estimated instead, it is marked with `~`, the row
  shows `Q4_K_M?`, and the copied command leaves the quant tag off, so Ollama
  loads the repo's default, which is Q4_K_M when the repo has it and another
  quant when it does not.
- **Memory needed** includes the KV cache for the context length in the
  `localModelAdvisor.contextLength` setting. By default it matches what
  `ollama run` allocates on your machine: 4k tokens below 24 GB of VRAM, 32k
  from 24 GB, 256k from 48 GB, capped at each model's own maximum (32k when
  the catalog does not say).

With several GPUs of one vendor, their VRAM is added up, as Ollama splits a model
across them, with a compute buffer reserved on each card.

Reported VRAM can still be wrong on some drivers. Treat tiers as guidance.
