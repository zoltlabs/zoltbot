# Contributing

Thanks for helping. Bug reports, fixes and support for more agents are all welcome. For a large change, open an issue first so we can agree on the approach.

## Setup and checks

Follow the [quick start](README.md#quick-start), then run these before opening a pull request:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

There is no hosted CI, so run the checks yourself.

## Guidelines

- Keep each module under about 800 lines, and keep each change focused.
- Add or update tests with every behavior change. Tests use fake agents and synthetic data, never real credentials or personal data.
- Don’t commit secrets or tokens.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
