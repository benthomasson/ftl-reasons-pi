# ftl-reasons-pi

A [Pi](https://github.com/earendil-works/pi) extension that gives the LLM direct access to [Truth Maintenance System](https://en.wikipedia.org/wiki/Reason_maintenance) belief networks powered by [ftl-reasons-ts](https://github.com/benthomasson/ftl-reasons-ts).

## Install

```bash
pi install ./path/to/ftl-reasons-pi
```

Or test for a single session:

```bash
pi -e ~/git/ftl-reasons-pi
```

## Tools

The extension registers these tools for the LLM:

| Tool | Description |
|------|-------------|
| `beliefs_status` | Network overview — total nodes, IN/OUT counts, nogoods |
| `beliefs_search` | Full-text and substring search across beliefs |
| `beliefs_explain` | Trace justification chains and grounding premises |
| `beliefs_add` | Add a premise or derived belief with SL justifications |
| `beliefs_retract` | Retract a belief with reason, propagate cascades |
| `beliefs_assert` | Re-assert a previously retracted belief |
| `beliefs_nogoods` | List contradictions, analyze resolution candidates |
| `beliefs_delete` | Permanently remove a belief node |

## Commands

| Command | Description |
|---------|-------------|
| `/beliefs` | Show belief network status |

## How it works

The extension looks for a `reasons.db` file in the project directory (walking up to find it). It uses [ftl-reasons-ts](https://github.com/benthomasson/ftl-reasons-ts) for all TMS operations:

- **In-memory `Network`** for truth maintenance propagation, entrenchment scoring, and nogood analysis
- **sql.js (WASM)** for persistent storage — no native dependencies, works everywhere Pi runs
- Changes are written back to `reasons.db` after every mutation

If no `reasons.db` exists, one is created automatically when the first tool is called.

## Belief model

Beliefs follow Doyle's (1979) Truth Maintenance System:

- **Premises** — directly observed facts with no justifications
- **Derived beliefs** — supported by SL (support-list) justifications with antecedents (must be IN) and an outlist (must be OUT)
- **Nogoods** — sets of beliefs that cannot all be true simultaneously
- **Propagation** — retracting or asserting a belief cascades through all dependents
- **Entrenchment** — scores beliefs by type, source, and dependency count to suggest which premise to retract when resolving contradictions

## Dependencies

- [ftl-reasons-ts](https://github.com/benthomasson/ftl-reasons-ts) — TypeScript TMS engine with sql.js storage

## License

MIT
