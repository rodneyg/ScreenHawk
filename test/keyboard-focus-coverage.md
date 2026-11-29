# Keyboard and narrow viewport coverage

This coverage was added to `test/e2e.mjs` in commit `ccf3c6f` and is present on `main`.

The mock end-to-end run checks:

- keyboard focus entering area selection, Escape closing it, and focus returning to the initiating page control;
- keyboard-only area selection, including rejection of a 1 by 1 selection;
- keyboard submission and focus order through the question, Cancel, Ask, and answer Close controls;
- 320 by 420 viewport bounds for the prompt and missing-key error controls, Settings, and popup;
- touch drag, tiny touch selection, and touch cancellation without an API request.

`test/e2e.mjs` also saves screenshots for the keyboard selection, prompt, and error focus states when run successfully.
