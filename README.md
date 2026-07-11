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
