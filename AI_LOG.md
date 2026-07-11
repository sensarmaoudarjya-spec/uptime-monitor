# AI Collaboration Log

## AI tech stack

- **Claude** (Sonnet) in a chat/agentic coding workflow, used to generate the backend API,
  the scheduler, the React dashboard, the Dockerfiles/compose file, and this README.
- My own review pass on top: reading every generated file, running it locally, and
  adjusting anything that didn't match the assignment's constraints (mainly around
  Docker networking and native-module builds — see "course corrections" below).

I lean on infra/backend day to day, so the frontend and the "make it look like a real
dashboard, not a table" pass were almost entirely AI-driven, with me steering scope
(what fields to show, polling instead of websockets, keep it to two containers).

## The prompts that shipped it

Backend (paraphrased from the actual back-and-forth):

> "Build a Node/Express backend for an uptime monitor MVP. It needs to: register a URL
> (name + url), run a background job that pings every registered URL on an interval
> (~60s) and records status code, response time in ms, and timestamp for every check,
> expose REST endpoints to list URLs with their latest check and to fetch check history
> for one URL, and delete a URL. Use SQLite so we don't need a separate DB container.
> Keep it to one process, no queues, no cron library if `setInterval` is good enough at
> this scale."

Follow-up, once the shape was in place:

> "A single hanging URL shouldn't block checks for the others — make the ping cycle run
> checks concurrently and tolerate individual failures. Also cap how much history we
> keep per URL so the SQLite file doesn't grow forever."

Frontend:

> "Now build a React (Vite) dashboard that polls this API and shows each monitored URL
> with an up/down badge, latency, status code, and a small visual strip of its last ~20
> checks so you can see flapping at a glance. Include a form to add a URL and a way to
> remove one. This is an ops/monitoring tool, so lean into a dark, terminal/NOC-style
> visual treatment rather than a generic SaaS-marketing look — monospace for the actual
> data (timestamps, ms, status codes), a calmer display face for headings."

Docker/compose:

> "Containerize both services so `docker compose up` is the only command needed. Backend
> needs a persistent volume for its SQLite file. Frontend should build with Vite and be
> served by nginx, with nginx proxying `/api` to the backend container by service name so
> the browser only talks to one origin and I don't have to deal with CORS in prod."

## Course corrections

1. **Docker build failure from a native dependency.** The first backend Dockerfile the
   AI produced was a bare `FROM node:20-alpine` + `npm install`. `better-sqlite3` compiles
   a native addon on install, and Alpine's minimal image doesn't ship `python3`/`make`/a
   C++ toolchain, so the build failed on `node-gyp` errors during `npm install`. I told
   the AI the exact `node-gyp` error output; it correctly diagnosed the missing build
   toolchain and added `RUN apk add --no-cache python3 make g++` before `npm install` in
   the Dockerfile, which fixed it. This is a common gotcha with `alpine` + native Node
   addons that's easy to miss on a first pass.
2. **Unnecessary dependency suggestion.** In an early draft the AI imported `node-fetch`
   for the HTTP pings and added it to `package.json`, along with `AbortController` from
   the `abort-controller` polyfill package. Both are unnecessary on Node 18+, which ships
   a native, global `fetch` and `AbortController`. I flagged this (extra dependencies for
   no reason, plus a slightly different timeout-abort behavior than the polyfill), and
   had it rewritten to use the built-in globals directly — one less thing to install and
   one less thing to go out of date.
3. **Frontend polling shape.** The first pass had the dashboard re-fetch the full URL list
   *and* a full check-history call per row on every 1-second tick, which is needlessly
   chatty for an MVP at "a few dozen URLs." I asked for the interval to be relaxed to 5s
   and for the list/history fetches to be decoupled (list refresh drives the summary
   counts; each row independently refreshes its own small history strip), which is what's
   in the final `App.jsx`.
