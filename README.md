# Recall

A Node.js app for a small daily memory practice: **Kim’s game**, **Leitner card reviews**, and **closed-book recall**. The responsive interface works in a desktop or phone browser. Optional local AI can assess written answers and generate image packs for Kim’s game.

## Run it

Install **Node.js 24 or newer**, then:

```sh
git clone https://github.com/georgeowilliams/recall.git
cd recall
npm start
```

Open **http://127.0.0.1:3000**. The base app needs no third-party packages, build step, or API keys. The server uses Node’s built-in HTTP and filesystem APIs. The app’s interface assets, including its fonts, do not require a CDN or external service. Local AI is optional and uses model services that you install separately.

For development:

```sh
npm run dev
```

Node restarts when the server source changes. Refresh the browser after editing files in `public/`.

## Use it on your iPhone

Run the app on your computer, and connect your phone to the same local network. To allow connections from that network, set `HOST=0.0.0.0`.

**Windows PowerShell:**

```powershell
$env:HOST = "0.0.0.0"
npm start
```

**macOS / Linux:**

```sh
HOST=0.0.0.0 npm start
```

On the phone, open your computer’s local IP address with port `3000`, for example `http://192.168.1.50:3000` if that is your computer’s address. `127.0.0.1` on the phone refers to the phone itself. The computer must remain running, and its firewall must allow the connection.

Alternatively, copy `.env.example` to `.env`, set the host and port there, and use `npm start`. Existing environment variables take precedence over `.env`. Default settings are `HOST=127.0.0.1` and `PORT=3000`. There is no native iOS build or Xcode requirement for this version.

The computer runs Recall, Ollama, and ComfyUI; the phone only opens Recall in its browser. Ollama and ComfyUI can keep their default loopback addresses on the computer. The phone does not need to run or download the models.

## Optional local AI

One local text model assesses both blurt responses and typed card answers. A separate local image model generates Kim’s-game pictures. Recall does not download models automatically and has no automatic cloud fallback. Ordinary self-checks and the original object tiles remain available when either service is off.

### Set up Ollama for answer assessment

Install and start [Ollama](https://ollama.com/), then choose a locally installed model. To see the exact available names:

```sh
ollama list
```

`qwen3:32b` is a starting candidate for this app’s grading tasks. Its published Q4_K_M build is approximately 20 GB to download; inference also uses memory for the context and runtime. It has **not** yet been evaluated with Recall on the user’s hardware, so this is a configuration example pending local quality and speed checks. See the [official model entry](https://ollama.com/library/qwen3:32b).

If you want to install that candidate:

```sh
ollama pull qwen3:32b
```

Copy `.env.example` to `.env` if needed and set:

```dotenv
RECALL_AI_PROVIDER=ollama
RECALL_AI_URL=http://127.0.0.1:11434
RECALL_AI_MODEL=qwen3:32b
```

Use the exact model name from `ollama list` if you choose another model. Restart Recall with `npm start`, then open **Practice → Local AI** to see the configured provider and model. The configuration indicator means settings are present; an actual assessment checks that the service and model respond.

The default context length is 16,384 tokens and the assessment deadline is 120 seconds. Optional settings:

```dotenv
RECALL_AI_CONTEXT_LENGTH=16384
RECALL_AI_TIMEOUT_MS=120000
```

Long sources may need a larger context or a shorter passage. With Ollama, Recall sends the configured context length with each request. The model must support structured JSON output. The app validates the returned criteria, statuses, and quotations before showing an assessment.

For a local OpenAI-compatible server such as LM Studio, use `RECALL_AI_PROVIDER=openai-compatible`, a local base URL such as `http://127.0.0.1:1234/v1`, and that server’s loaded model identifier. Set `RECALL_AI_API_KEY` only if the local server requires a token. Load the model with enough context in that server’s settings. Supported addresses are loopback or private-network IP addresses; cloud-tagged model names and redirects are rejected.

### How answer assessment works

- **Leitner:** type an answer before revealing the reference, then choose **Assess with local AI**. Inspect the explanation and source/answer quotations. Accept the proposed result or choose your own grade. The existing five-box scheduler applies the final choice; the model never selects dates or intervals.
- **Blurt:** reconstruct the hidden passage, then request an assessment. The result separates present, partial, missing, contradicted, and uncertain ideas. Save the feedback with your source and response, and choose a gap to revisit.
- **Rubrics:** criteria are extracted from the source or reference without the user’s answer, then the answer is assessed against those criteria. Equivalent wording is allowed; counts, names, and relationships must retain their meaning when they are part of a criterion.
- **Failures and uncertainty:** an unavailable model, invalid response, or timeout leaves the written answer intact. You can retry or use a self-check. An uncertain assessment does not automatically change a card’s schedule.

Structured output checks establish the response format and the existence of quoted evidence. They do not prove that a model interpreted the answer correctly. The feedback remains inspectable and card grades can be overridden.

### Set up local images for Kim’s game

Install [ComfyUI](https://www.comfy.org/) and an SDXL checkpoint that works with its standard `CheckpointLoaderSimple` node. Place that checkpoint in ComfyUI’s `models/checkpoints` directory and start ComfyUI. Set the exact installed filename in Recall’s `.env`, for example:

```dotenv
RECALL_COMFY_URL=http://127.0.0.1:8188
RECALL_IMAGE_CHECKPOINT=sd_xl_base_1.0.safetensors
```

Restart Recall. In **Practice → Local AI**, choose **8, 12, or 16 objects** and select **Generate an image pack**. Generation runs one image at a time in the background. Review the completed pack and exclude unclear pictures before selecting it in Kim’s game. Generation and picture loading happen before the timed observation round.

This integration uses a fixed local SDXL workflow: 768×768 images, 20 steps, CFG 6, and an Euler sampler. It does not accept arbitrary custom workflows or use ComfyUI cloud/partner nodes. Each image depicts one canonical object on a plain background; the original object names and aliases remain the answer key. Images should be checked because a generator can draw an ambiguous object despite the intended prompt.

Completed packs, their seeds, and generation prompts are stored in `data/kim-packs`. This directory is excluded from Git. Set `RECALL_DATA_DIR` to keep them elsewhere. The app only publishes a complete pack and removes its temporary files when generation fails. Existing packs remain usable when ComfyUI is stopped.

The default per-image generation limit is five minutes. Advanced optional controls are `RECALL_IMAGE_TIMEOUT_MS`, `RECALL_IMAGE_REQUEST_TIMEOUT_MS`, and `RECALL_IMAGE_POLL_MS`; defaults are shown in `.env.example`. Stopping Recall aborts its own polling and downloads. A prompt already submitted to ComfyUI may still finish there; Recall never interrupts unrelated ComfyUI work or clears its queue.

## What the app does

### Today

A daily practice flow connects the three activities. The dashboard shows actual practice days, session history, and cards due. A day with no due cards can complete with the two other activities.

### Kim’s game

- Fresh trays of unique objects, with selectable object count and viewing duration.
- A real timer hides the objects before free recall. Leaving the tab does not grant extra viewing time.
- Type object names separated by commas, semicolons or new lines.
- Exact matching accepts common aliases and counts duplicate answers only once.
- Results show correct, missed and unmatched answers separately, with the number of objects and actual viewing duration recorded.
- Choose the original object tiles or a completed local image pack. All selected images load before the timer starts, and the session records which pack and objects were shown.

### Leitner reviews and My cards

- Start with six sample cards, or create and edit your own questions and answers.
- Try the answer from memory before revealing it, then select **Remembered** or **Forgot / partly**.
- With local AI configured, type an answer and request an assessment. The saved review retains the AI feedback and the final grade you accepted or selected.
- Remembered cards advance one box, up to box 5. Forgotten cards return to box 1.
- Review intervals use the **new** box: 1, 3, 7, 14 or 30 local calendar days. For example, a successful box-1 review moves to box 2 and returns in three days; a missed card returns tomorrow.
- Each grade saves immediately, including when you leave a review before completing its queue.
- Editing a card’s content resets it to box 1 for a fresh review while retaining past practice history.

### The blurt method

- Read a sample passage or paste your own.
- Hide the source and reconstruct it in your own words.
- Compare your response with the source and self-check the key points.
- Optionally ask the local model to assess each source-grounded point and save that feedback with the session.
- Save the source, response and a gap to revisit. Turn that gap into an editable card.
- Reopen saved sessions from Progress, reuse past passages, or start another recall attempt.

### Progress

Results remain separate by activity. Object matching describes immediate recall at the recorded difficulty. Card and blurt histories distinguish self-checks from local AI assessments, and card scheduling follows the final accepted grade. The app does not calculate a general memory score or claim to measure next-day retention.

## Data and privacy

Cards, passages, written answers, and practice history are saved in the browser’s local storage. If you request an AI assessment, the selected source/reference and answer pass through the Node server to the configured local model. Recall does not persist assessment prompt bodies in server logs or a server-side practice database. A model server’s own logging is controlled by that server. Generated image files, prompts, and seeds are stored on the Recall server for reuse. There are no accounts or synchronization endpoints.

- Data is specific to the browser and site address. Another browser, device, port or hostname has a separate collection.
- The earlier hosted preview and this Node app therefore have separate saved data. This repository contains no personal practice records.
- Use **About → Export my data** to download a JSON copy. Automatic import or migration is not implemented.
- Clearing browser data can remove the saved collection.
- Invalid saved data is preserved, and writes pause rather than silently replacing it with defaults. Save failures are shown in the app.
- A JSON export includes browser-held practice data, including saved AI assessments. Server-side image files are separate; keep the `data/kim-packs` directory if you want to back up those packs.
- Image packs can be available to browsers using the same Recall server, but each browser keeps its own practice history and image-exclusion choices.

The app uses system fonts and local assets. Research links in About open external pages only when selected.

## Tests

```sh
npm run check
npm test
```

The test suite includes:

- Learning and storage tests: aliases, duplicates and extras; Leitner scheduling; distinct progress measures; corrupt-data protection; saved assessment evidence; and Auckland midnight/daylight-saving behavior.
- HTTP and startup integration tests: the actual page and assets; GET/HEAD handling; health responses; caching; allowed methods; malformed and unsafe paths; the public-file boundary; configuration; startup from another directory; and graceful shutdown.
- Local text-provider fixtures: Ollama and compatible-server requests, independent rubrics, structured output and evidence validation, missing configuration, and failure handling.
- Local image-provider fixtures: sequential generation, completed-pack persistence, bounded requests, invalid outputs, shutdown, and filesystem boundaries.

Tests use Node’s built-in test runner and start isolated servers on automatically assigned local ports. `npm ci --ignore-scripts` is also supported for workflows that expect a lockfile, although there are no package dependencies.

### Evaluate an actual installed model

After configuring and starting the local text model, run:

```sh
npm run eval:ai
```

This opt-in check calls the real configured model on ten small cases and reports expected/actual verdicts plus latency. It covers paraphrases, reversed relationships, incorrect numbers, omissions, irrelevant fluent answers, and answer-contained instructions. A mismatch or request error gives a nonzero exit. The cases and expected labels are reviewable in `tests/fixtures/ai-evaluation.json`.

Provider fixtures verify the integration, not an actual model’s grading quality. This small real-model check is a starting sanity check, not an independently validated general grading benchmark. Inference speed, grading quality, and generated-image clarity on the user’s machine remain unverified until they are exercised there.

## Server behavior

- `GET /` serves the application.
- `GET /healthz` returns `{"ok":true,"app":"recall"}` for health checks.
- Static routes are explicitly limited to the application assets. The server does not expose arbitrary files from the checkout.
- Static assets support conditional requests; headers allow the browser to revalidate changed content.
- SIGINT and SIGTERM stop the server gracefully.
- Optional AI routes forward selected assessment inputs and coordinate locally generated image packs. Provider URLs and credentials come from server configuration, not browser requests.

This build is intended for a trusted computer or local network. The AI endpoints have no user authentication and can consume the computer’s model resources. Add authentication and access controls before exposing the service publicly. A deployment can use `npm start`, `HOST=0.0.0.0`, the hosting service’s port, and an HTTPS reverse proxy, but the local model services must be reachable from that Node host. No database is required for the current browser-local storage model.

## Project layout

| Path | Purpose |
| --- | --- |
| `server.mjs` | Node HTTP server, configuration and lifecycle |
| `ai/http.mjs` | Local-AI HTTP routes and request boundaries |
| `ai/text.mjs` | Local text-model assessment and rubric validation |
| `ai/images.mjs` | Local ComfyUI workflow, jobs, and completed image packs |
| `public/index.html` | Application shell |
| `public/styles.css` | Responsive desktop and phone layout |
| `public/app.js` | Screens and interaction flow |
| `public/engine.js` | Recall matching, scheduling, progress and persistence |
| `public/icon.svg` | App mark |
| `tests/engine.test.mjs` | Learning and storage tests |
| `tests/server.test.mjs` | HTTP and CLI integration tests |
| `tests/text-ai.test.mjs` | Local text-provider integration fixtures |
| `tests/images-ai.test.mjs` | Local ComfyUI integration fixtures |
| `scripts/evaluate-ai.mjs` | Opt-in checks against an actual local text model |
| `data/kim-packs/` | Generated image cache, excluded from Git |

## References

- [Node.js HTTP API](https://nodejs.org/api/http.html)
- [Node.js command-line options](https://nodejs.org/api/cli.html)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- [Qwen3 32B model entry](https://ollama.com/library/qwen3:32b)
- [LM Studio structured output](https://lmstudio.ai/docs/developer/openai-compat/structured-output)
- [ComfyUI local server routes](https://docs.comfy.org/development/comfyui-server/comms_routes)
- [Kim’s game](https://www.scouts.org.uk/activities/play-kims-game/)
- [Retrieval practice and later retention](https://doi.org/10.1111/j.1467-9280.2006.01693.x)
- [Spacing practice over time](https://doi.org/10.1111/j.1467-9280.2008.02209.x)

The sample content, daily routine and review intervals are practical product choices, not a clinical memory assessment.
