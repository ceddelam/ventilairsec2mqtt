# Contributing

Thanks for helping! Changes go through pull requests against `main`; direct pushes to `main` are
not allowed.

## Pull requests

1. Fork the repository and create a branch.
2. Make your change, with tests (`test/`), and keep it focused.
3. Run `npm ci` then `npm run check` (types, lint, unit tests). If you touch packaging, also
   `npm run test:app` and `npm run test:standalone` (Docker).
4. Add a line to `CHANGELOG.md` under `[Unreleased]` for user-visible changes.
5. Open the pull request. The **CI** check must pass before merging.

Code, comments, documentation and Home Assistant texts are in English.

## Protocol knowledge

What is known about the radio protocol lives in [docs/protocol.md](docs/protocol.md), each fact
with its source tag ([docs/sources.md](docs/sources.md)). A new fact (a field, a value, a
behaviour seen on your unit) goes there first, with the firmware version it was observed on.
Do not copy code from other projects; describe facts instead.

## Frames and logs

Frames shared in issues, tests or fixtures must not identify your installation: replace EnOcean
IDs, the stick's Base ID and the machine ID with fake ones (see [fixtures/README.md](fixtures/README.md)),
and recompute the CRCs.

## Licence

Contributions are accepted under the [MIT licence](LICENSE) of the project.
