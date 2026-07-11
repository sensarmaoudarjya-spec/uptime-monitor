# Pulse — Uptime Monitor (MVP)

A minimal full-stack uptime monitor. Register URLs, and a scheduler pings each one every
60 seconds, recording the HTTP status code, response time, and timestamp of every check.
A dashboard shows current up/down state, latency, and a small "heartbeat strip" of recent
checks for each URL.

```
uptime-monitor/
├── backend/     Express + SQLite API and ping scheduler
├── frontend/    React (Vite) dashboard, served by nginx and proxied to the backend
└── docker-compose.yml
```

## 1-line setup

```bash
docker compose up --build
```

- Dashboard: http://localhost:3000
- API directly: http://localhost:4000/api/health

Data is persisted in a Docker named volume (`monitor-data`) mounted at `/app/data` in the
backend container, so registered URLs and check history survive `docker compose down` /
`up` cycles (use `docker compose down -v` to wipe it).

## How it works

- **Backend** (`/backend`): Node.js + Express. URLs and checks are stored in SQLite
  (`better-sqlite3`, a single file on a mounted volume — no separate database container
  needed for this scale). A `setInterval` loop pings every registered URL concurrently
  every `CHECK_INTERVAL_MS` (default 60s) using the native `fetch` with an 8s timeout via
  `AbortController`. A response is considered **up** for status codes 200–399; anything
  else (4xx/5xx, timeout, DNS failure, connection refused) is recorded as **down** along
  with an error message.
- **Frontend** (`/frontend`): React dashboard that polls `GET /api/urls` every 5 seconds
  and renders each monitored URL's current status, latency, status code, and a strip of
  its last ~24 checks. Built with Vite and served as static files by nginx in production;
  nginx also reverse-proxies `/api/*` to the backend container so the browser only ever
  talks to one origin.
- **Containerization**: two services (`backend`, `frontend`) wired together with
  `docker-compose.yml` on the default compose network — the frontend's nginx config
  proxies to `http://backend:4000` by container name.

### API reference

| Method | Path                    | Description                                   |
|--------|-------------------------|------------------------------------------------|
| GET    | `/api/health`           | Liveness check                                  |
| GET    | `/api/urls`             | List monitored URLs + their latest check        |
| POST   | `/api/urls`             | Register a URL: `{ "url": "...", "name": "..." }` (name optional) |
| DELETE | `/api/urls/:id`         | Stop monitoring a URL                           |
| GET    | `/api/urls/:id/checks`  | Recent check history for a URL (`?limit=`)      |
| POST   | `/api/urls/:id/check-now` | Force an immediate check (useful for demos)   |

## Testing steps (verify up/down detection)

With the stack running (`docker compose up --build`), open http://localhost:3000 and:

1. **Register a healthy URL** — in the "Monitor URL" form, enter `https://example.com`
   and click **Monitor URL**. Within a few seconds the row should show a green **UP**
   badge, a 2xx status code, and a latency in ms. (The backend fires an immediate check
   on registration rather than waiting for the next 60s tick.)
2. **Register a broken URL** — add something unreachable, e.g.
   `https://this-domain-does-not-exist-12345.example` (or any internal port that isn't
   listening, like `http://localhost:9999`). Its row should turn red **DOWN**, with an
   error message such as a DNS failure or connection error and no status code.
3. **Watch it update live** — leave the tab open; the dashboard polls every 5 seconds,
   and the backend re-checks every 60 seconds, so the heartbeat strip will grow with
   new bars over time.
4. **Command-line check (optional)**, equivalent verification without the UI:

   ```bash
   curl -s -X POST http://localhost:4000/api/urls \
     -H "Content-Type: application/json" \
     -d '{"url": "https://example.com", "name": "Example (healthy)"}'

   curl -s -X POST http://localhost:4000/api/urls \
     -H "Content-Type: application/json" \
     -d '{"url": "http://localhost:9999", "name": "Broken (unreachable)"}'

   # wait a couple of seconds for the immediate check to land, then:
   curl -s http://localhost:4000/api/urls | jq
   ```

   You should see one entry with `"is_up": true` and a status code, and one with
   `"is_up": false` and an `error` field populated.
5. **Remove a URL** — click **Remove** on any row to stop monitoring it; its checks are
   deleted along with it (`ON DELETE CASCADE`).

## Deployment sketch (light)



<svg width="100%" viewBox="0 0 680 580" xmlns="uptime-monitor/tree/main/frontend/src/deployment-architecture (1)" role="img">
  <title>Deployment architecture sketch</title>
  <desc>A browser sends HTTPS requests into an AWS VPC. An Application Load Balancer sits in the public subnet and terminates TLS. It routes directly to two ECS Fargate services, frontend and backend, which run in the private subnet along with an RDS Postgres database that the backend connects to. Container images live in ECR, configuration lives in SSM Parameter Store, and GitHub Actions plus Terraform handle deployment.</desc>

  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M2 1L8 5L2 9" fill="none" stroke="#57606a" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    </marker>
    <style>
      .lbl-title  { font: 600 14px -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
      .lbl-sub    { font: 400 12px -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
      .lbl-zone   { font: 600 12px -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
      .lbl-legend { font: 400 12px -apple-system, "Segoe UI", Roboto, Arial, sans-serif; fill: #57606a; }
      .arrow      { stroke: #57606a; stroke-width: 1.5; fill: none; }
    </style>
  </defs>

  <rect x="0" y="0" width="680" height="580" fill="#ffffff"/>

  <rect x="260" y="20" width="160" height="56" rx="8" fill="#f6f8fa" stroke="#8b949e"/>
  <text class="lbl-title" x="340" y="40" text-anchor="middle" dominant-baseline="central" fill="#24292f">Browser</text>
  <text class="lbl-sub" x="340" y="58" text-anchor="middle" dominant-baseline="central" fill="#57606a">HTTPS request</text>

  <line x1="340" y1="76" x2="340" y2="190" class="arrow" marker-end="url(#arrow)"/>

  <rect x="50" y="100" width="580" height="402" rx="20" fill="none" stroke="#8b949e" stroke-width="1" stroke-dasharray="5 5"/>
  <text class="lbl-zone" x="70" y="126" fill="#24292f">AWS VPC</text>

  <rect x="70" y="150" width="540" height="118" rx="12" fill="#eaf3ff" stroke="#54aeff" stroke-dasharray="4 4"/>
  <text class="lbl-zone" x="90" y="172" fill="#0349b4">Public subnet</text>

  <rect x="230" y="192" width="220" height="56" rx="8" fill="#dbedff" stroke="#54aeff"/>
  <text class="lbl-title" x="340" y="212" text-anchor="middle" dominant-baseline="central" fill="#0349b4">Load balancer (ALB)</text>
  <text class="lbl-sub" x="340" y="230" text-anchor="middle" dominant-baseline="central" fill="#0349b4">TLS termination</text>

  <path d="M340,248 L340,320 L200,320 L200,330" class="arrow" marker-end="url(#arrow)"/>
  <path d="M340,248 L340,320 L480,320 L480,330" class="arrow" marker-end="url(#arrow)"/>

  <rect x="70" y="288" width="540" height="194" rx="12" fill="#eafaf1" stroke="#4ac26b" stroke-dasharray="4 4"/>
  <text class="lbl-zone" x="90" y="310" fill="#095d2e">Private subnet</text>

  <rect x="90" y="330" width="220" height="56" rx="8" fill="#d9f4e7" stroke="#4ac26b"/>
  <text class="lbl-title" x="200" y="350" text-anchor="middle" dominant-baseline="central" fill="#095d2e">Frontend service</text>
  <text class="lbl-sub" x="200" y="368" text-anchor="middle" dominant-baseline="central" fill="#0a6b35">ECS Fargate, port 80</text>

  <rect x="370" y="330" width="220" height="56" rx="8" fill="#d9f4e7" stroke="#4ac26b"/>
  <text class="lbl-title" x="480" y="350" text-anchor="middle" dominant-baseline="central" fill="#095d2e">Backend service</text>
  <text class="lbl-sub" x="480" y="368" text-anchor="middle" dominant-baseline="central" fill="#0a6b35">ECS Fargate, port 4000</text>

  <line x1="480" y1="386" x2="480" y2="404" class="arrow" marker-end="url(#arrow)"/>

  <rect x="370" y="406" width="220" height="56" rx="8" fill="#eee5ff" stroke="#a475f9"/>
  <text class="lbl-title" x="480" y="426" text-anchor="middle" dominant-baseline="central" fill="#4b2b91">RDS Postgres</text>
  <text class="lbl-sub" x="480" y="444" text-anchor="middle" dominant-baseline="central" fill="#5b3aa3">Checks &amp; URL data</text>

  <text class="lbl-legend" x="340" y="532" text-anchor="middle">Images: ECR &#183; Config: SSM Parameter Store</text>
  <text class="lbl-legend" x="340" y="550" text-anchor="middle">CI/CD: GitHub Actions &#8594; ECR &#8594; terraform apply</text>
</svg>




This is intentionally a sketch, not production hardening. For an MVP at this scale, the
simplest path on AWS looks like:

- **Compute**: two small services on **ECS Fargate** (or a single EC2 box running the
  same `docker-compose.yml` for the very first cut) — one task for `backend`, one for
  `frontend`. Fargate avoids managing servers while keeping the exact same container
  images that already work locally.
- **Database**: swap the SQLite file for **RDS Postgres** (or keep SQLite on an **EFS**
  mount if we want to defer that migration) once we need multiple backend replicas.
- **Networking**: an **Application Load Balancer** in front of the frontend service
  (TLS termination, `/` → frontend, `/api/*` → backend target group directly, so nginx
  no longer needs to proxy), services placed in private subnets, ALB in public subnets.
- **Secrets/config**: environment variables (`CHECK_INTERVAL_MS`, DB connection string)
  via **SSM Parameter Store** / Secrets Manager rather than baked into the image.
- **Registry**: container images pushed to **ECR**, deployed via `terraform apply` in CI.

A minimal, hypothetical Terraform sketch (illustrative, not a complete/validated config):

```hcl
resource "aws_ecs_cluster" "pulse" {
  name = "pulse-uptime-monitor"
}

resource "aws_ecr_repository" "backend" {
  name = "pulse/backend"
}

resource "aws_ecr_repository" "frontend" {
  name = "pulse/frontend"
}

resource "aws_ecs_task_definition" "backend" {
  family                   = "pulse-backend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  container_definitions = jsonencode([{
    name  = "backend"
    image = "${aws_ecr_repository.backend.repository_url}:latest"
    portMappings = [{ containerPort = 4000 }]
    environment = [
      { name = "CHECK_INTERVAL_MS", value = "60000" }
    ]
  }])
}

resource "aws_ecs_service" "backend" {
  name            = "pulse-backend"
  cluster         = aws_ecs_cluster.pulse.id
  task_definition = aws_ecs_task_definition.backend.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.backend.id]
  }
}

# frontend task/service + aws_lb, aws_lb_target_group, aws_lb_listener_rule
# would follow the same pattern, routing "/" to the frontend service.
```

See `AI_LOG.md` for how this project was built with AI assistance, including the prompts
used and a course-correction that came up along the way.
