**Did the test actually run?** A failed `cd ui && npm test` can mean the shell never reached the test. [Try the interactive example](https://loopnotch.github.io/?lang=en#checks) or [download the offline HTML](https://github.com/LoopNotch/loopnotch/releases/download/v0.6.0/LoopNotch.html).

### What changed

- Possible checks inside supported compound commands now appear separately, with links to the original records. An overall shell result is not proof of an individual test outcome.
- Claude Code import diagnostics flag Bash calls whose only matching replies were recorded in another working directory. LoopNotch keeps the previous success visible and marks the later request as unconfirmed.
- The ZIP includes a synthetic exercise. Import `examples/05-agent-checks.jsonl` alone, then look for the unmatched reply and the possible check. Files 01–04 still work as a separate exercise.

### Files and limits

Open the standalone HTML in a desktop browser, or extract the ZIP for the guide, examples and engine tests. Verify downloads against `SHA256SUMS.txt`. Analysis runs locally, including offline. LoopNotch does not execute commands, inspect the working tree or interpret arbitrary shell scripts. Check edited handoffs before sharing and keep private logs out of public issues.

[Guide](https://loopnotch.github.io/guide.html) · [Study and controls](https://loopnotch.github.io/research/agent-checks/) · [MPL 2.0](https://github.com/LoopNotch/loopnotch/blob/v0.6.0/LICENSE) · [Feedback](https://github.com/LoopNotch/loopnotch/issues/new?template=feedback.yml)
