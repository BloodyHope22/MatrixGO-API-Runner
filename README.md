# MatrixGO API Runner

MatrixGO API Runner combines a Python localhost bridge with a Chrome Manifest V3 extension for AI-assisted structured QA. The extension reads a configured task form; the bridge validates a request, sends it to the configured OpenAI API model, and returns a structured proposal. The repository intentionally contains no client records, benchmark data, private guidelines, reference documents, or custom QA prompt.

## Why it exists

The project was developed to reduce repetitive transfer between a structured QA form and AI review, while keeping task limits, response validation, audit records, and a human-review gate in the workflow. It is a local engineering prototype, not a claim of validated accuracy or production readiness.

## Architecture

```text
Chrome extension
  ├─ reads mapped task fields and controls
  ├─ validates task identity and form state
  └─ sends JSON + local pairing code
          │ HTTP on 127.0.0.1:8765
          ▼
Python bridge
  ├─ loads user-supplied prompt, PDFs, workbooks, optional synthetic examples
  ├─ checks local budget and reference fingerprints
  ├─ sends two independent structured API requests
  ├─ validates both responses and compares their effective answers
  └─ writes local-only audit and spending records
          │ HTTPS
          ▼
Configured OpenAI API endpoint
```

The bridge accepts requests only on loopback, checks the `Host` and browser origin, and requires a random pairing code. The extension uses that pairing code to authenticate to the bridge; the OpenAI API key is entered in the bridge terminal or read from `OPENAI_API_KEY`. It is not sent to or stored by the extension.

## What it does

- Pairs the extension with the local bridge and the task tab.
- Loads six user-provided PDF references and searches three user-provided Excel workbooks locally.
- Sends the user-provided prompt, the task fields, selected workbook evidence, and all six PDF references in each of two independent API requests.
- Validates the response schema and task identity, performs conservative numeric checks, and compares effective answers.
- Pauses before submission for flagged, invalid, or materially disagreeing API responses. A clean unflagged result may be submitted only after the user starts an auto-submit run.
- Tracks estimated local spending, reservations for incomplete requests, task counts, delays, and local audit logs.

These checks catch some malformed output and disagreements; they do not prove a correct answer. Agreement between two model requests is not ground truth.

## Requirements

- Windows, macOS, or Linux with Python 3.10 or later (bridge uses the Python standard library).
- Chrome 120+ or a compatible Chromium browser.
- An OpenAI API project and access to the model configured in `server.py` (`gpt-6-luna` in this source snapshot). Confirm the model identifier and your account access before use.
- Your own authorized reference materials and a prompt compatible with the JSON response schema below.

## Local materials required

The following inputs are deliberately excluded and must be supplied locally by the user. Do not commit them:

```text
guidelines/
  reference-01.pdf
  reference-02.pdf
  reference-03.pdf
  reference-04.pdf
  reference-05.pdf
  reference-06.pdf
  workbook-01.xlsx
  workbook-02.xlsx
  workbook-03.xlsx
qa_prompt.txt
```

The PDFs must be valid PDF files. The workbooks must be `.xlsx` files with conventional worksheet and cell data; images, drawing objects, and comments are not interpreted. The prompt must instruct the model to return exactly one JSON object with the fields `token`, `id`, `valid`, `modify`, `norm`, `review`, `translation`, `normalized`, and `reason`, using booleans for the four flags and strings for the remaining values. No project-specific prompt or reference content is included here.

An optional local `teaching_examples.json` may contain only examples you are authorized to use; for this portfolio setup, use synthetic examples only. The bridge runs without that optional file and then retrieves no teaching examples. The expected record/example shape is defined by `teaching.py`; never add private task data to the public repository.

## Installation and configuration

1. Clone or extract the project to a stable local directory.
2. Add your own authorized files in the local layout above. Keep them outside version control; `.gitignore` excludes these paths.
3. Run `python server.py --check` (Windows: `CHECK_FILES.bat`). This validates that local references can be loaded and makes no API request.
4. Start the bridge with `python server.py` (Windows: `START_MATRIXGO.bat`). Confirm that you are authorized to send the task text and reference materials to the external API. The bridge reads `OPENAI_API_KEY` if set, otherwise it prompts for the key without echoing it.
5. Copy the **local pairing code**, not the API key, from the bridge terminal.
6. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `extension/`.
7. In the extension, choose **OpenAI API (Luna)**, enter the local pairing code, connect, then pair the authorized task tab.
8. Run **Test one without submitting** and inspect the task form and downloaded API log. Only then decide whether to start auto-submit.

The bridge terminal must remain open. To run the synthetic local tests without API calls, use:

```sh
python self_test.py
python test_teaching.py
```

`offline_test.py` is optional and can send prior log records to the API. It can incur charges and never submits the task form; do not run it on private records without authorization.

## API integration and response handling

The bridge builds two requests for each task. Each request receives the full set of six supplied PDFs, selected workbook evidence, the local prompt, and the current task data; the independent request does not receive the primary response. The bridge checks response status, JSON keys and types, task ID and token, required field relationships, and selected numeric consistency. It then compares the two effective answers and adds mandatory review metadata when they disagree or either requests review.

The extension independently checks the returned architecture marker, two-stage audit, response identity, task identity, and current form values. It fills and verifies the form before considering a submit action. API errors and incomplete or uncertain requests stop the API run rather than triggering an automatic paid retry. If billing for a lost response is unknown, the bridge reserves its estimate and blocks new requests until manually reconciled against the provider dashboard.

The local `$5` monthly cutoff is an estimate enforced by this bridge, not a provider-side spending cap. It cannot account for other clients, provider-side delays, price changes, or charges that have not yet appeared.

## Local security and privacy

- The HTTP service binds to `127.0.0.1:8765`; do not proxy, port-forward, or expose it publicly.
- A random pairing code protects local endpoints. The extension stores that code in its local browser profile. It is not the OpenAI API key.
- The API key is held by the Python process or read from its environment. Do not put it in source, a configuration file, browser storage, or logs.
- Task text, the supplied prompt, selected workbook material, and PDFs are sent to the configured API provider. `store: false` is requested, but it is not a guarantee of zero retention. Check your provider, client, and organizational policies first.
- SQLite audit data, JSONL logs, cached provider file IDs, downloaded diagnostics, and browser logs may contain task text, answers, reference matches, or identifiers. They are local sensitive data; keep them out of source control and protect or delete them according to your retention requirements.
- The code does not bypass provider warnings, rate limits, or task-platform controls. Human review and authorization remain necessary.

## Known limitations and testing status

- The archive supplied no prompt, PDFs, workbooks, or approved data. They are not present in this repository; `server.py --check` and live bridge startup are blocked until you provide them.
- The included tests use synthetic inputs and do not make network or API calls. They do not test real reference loading, model behavior, billing, browser integration, or task-platform behavior.
- No live API or Chrome/Matrix GO end-to-end test was performed for this preparation. The configured model and external API behavior require confirmation in the user's environment.
- Workbook matching is heuristic. Embedded images, comments, and drawing objects are not read; selected matches may be irrelevant or incorrect.
- Numeric and schema validation is intentionally incomplete and cannot establish semantic correctness. The local budget value is approximate.
- The extension retains legacy paired-chat code, but that mode is not the focus of this repository and was not live-tested here.
- No screenshots were present in the archive.

No license file was supplied. Without an explicit license, public visibility does not grant permission to reuse or redistribute the code.
