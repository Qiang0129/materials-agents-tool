# Materials Data Multi-Agent Upload Assistant (`materials-agents-tool`)

[简体中文](./README.md) | **English**

A pure **Chrome / Edge Manifest V3** multi-agent browser extension built for the **Materials Database System** (current version **`v1.7.7`**). Requires no Python, Node.js, or local backend daemon—just download the **~1.04 MB** offline package and load it directly in your browser.

![Multi-Agent Collaborative Assistant Workflow for Materials Data](./docs/images/workflow.png)

---

## Core Architecture: LangGraph Supervisor + 6 Specialized ReAct Sub-Agents

Orchestrated by a `@langchain/langgraph/web` `Supervisor` state graph, every high-impact write operation (template/dataset creation, batch upload, disable/delete) is protected by a **Human-in-the-Loop confirmation gate**:

| # | Specialized Sub-Agent | Core Responsibilities |
| :-: | :--- | :--- |
| 1 | **File Parsing & Validation Agent** (`file_agent`) | Zero-extraction `File.slice()` inspection of large ZIP central directories (174 MB – 20 GB in seconds), **lossless 19-digit Java Long ID extraction**, image/attachment cross-reference verification, and blocking vs. warning issue triage |
| 2 | **Dataset & Template Matching Agent** (`match_agent`) | Hybrid matching combining exact ID/filename lookup with semantic recommendation; prioritizes datasets writable by the active account and explains permission gaps via public catalog diagnostics |
| 3 | **Template & Dataset Design Agent** (`template_design_agent`) | **Dual-mode authoring & live canvas control**: generates schema-valid template/fragment drafts from natural language (reusing existing fragments), performs human-like native SortableJS drag-and-drop editing across all 10 widget types & multi-level nesting (containers, tables, arrays, generators) with post-drop order self-correction, and automates dataset creation dialogs (scientific/product classification trees & tags) |
| 4 | **Data Transform & Online Form Agent** (`transform_agent`) | Downloads official `.xlsx`/`.json` templates and packages bulk template ZIPs, runs deterministic `apiType 1–10` schema validation, converts Excel/CSV/JSON drafts, and syncs structured records with native online form draft storage |
| 5 | **Page Workflow & Upload Diagnosis Agent** (`workflow_agent`) | Drives SPA navigation and in-page form guidance, executes the **official 5 MiB adaptive chunk-upload engine** (serial chunk-1 registration, 1–5 dynamic concurrency, 300–900 s adaptive timeouts, resume on disconnect, 5-stage progress stepper), and diagnoses server-side parse failures |
| 6 | **Personal Asset Governance Agent** (`asset_admin_agent`) | Inspects personal templates (including private ones), fragments, datasets, and review logs strictly within the logged-in account's permissions, performing favoriting, enable/disable, and cleanup only after explicit confirmation |

### Interface & Experience Highlights
- **Floating / Split-Screen Dual Modes**: Style-isolated Shadow DOM workspace with draggable split width and one-click **Light / Dark** theme switching.
- **Interactive Human-in-the-Loop Clarification Dock**: Automatically intercepts ambiguous instructions or platform nesting constraints (e.g., disallowing containers inside table columns) and presents structured multi-choice alternatives for one-click approval.
- **Smooth Streaming & Collapsible Reasoning Trace**: 3-tier streaming cadence (`Gentle / Standard / Instant`), collapsible thinking/tool collaboration logs, one-click response copy (excluding thinking blocks), and regenerate controls.
- **OpenAI-Compatible Multi-Model Settings**: Fetches models automatically, binds per-provider `reasoning_effort` levels, and supports **sanitized config export/import** (automatically stripping all API keys for safe team sharing).
- **Account-Isolated Persistent Chat History**: Stored locally in `chrome.storage.local` with keyword search, date grouping, and automatic restore across reloads.

---

## 2-Minute Installation & Lossless Upgrade (Chrome / Edge)

### 1. Download & Load Extension
1. Open the **[Releases page](https://github.com/Qiang0129/materials-agents-tool/releases)** and download the latest offline archive `materials-agents-tool-v1.7.7.zip` (~**1.04 MB**).
2. Extract the archive to obtain the `materials-agents-extension` folder and `安装与升级说明.txt`. Place `materials-agents-extension` in a permanent local directory (e.g., `D:\materials-agents-extension`) and **do not delete or move it after installation**.
3. Open **`chrome://extensions/`** (or **`edge://extensions/`** in Edge) and enable **Developer mode**.
4. Click **Load unpacked** and select the **`materials-agents-extension`** folder containing `manifest.json`.

### 2. Configure an LLM Provider
1. Sign in to the target Materials Database System page.
2. Open the assistant from the bottom-right launcher or browser toolbar icon, and toggle split-screen mode from the header if desired.
3. Click the header **Settings (`⚙`)** icon:
   - **Manual Setup**: Click **Add Provider**, enter your OpenAI-compatible `Base URL` and personal `API Key`, fetch and select models, choose a default reasoning effort, and save.
   - **Team Quick Import**: Click **Import Sanitized Config** to load a teammate's `.sanitized.json`, then fill in only your own `API Key`.

### 3. Lossless Future Upgrades (Keeps Settings & History)
1. Download the newer Release ZIP and **overwrite** the existing `materials-agents-extension` folder at the same directory path.
2. Click **Reload (`↻`)** on the extension card in `chrome://extensions/` (or `edge://extensions/`).
3. Keeping the folder path unchanged preserves the Chrome extension ID, retaining **100% of your API keys, model settings, and conversation history**.

---

## External Prompt Hot-Reload (No Rebuild Required)

All system and user prompts live as standalone Markdown files under `prompts/` (copied directly to `dist/prompts/` during build without bundling into `background.js`). Edit any `.md` file under `dist/prompts/` and click **Reload** in `chrome://extensions/` to apply changes immediately.

---

## Security & Privacy Boundaries

- **Credential Isolation**: Platform session cookies and user LLM API keys stay strictly inside trusted extension contexts (Service Worker & `TRUSTED_CONTEXTS`)—never injected into host web pages, never written to sanitized exports, and never sent to LLM providers.
- **Minimal Redacted Sampling**: Tabular conversion sends at most a lightweight 3-row preview with ID numbers and phone numbers redacted; full-row mapping and `apiType 1–10` validation run deterministically on the local device.
- **Zero `innerHTML` Injection**: Markdown rendering and action cards are built with safe DOM APIs, with zero native browser `alert` / `confirm` / `prompt` dialogs.
- **Explicit User Confirmation**: All mutating API calls (create, update submit, batch upload, disable, delete) require explicit user approval and operate strictly within the active account's legitimate permissions.

---

## Developer Commands

Requires Node.js `>= 20`:

```bash
npm install
npm run typecheck   # Strict TypeScript type checking
npm run build       # Build self-contained dist/ bundle (including prompts/ and icons/)
npm run package     # Build and package offline ZIP to release/materials-agents-tool-v<version>.zip
```
