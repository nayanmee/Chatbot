# Sarvam Code · Design checklist

[Requirements](requirements.md) · [Trade-offs](tradeoffs.md) · Implementation plan · Java MVC backend · Python MCP · SQLite

## High-level design

- [x] 01. [Backend-owned execution and chat history](architecture.md)
- [x] 02. [Support SLA demo and e-commerce upload](HLD.md)
- [x] 03. Save question meaning. Rerun on current data with current source-chat preferences.
- [x] 04. Native SQLite uploads and live structural discovery through MCP.
- [x] 05. Java ADK → Python MCP over Streamable HTTP. Verify contracts and isolation during implementation.
- [x] 06. ADK agent, clarification, memory, execution limits and Markdown answers.
- [x] 07. Retry rules, concurrency and interruption of all unfinished runs on restart.
- [x] 08. Browser and CLI share REST, SSE and full state recovery.
- [x] 09. [HLD review](HLD.md) · independent saved runs and one active interactive turn per chat.

## Implementation order

- [x] Agree [basic evaluation scope](EVALUATION.md). Test results are tracked separately.
- [x] 1. Reproducible support fixture, batch command and offline rule test.
- [x] 2. Java ADK → Sarvam → Python MCP → SQLite → answer. Verify tool IDs and the real model early.
- [x] 3. Persist runs, enforce retry identity and model limit. Run duplicate and five-request tests.
- [x] 4a. Persistent chat context, saved meanings, interactive CLI, SSE history and clarification.
- [x] 4b. React chat, dataset registration and uploads, browser integration.
- [x] 4c. Run [evaluation journeys](EVAL-PLAN.md) and record [baseline issues](EVALUATION.md).
- [x] Fix navigation, saved context and Compose startup. Check answer regressions on focused prompts.
- [ ] Repeat the full live suite after final answer checks before release.
- [ ] 5. Verify restarts, fresh-clone Compose startup, live smoke test and demo.

Refine the [domain model](LLD.md) and interfaces within each slice. Keep support-specific rules in fixtures and tests.

## Submission

- [ ] README and commands, 2–3 minute demo, one-page decisions, sanitized transcript exports.
