# Tadzuna

Company website for Tadzuna ([tadzuna.com](https://tadzuna.com)), an enterprise custom-AI company: we design AI around a client's data and ship it to production on infrastructure the client owns. The site is trilingual and Japan-first.

## Site

| Route | What it is |
|-------|------------|
| `/{locale}` | Company front page: animated hero (a rider reining in a particle horse), what we believe, three principles, contact CTA |
| `/{locale}/estimate` | "Local LLM" tool: how much VRAM a model needs (free traffic / SEO) |
| `/{locale}/compatibility` | Can a given model run on a given NVIDIA GPU? Linked from the estimate page |
| `/{locale}/contact` | Inquiry form → `POST /inquiries` on the API (no payment processing) |

Locales: Japanese `ja` (default), English `en`, Chinese `zh`. All UI copy lives in `apps/web/messages/{ja,en,zh}.json`; keep the three files' keys in sync.

## Tech stack

- **Monorepo**: pnpm workspaces
- **Frontend (`apps/web`)**: Next.js 16 (App Router, Server Components), next-intl, TypeScript, Tailwind CSS v4, three.js (homepage hero)
- **Backend (`apps/api`)**: Hono (Node), Drizzle ORM, Postgres, tsx runtime, Resend for inquiry emails
- **Shared (`packages/shared`)**: VRAM estimation engine, types, model and GPU data — consumed by both apps
- **Tests**: Vitest

## Data sources

- **Model catalog** (`packages/shared/src/data/models.ts`): an Ollama-style subset (Llama 3.1/3.2, Qwen 2.5, Gemma 2, DeepSeek V3/R1, Mistral, Mixtral, Phi 3). Architecture parameters come from published model configs.
- **GPU profiles** (`packages/shared/src/data/gpus.ts`): common NVIDIA consumer (RTX 30/40/50), professional, and datacenter cards.
- **Intelligence scores**: approximate, from external leaderboard data (Artificial Analysis style).
- **VRAM estimation logic**: derived from [deep-research-report.md](./deep-research-report.md).
- **Hero model** (`apps/web/public/models/horse-rider.glb`): Quaternius' Horse and Man (CC0), rigged and animated in Blender by [`apps/web/scripts/hero-rig`](./apps/web/scripts/hero-rig/README.md).

The web app bundles this data at build time; it makes no external calls at runtime except the contact form's `POST /inquiries`.

## Estimation assumptions

See [ASSUMPTIONS.md](./ASSUMPTIONS.md) for details. Summary:

- 4-bit weight-only quantization (effective 4.1875 bits per weight)
- 8K context window
- Single user (batch size 1)
- FP16 KV cache
- 1.5 GiB fixed runtime overhead + 10% headroom

## Limitations

- NVIDIA discrete GPUs only (no Apple Silicon, AMD, or CPU-only estimation), single GPU only
- No inference speed / latency / throughput estimation
- No advanced mode (custom quantization, context, concurrency)
- Seed data is a practical subset, not exhaustive
- MoE models (DeepSeek V3, Mixtral) use total parameter count for weight memory, which is correct for a single GPU but doesn't account for expert parallelism
- Intelligence scores are approximate external benchmarks, not verified

## Running locally

Requires Node 20+ and pnpm 10+.

```bash
pnpm install
pnpm dev:web   # http://localhost:3000
pnpm dev:api   # http://localhost:4000
```

Environment:

- `apps/web/.env.local`: `NEXT_PUBLIC_API_URL=http://localhost:4000` — needed only for the contact form.
- `apps/api/.env`: see `apps/api/.env.example`.
  - `RESEND_API_KEY` is required for inquiries to be delivered; without it `POST /inquiries` returns 502.
  - `DATABASE_URL` is optional. Without it, inquiries are emailed but not stored, and `/models` and `/gpus` serve the bundled data.
  - `CORS_ORIGIN` lists the allowed web origins (comma-separated). Any `https://*.vercel.app` origin is also allowed, for preview deployments.

## Tests and build

```bash
pnpm test           # all packages
pnpm build          # all packages
pnpm build:web      # Next.js production build
pnpm build:api      # typecheck the API
```

## Database (backend)

```bash
pnpm --filter @tadzuna/api db:generate   # create migration from schema
pnpm --filter @tadzuna/api db:migrate    # apply migrations
pnpm --filter @tadzuna/api db:seed       # seed model/GPU tables from bundled data
pnpm --filter @tadzuna/api job:refresh   # run the data refresh job
```

## Project structure

```
apps/
  web/                    # Next.js frontend
    messages/             # ja / en / zh UI copy
    public/models/        # Hero horse + rider (glTF)
    scripts/hero-rig/     # Blender script that builds the hero model
    src/app/[locale]/     # Pages: /, /estimate, /compatibility, /contact
    src/components/       # UI components + client islands
    src/components/hero/  # Homepage hero: three.js particle scene
    src/i18n/             # next-intl routing and request config
    src/lib/utils.ts      # Formatters
  api/                    # Hono backend
    src/index.ts          # HTTP entrypoint (CORS, routes)
    src/routes/           # /health, /models, /gpus, /inquiries
    src/lib/email.ts      # Inquiry notification via Resend
    src/db/               # Drizzle schema, client, queries, seed
    src/jobs/             # refresh-data.ts cron job
    drizzle/              # SQL migrations
packages/
  shared/                 # @tadzuna/shared
    src/types.ts          # Domain types
    src/estimation/       # VRAM engine + constants
    src/data/             # Bundled model and GPU data
    src/lookups.ts        # Lookups by id
```

## Deployment

- Frontend → Vercel (`apps/web`); set `NEXT_PUBLIC_API_URL` to the Railway API URL
- Backend → Railway (`apps/api`); attach Postgres, run `db:migrate` + `db:seed` on first deploy, schedule `job:refresh` via Railway cron
- DNS → Cloudflare (DNS-only records, no proxy): `tadzuna.com` → Vercel, `api.tadzuna.com` → Railway
