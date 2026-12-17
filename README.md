# MindLink

> The learning application built on Episteme: guided questions, customizable learning workflows, and understanding shared within a course.

MindLink runs as one Episteme service composed with the Learn scene and MindLink's own tools and routes. It never
opens a graph itself: the service owns the graph (Episteme ADR 0010), agents reach it over MCP, and the workbench
front end over REST. What MindLink is to become, and the issues that build it, are in the
[MindLink product spec](https://github.com/SAIR-club/Episteme/blob/main/docs/planning/mindlink-spec.md).

## Setup & Quick Start

One command sets everything up and opens the page (Windows, macOS and Linux; needs Node.js 22+ and Git):

```bash
pnpm start                        # or: node scripts/start.mjs
```

It checks Node.js and pnpm (and says how to get pnpm with `corepack enable` if it is missing), puts Episteme in
`../Episteme` at the pinned commit, installs, builds, starts the workbench and opens http://127.0.0.1:4322 in the
default browser. Steps with nothing to do are skipped, so later starts take about a second: Episteme is left alone
while it is at `episteme.ref`, dependencies are installed only when `pnpm-lock.yaml` changed, and the service and the
web page are each rebuilt only when a hash of their source and config (with the lockfile and `episteme.ref`) differs
from the last build. `pnpm start --rebuild` does every step again regardless. `--no-open` skips the browser; other
options go to the workbench, e.g. `pnpm start --port 4323`.

The same, step by step:

MindLink builds against the Episteme commit named in `episteme.ref`, checked out beside this repository as
`../Episteme`. `scripts/setup-episteme.mjs` puts it there and builds it.

```bash
node scripts/setup-episteme.mjs   # Episteme at the pinned commit, in ../Episteme
pnpm install
pnpm build
pnpm check                        # typecheck + lint + format + tests
pnpm workbench                    # MindLink workbench (MCP, REST and web UI), http://127.0.0.1:4322
pnpm mindlink                     # alias for pnpm workbench
```

`pnpm workbench` starts the workbench service with the web UI, MCP endpoint (`/mcp`), and REST API. For a course, run one shared service:

```bash
node apps/workbench/dist/serve.js --shared --users users.json --public-origin https://mindlink.example.edu
```

People and their tokens can be added with `pnpm workbench add-person <名字> --users <文件>` (or Episteme's service CLI).
Deploying behind HTTPS is described in Episteme's `docs/deployment.md`.

Moving to a newer Episteme is a pull request that changes `episteme.ref` (ADR 0013, step M1). An Episteme
change lands in Episteme first; MindLink then bumps the ref and uses it.

## Structure

```text
mindlink/
├── apps/workbench/        The service (src/), composition root (profile.ts), CLI entry (serve.ts), and web UI (web/)
├── packages/
│   ├── platform/          Platform adapter over Episteme: ports, scene, launch; testing/ fakes
│   ├── skills/            The skill format's pure core: types, parser, registry, checks
│   ├── domain-learn/      The Learn vocabulary: node and edge types, state dimensions, guards, presentations
│   └── ui/                Shared UI tokens and primitives
├── skills/                The built-in skills, one folder and one SKILL.md per skill
├── architecture.json      The layer table
└── tests/                 Integration tests, and the architecture test that checks the layer table
```

Layers, from the bottom: L0 the platform, L1 base features (skills, learning projects), L2 features
(the skills runner), L3 the workbench service & assembly (`apps/workbench/src/profile.ts`), L4 the web front end (`apps/workbench/web`). A module imports only lower
layers, only through their public entry; a feature's MCP tools and REST routes are wired only in `apps/workbench/src/profile.ts`. Every
new module is added to `architecture.json` in the pull request that creates it, and `tests/architecture.test.ts`
fails until it is.

## License

Apache License 2.0. See [LICENSE](LICENSE).
